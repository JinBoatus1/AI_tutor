import { useCallback, useEffect, useRef, useState } from "react";
import MarkdownMessage from "../MarkdownMessage";
import { useLocale } from "../i18n/LocaleContext";
import {
  IdleSchedule,
  MOTION_FRACTION,
  SAMPLE_H,
  SAMPLE_W,
  changedFraction,
  speakable,
  speechLang,
  toGray,
} from "./activity";
import { readProblem, transcribe, tutorTurn, type Trigger, type TutorStatus } from "./api";
import { VoiceListener, type VoiceState } from "./voice";
import { liveTutorText } from "./strings";
import "./LiveTutor.css";

type Entry = {
  id: number;
  role: "tutor" | "student";
  text: string;
  observation?: string;
  trigger?: Trigger;
};

type Phase = "setup" | "live" | "solved";

const IDLE_OPTIONS_S = [45, 90, 180];
const FRAME_MAX_W = 1024;

let entryId = 0;

/** Current video frame as a JPEG data URL (scaled down), or null if not ready. */
function captureFrame(video: HTMLVideoElement | null): string | null {
  if (!video || video.readyState < 2 || !video.videoWidth) return null;
  const scale = Math.min(1, FRAME_MAX_W / video.videoWidth);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.78);
}

/**
 * Camera + mic, falling back step by step: preferred settings -> plain defaults -> camera only.
 * A busy or flaky mic (NotReadableError) shouldn't stop the student from using the camera;
 * without a mic they can still use the "help" button.
 */
async function openStream(deviceId?: string): Promise<MediaStream> {
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const video: MediaTrackConstraints = deviceId
    ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
    : { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } };
  const plainVideo: MediaTrackConstraints | boolean = deviceId ? { deviceId: { exact: deviceId } } : true;
  const attempts: MediaStreamConstraints[] = [
    { video, audio },
    { video: plainVideo, audio: true },
    { video: plainVideo, audio: false },
  ];
  let lastError: unknown;
  for (const c of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(c);
    } catch (e) {
      lastError = e;
      // The user said no: asking again with other settings won't help.
      if ((e as DOMException)?.name === "NotAllowedError") throw e;
    }
  }
  throw lastError;
}

export default function LiveTutor() {
  const { locale } = useLocale();
  const t = liveTutorText(locale);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const voiceRef = useRef<VoiceListener | null>(null);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevGrayRef = useRef<Uint8Array | null>(null);
  const idleRef = useRef<IdleSchedule>(new IdleSchedule(90_000, Date.now()));
  const busyRef = useRef(false);
  const pendingUtteranceRef = useRef<string | null>(null);

  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string>("");

  const [phase, setPhase] = useState<Phase>("setup");
  const [problem, setProblem] = useState("");
  const [readingProblem, setReadingProblem] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [status, setStatus] = useState<TutorStatus>("not_started");
  const [hintLevel, setHintLevel] = useState(0);
  const [thinking, setThinking] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [handsFree, setHandsFree] = useState(true);
  const [readAloud, setReadAloud] = useState(true);
  const [idleSeconds, setIdleSeconds] = useState(90);
  const [voiceState, setVoiceState] = useState<VoiceState>("idle");
  const [micLevel, setMicLevel] = useState(0);
  const [moving, setMoving] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // Latest values for callbacks that run from timers / audio events.
  const live = useRef({ phase, problem, entries, hintLevel, locale, readAloud });
  live.current = { phase, problem, entries, hintLevel, locale, readAloud };

  /* ---------------- camera + mic ---------------- */

  const stopMedia = useCallback(() => {
    voiceRef.current?.destroy();
    voiceRef.current = null;
    streamRef.current?.getTracks().forEach((tr) => tr.stop());
    streamRef.current = null;
    setCameraOn(false);
  }, []);

  const startMedia = useCallback(
    async (wantedDeviceId?: string) => {
      stopMedia();
      setCameraError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(t.noMediaSupport);
        return;
      }
      try {
        const stream = await openStream(wantedDeviceId);
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        setCameraOn(true);
        const all = await navigator.mediaDevices.enumerateDevices();
        setDevices(all.filter((d) => d.kind === "videoinput"));
        const activeId = stream.getVideoTracks()[0]?.getSettings().deviceId;
        if (activeId) setDeviceId(activeId);
        if (stream.getAudioTracks().length === 0) setCameraError(t.noMic);
        if (stream.getAudioTracks().length > 0 && typeof MediaRecorder !== "undefined") {
          voiceRef.current = new VoiceListener(stream, {
            onClip: (clip) => void handleClipRef.current(clip),
            onSpeechStart: () => idleRef.current.activity(Date.now()),
            onState: setVoiceState,
            onLevel: setMicLevel,
          });
        }
      } catch (e) {
        const name = (e as DOMException)?.name;
        setCameraError(
          name === "NotAllowedError"
            ? t.permissionDenied
            : name === "NotReadableError"
              ? t.deviceBusy
              : name === "NotFoundError"
                ? t.noCamera
                : `${t.cameraFailed} (${name || e})`,
        );
      }
    },
    [stopMedia, t.cameraFailed, t.deviceBusy, t.noCamera, t.noMediaSupport, t.noMic, t.permissionDenied],
  );

  useEffect(() => () => {
    stopMedia();
    window.speechSynthesis?.cancel();
  }, [stopMedia]);

  // Hands-free only during a live session.
  useEffect(() => {
    voiceRef.current?.setHandsFree(handsFree && phase === "live");
  }, [handsFree, phase, cameraOn]);

  useEffect(() => {
    voiceRef.current?.setMuted(speaking);
  }, [speaking]);

  /* ---------------- tutor turns ---------------- */

  const speak = useCallback((text: string) => {
    const synth = window.speechSynthesis;
    if (!live.current.readAloud || !synth || !text) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(speakable(text));
    u.lang = speechLang(live.current.locale);
    u.rate = 1.02;
    u.onstart = () => setSpeaking(true);
    u.onend = u.onerror = () => {
      setSpeaking(false);
      idleRef.current.activity(Date.now());
    };
    synth.speak(u);
  }, []);

  const runTurn = useCallback(
    async (trigger: Trigger, utterance?: string) => {
      if (busyRef.current) {
        if (trigger === "voice" && utterance) pendingUtteranceRef.current = utterance;
        return;
      }
      busyRef.current = true;
      setThinking(true);
      setError(null);
      const cur = live.current;
      const idleFor = Math.round(idleRef.current.idleFor(Date.now()) / 1000);
      try {
        const res = await tutorTurn({
          problem: cur.problem,
          frame_b64: captureFrame(videoRef.current),
          trigger,
          utterance,
          history: cur.entries.map((e) => ({ role: e.role, text: e.text })),
          hint_level: cur.hintLevel,
          idle_seconds: trigger === "idle" ? idleFor : undefined,
          locale: cur.locale,
        });
        if (trigger === "idle") idleRef.current.prompted(Date.now());
        else idleRef.current.activity(Date.now());
        setHintLevel(res.hint_level);
        setStatus(res.status);
        if (res.respond && res.reply) {
          setEntries((prev) => [
            ...prev,
            { id: ++entryId, role: "tutor", text: res.reply, observation: res.observation, trigger },
          ]);
          speak(res.reply);
        }
        if (res.status === "solved") setPhase("solved");
      } catch (e) {
        setError(`${t.tutorFailed}: ${(e as Error).message}`);
        if (trigger === "idle") idleRef.current.prompted(Date.now());
      } finally {
        busyRef.current = false;
        setThinking(false);
        const pending = pendingUtteranceRef.current;
        pendingUtteranceRef.current = null;
        if (pending && live.current.phase === "live") void runTurnRef.current("voice", pending);
      }
    },
    [speak, t.tutorFailed],
  );
  const runTurnRef = useRef(runTurn);
  runTurnRef.current = runTurn;

  const handleClip = useCallback(
    async (clip: Blob) => {
      if (live.current.phase !== "live") return;
      setTranscribing(true);
      try {
        const text = (await transcribe(clip, live.current.locale)).trim();
        if (!text) return;
        setEntries((prev) => [...prev, { id: ++entryId, role: "student", text }]);
        live.current.entries = [...live.current.entries, { id: entryId, role: "student", text }];
        await runTurnRef.current("voice", text);
      } catch (e) {
        setError(`${t.transcribeFailed}: ${(e as Error).message}`);
      } finally {
        setTranscribing(false);
      }
    },
    [t.transcribeFailed],
  );
  const handleClipRef = useRef(handleClip);
  handleClipRef.current = handleClip;

  /* ---------------- motion + idle loop ---------------- */

  useEffect(() => {
    idleRef.current.thresholdMs = idleSeconds * 1000;
  }, [idleSeconds]);

  useEffect(() => {
    if (!cameraOn) return;
    const id = window.setInterval(() => {
      const ts = Date.now();
      setNow(ts);
      const video = videoRef.current;
      if (video && video.readyState >= 2) {
        const canvas = (sampleCanvasRef.current ??= document.createElement("canvas"));
        canvas.width = SAMPLE_W;
        canvas.height = SAMPLE_H;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, SAMPLE_W, SAMPLE_H);
          const gray = toGray(ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data);
          const prev = prevGrayRef.current;
          prevGrayRef.current = gray;
          const isMoving = prev ? changedFraction(prev, gray) > MOTION_FRACTION : false;
          setMoving(isMoving);
          if (isMoving) idleRef.current.activity(ts);
        }
      }
      if (
        live.current.phase === "live" &&
        !busyRef.current &&
        !window.speechSynthesis?.speaking &&
        idleRef.current.due(ts)
      ) {
        void runTurnRef.current("idle");
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [cameraOn]);

  /* ---------------- actions ---------------- */

  const onReadProblem = async () => {
    const frame = captureFrame(videoRef.current);
    if (!frame) return;
    setReadingProblem(true);
    setError(null);
    try {
      const p = await readProblem(frame, locale);
      if (p) setProblem(p);
      else setError(t.noProblemSeen);
    } catch (e) {
      setError(`${t.tutorFailed}: ${(e as Error).message}`);
    } finally {
      setReadingProblem(false);
    }
  };

  const onStart = () => {
    setEntries([]);
    setHintLevel(0);
    setStatus("not_started");
    setPhase("live");
    live.current = { ...live.current, phase: "live", entries: [], hintLevel: 0 };
    idleRef.current = new IdleSchedule(idleSeconds * 1000, Date.now());
    void runTurn("start");
  };

  const onEnd = () => {
    window.speechSynthesis?.cancel();
    setSpeaking(false);
    setPhase("setup");
  };

  const idleMs = idleRef.current.idleFor(now);
  const dueIn = Math.max(0, idleRef.current.nextDueAt() - now);
  const idleProgress = Math.min(1, idleMs / (idleRef.current.nextDueAt() - (now - idleMs) || 1));

  const activity = thinking
    ? t.thinking
    : transcribing
      ? t.transcribing
      : speaking
        ? t.speaking
        : voiceState === "recording"
          ? t.hearing
          : voiceState === "listening"
            ? t.listening
            : t.micOff;

  return (
    <div className="lt-page">
      <header className="lt-head">
        <div>
          <h1 className="lt-title">{t.title}</h1>
          <p className="lt-sub">{t.subtitle}</p>
        </div>
        {phase !== "setup" ? (
          <div className="lt-head-actions">
            <span className={`lt-status lt-status--${status}`}>{t.status[status]}</span>
            <button type="button" className="lt-btn lt-btn--ghost" onClick={onEnd}>
              {t.end}
            </button>
          </div>
        ) : null}
      </header>

      <div className="lt-body">
        <section className="lt-stage">
          <div className={`lt-video-wrap${cameraOn ? "" : " lt-video-wrap--off"}`}>
            <video ref={videoRef} className="lt-video" playsInline muted />
            {!cameraOn ? (
              <div className="lt-video-placeholder">
                <p>{t.cameraIntro}</p>
                <button type="button" className="lt-btn lt-btn--primary" onClick={() => void startMedia()}>
                  {t.turnOnCamera}
                </button>
                {cameraError ? <p className="lt-error">{cameraError}</p> : null}
              </div>
            ) : (
              <>
                <div className="lt-badges">
                  <span className={`lt-badge${moving ? " lt-badge--on" : ""}`}>
                    {moving ? t.writing : t.still}
                  </span>
                  {phase === "live" ? (
                    <span className={`lt-badge lt-badge--voice lt-badge--${voiceState}`}>
                      <span className="lt-meter" style={{ width: `${Math.min(100, micLevel * 900)}%` }} />
                      <span className="lt-badge-text">{activity}</span>
                    </span>
                  ) : null}
                </div>
                {phase === "live" ? (
                  <div className="lt-idle" title={t.idleTitle}>
                    <div className="lt-idle-bar" style={{ width: `${idleProgress * 100}%` }} />
                    <span className="lt-idle-text">
                      {t.idleLabel(Math.round(idleMs / 1000), Math.ceil(dueIn / 1000))}
                    </span>
                  </div>
                ) : null}
              </>
            )}
          </div>

          {cameraOn && cameraError ? <p className="lt-error">{cameraError}</p> : null}
          {cameraOn ? (
            <div className="lt-controls">
              {devices.length > 1 ? (
                <label className="lt-field">
                  <span>{t.camera}</span>
                  <select
                    value={deviceId}
                    onChange={(e) => {
                      setDeviceId(e.target.value);
                      void startMedia(e.target.value);
                    }}
                  >
                    {devices.map((d, i) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label || `${t.camera} ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {phase === "live" ? (
                <>
                  <label className="lt-toggle">
                    <input type="checkbox" checked={handsFree} onChange={(e) => setHandsFree(e.target.checked)} />
                    {t.handsFree}
                  </label>
                  <label className="lt-toggle">
                    <input
                      type="checkbox"
                      checked={readAloud}
                      onChange={(e) => {
                        setReadAloud(e.target.checked);
                        if (!e.target.checked) window.speechSynthesis?.cancel();
                      }}
                    />
                    {t.readAloud}
                  </label>
                  <label className="lt-field">
                    <span>{t.checkInAfter}</span>
                    <select value={idleSeconds} onChange={(e) => setIdleSeconds(Number(e.target.value))}>
                      {IDLE_OPTIONS_S.map((s) => (
                        <option key={s} value={s}>
                          {s < 60 ? `${s}s` : `${s / 60} min`}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="lt-controls-spacer" />
                  <button
                    type="button"
                    className="lt-btn lt-btn--ghost"
                    disabled={!voiceRef.current}
                    onPointerDown={() => voiceRef.current?.pushStart()}
                    onPointerUp={() => voiceRef.current?.pushEnd()}
                    onPointerLeave={() => voiceRef.current?.pushEnd()}
                  >
                    {t.holdToTalk}
                  </button>
                  <button
                    type="button"
                    className="lt-btn lt-btn--primary"
                    disabled={thinking}
                    onClick={() => void runTurn("manual")}
                  >
                    {t.helpMe}
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
        </section>

        <aside className="lt-side">
          {phase === "setup" ? (
            <div className="lt-card">
              <h2 className="lt-card-title">{t.setupTitle}</h2>
              <p className="lt-muted">{t.setupHelp}</p>
              <textarea
                className="lt-problem-input"
                value={problem}
                onChange={(e) => setProblem(e.target.value)}
                placeholder={t.problemPlaceholder}
                rows={6}
              />
              <div className="lt-row">
                <button
                  type="button"
                  className="lt-btn lt-btn--ghost"
                  disabled={!cameraOn || readingProblem}
                  onClick={() => void onReadProblem()}
                >
                  {readingProblem ? t.reading : t.readFromCamera}
                </button>
                <button type="button" className="lt-btn lt-btn--primary" disabled={!cameraOn} onClick={onStart}>
                  {t.start}
                </button>
              </div>
              {problem.trim() ? (
                <div className="lt-problem-preview">
                  <MarkdownMessage>{problem}</MarkdownMessage>
                </div>
              ) : null}
              <ul className="lt-tips">
                {t.tips.map((tip) => (
                  <li key={tip}>{tip}</li>
                ))}
              </ul>
            </div>
          ) : (
            <>
              {problem.trim() ? (
                <div className="lt-card lt-card--problem">
                  <div className="lt-card-kicker">{t.problem}</div>
                  <MarkdownMessage>{problem}</MarkdownMessage>
                </div>
              ) : null}
              <div className="lt-ladder" aria-label={t.hintLevel}>
                <span className="lt-ladder-label">{t.hintLevel}</span>
                {t.ladder.map((name, i) => (
                  <span key={name} className={`lt-rung${i <= hintLevel ? " lt-rung--on" : ""}`} title={name}>
                    {name}
                  </span>
                ))}
              </div>
              <Transcript entries={entries} thinking={thinking} t={t} />
              {phase === "solved" ? (
                <div className="lt-solved">
                  <strong>{t.solvedTitle}</strong>
                  <button type="button" className="lt-btn lt-btn--primary" onClick={onEnd}>
                    {t.nextProblem}
                  </button>
                </div>
              ) : null}
            </>
          )}
          {error ? (
            <p className="lt-error" role="alert">
              {error}
            </p>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

function Transcript({
  entries,
  thinking,
  t,
}: {
  entries: Entry[];
  thinking: boolean;
  t: ReturnType<typeof liveTutorText>;
}) {
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [entries.length, thinking]);
  return (
    <div className="lt-transcript">
      {entries.map((e) => (
        <div key={e.id} className={`lt-msg lt-msg--${e.role}`}>
          {e.role === "tutor" && e.trigger === "idle" ? <div className="lt-msg-tag">{t.checkInTag}</div> : null}
          <MarkdownMessage>{e.text}</MarkdownMessage>
          {e.observation ? <div className="lt-msg-obs">👁 {e.observation}</div> : null}
        </div>
      ))}
      {thinking ? <div className="lt-msg lt-msg--tutor lt-msg--thinking">{t.thinking}</div> : null}
      <div ref={endRef} />
    </div>
  );
}
