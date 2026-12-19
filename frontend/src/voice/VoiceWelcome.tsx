import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { apiUrl } from "../apiBase";
import { useAuth } from "../context/AuthContext";
import { useOnboarding } from "../context/OnboardingContext";
import { useSessionBridge } from "../context/SessionBridge";
import { useLocale } from "../i18n/LocaleContext";
import { readSelectedTextbookId, readTextbookOptionList, writeSelectedTextbookId } from "../learningTextbooks";
import { fetchGreeting, playClip, type Clip } from "./clip";
import { readLastStudied, type LastStudied } from "./lastStudied";
import { onUserAction, stageBusy } from "./stage";
import type { ToolCall } from "./realtimeCall";
import { useVoiceCall } from "./useVoiceCall";
import { VoiceCallBar } from "./VoiceCall";
import { readVoiceSettings, spokenName, useVoiceSettings, writeVoiceSettings } from "./voiceSettings";
import "./VoiceWelcome.css";

const GREET_AFTER_MS = 2000;
/** Hang up when nobody answers, so an open tab does not keep the microphone on. */
const SILENCE_MS = 15_000;
const CLOSE_AFTER_MS = 30_000;
const GREETED_KEY = "ai_tutor_voice_greeted";

const greeted = () => {
  try {
    return sessionStorage.getItem(GREETED_KEY) === "1";
  } catch {
    return false;
  }
};
const markGreeted = () => {
  try {
    sessionStorage.setItem(GREETED_KEY, "1");
  } catch {
    /* storage unavailable: greeted once per load instead */
  }
};

/** True only when the student has already allowed the microphone: never prompt without a click. */
async function micAllowed(): Promise<boolean> {
  try {
    return (await navigator.permissions.query({ name: "microphone" as PermissionName })).state === "granted";
  } catch {
    return false;
  }
}

function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const sync = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  return visible;
}

type Phase = "speaking" | "blocked" | "asked";

/**
 * Once per visit: says hello, asks whether to continue the last course, and listens for the answer.
 * Saying yes (or anything to study) hands over to Learning Mode's own voice call.
 */
export default function VoiceWelcome() {
  const { user, loading } = useAuth();
  const { locale, t } = useLocale();
  const { active: tourActive } = useOnboarding();
  const bridge = useSessionBridge();
  const navigate = useNavigate();
  const location = useLocation();
  const { enabled } = useVoiceSettings();
  const visible = usePageVisible();

  const [welcome, setWelcome] = useState<{ clip: Clip; last: LastStudied | null } | null>(null);
  const [phase, setPhase] = useState<Phase>("speaking");
  const [heard, setHeard] = useState("");
  /** The open welcome, for callbacks that outlive a render; null once it is closed. */
  const openRef = useRef(welcome);
  const cardRef = useRef<HTMLElement>(null);
  const stopClipRef = useRef<() => void>(() => {});

  const call = useVoiceCall(
    {
      onTranscript: (line) => {
        if (line.role === "student") setHeard(line.text);
      },
      onToolCall: (tool) => onToolCall(tool),
    },
    (body) =>
      fetch(apiUrl("/api/voice/welcome_call"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(body as object),
          greeting: openRef.current?.clip.text ?? "",
          courses: readTextbookOptionList().map((o) => ({ id: o.id, label: o.linkLabel })),
          last_course: openRef.current?.last?.bookId ?? null,
        }),
      }),
  );
  const { start: startCall, stop: stopCall } = call;

  const close = useCallback(() => {
    openRef.current = null;
    stopClipRef.current();
    stopCall();
    setWelcome(null);
  }, [stopCall]);

  const listen = useCallback(() => {
    setHeard("");
    startCall({
      textbookId: readSelectedTextbookId(),
      sectionHint: null,
      lessonSection: null,
      locale,
      voice: readVoiceSettings().voice,
      speakFirst: false,
    });
  }, [locale, startCall]);

  const play = useCallback(
    async (clip: Clip) => {
      setPhase("speaking");
      const playing = playClip(clip);
      stopClipRef.current = playing.stop;
      const how = await playing.done;
      if (!openRef.current) return;
      setPhase(how === "blocked" ? "blocked" : "asked");
      if (how === "ended" && (await micAllowed()) && openRef.current) listen();
    },
    [listen],
  );

  // Fetch the greeting at once, say it two seconds after the page is ready.
  const ready = enabled && visible && !loading && !tourActive && !welcome;
  useEffect(() => {
    if (!ready || greeted()) return;
    const settings = readVoiceSettings();
    const last = readLastStudied();
    const ctl = new AbortController();
    const fetching = fetchGreeting(
      { name: spokenName(settings, user), course: last?.label ?? "", locale, voice: settings.voice },
      ctl.signal,
    ).catch(() => null);
    const timer = window.setTimeout(async () => {
      const clip = await fetching;
      // Already talking to the tutor, or no greeting to play: stay out of the way.
      if (!clip || ctl.signal.aborted || stageBusy()) return;
      markGreeted();
      openRef.current = { clip, last };
      setWelcome(openRef.current);
      void play(clip);
    }, GREET_AFTER_MS);
    return () => {
      ctl.abort();
      window.clearTimeout(timer);
    };
  }, [ready, user, locale, play]);

  // Browsers keep a page silent until the visitor touches it. Then greet on the first click or key.
  useEffect(() => {
    if (phase !== "blocked" || !welcome) return;
    const retry = () => {
      if (!openRef.current) return; // that click answered the card
      if (stageBusy()) close(); // that click started a call
      else void play(openRef.current.clip);
    };
    document.addEventListener("click", retry);
    document.addEventListener("keydown", retry);
    return () => {
      document.removeEventListener("click", retry);
      document.removeEventListener("keydown", retry);
    };
  }, [phase, welcome, play, close]);

  // Doing anything outside the card is an answer too: be quiet and get out of the way.
  useEffect(() => {
    if (!welcome || phase === "blocked") return;
    return onUserAction((e) => {
      if (!cardRef.current?.contains(e.target as Node)) close();
    });
  }, [welcome, phase, close]);

  // The tour, or switching voice off, ends the welcome.
  useEffect(() => {
    if (welcome && (tourActive || !enabled)) close();
  }, [welcome, tourActive, enabled, close]);

  useEffect(() => {
    if (call.state !== "listening") return;
    const timer = window.setTimeout(stopCall, SILENCE_MS);
    return () => window.clearTimeout(timer);
  }, [call.state, stopCall]);

  useEffect(() => {
    if (!welcome || phase !== "asked" || call.active) return;
    const timer = window.setTimeout(close, CLOSE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [welcome, phase, call.active, close]);

  /** Open a course where the student left it; with `request`, the tutor carries on by voice. */
  const openLearning = (wanted: string | null, request: string | null) => {
    const last = welcome?.last ?? null;
    const known = readTextbookOptionList().some((o) => o.id === wanted);
    const bookId = known && wanted ? wanted : (last?.bookId ?? readSelectedTextbookId());
    close();
    if (bookId !== readSelectedTextbookId()) writeSelectedTextbookId(bookId);
    bridge.resume({ bookId, section: last?.bookId === bookId ? last.section : null, request });
    if (!location.pathname.startsWith("/learning")) navigate("/learning");
  };

  function onToolCall(tool: ToolCall) {
    if (tool.name !== "open_page") return close();
    let args: { page?: unknown; course?: unknown; request?: unknown } = {};
    try {
      args = JSON.parse(tool.args) as typeof args;
    } catch {
      /* malformed arguments: just continue the last course */
    }
    if (args.page === "homework" || args.page === "grades") {
      close();
      navigate(`/${args.page}`);
      return;
    }
    const request = typeof args.request === "string" ? args.request.trim() : "";
    openLearning(typeof args.course === "string" ? args.course : null, request);
  }

  if (!welcome) return null;
  return (
    <section ref={cardRef} className="voice-welcome" aria-label={t("voice.welcomeLabel")}>
      <button type="button" className="voice-welcome-close" onClick={close} aria-label={t("voice.welcomeClose")}>
        ×
      </button>
      <p className="voice-welcome-text">{welcome.clip.text}</p>
      {phase === "blocked" ? <p className="voice-welcome-hint">{t("voice.welcomeBlocked")}</p> : null}
      {heard && call.active ? <p className="voice-welcome-hint">“{heard}”</p> : null}
      <VoiceCallBar call={call} />
      <div className="voice-welcome-actions">
        <button
          type="button"
          className="voice-welcome-btn voice-welcome-btn--main"
          onClick={() => openLearning(null, null)}
        >
          {welcome.last ? t("voice.welcomeContinue", { course: welcome.last.label }) : t("voice.welcomeStart")}
        </button>
        {phase !== "blocked" && !call.active ? (
          <button type="button" className="voice-welcome-btn" onClick={listen}>
            {t("voice.welcomeAnswer")}
          </button>
        ) : null}
        <button type="button" className="voice-welcome-off" onClick={() => writeVoiceSettings({ enabled: false })}>
          {t("voice.turnOff")}
        </button>
      </div>
    </section>
  );
}
