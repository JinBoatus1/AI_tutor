import { useEffect, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { useLocale } from "../i18n/LocaleContext";
import { fetchSample, playClip } from "../voice/clip";
import { VOICES, spokenName, useVoiceSettings, writeVoiceSettings, type VoiceId } from "../voice/voiceSettings";
import "./VoicePicker.css";

/** The Voice card body: on/off, what to call the student, and which voice. Choosing a voice plays it. */
export default function VoicePicker() {
  const { locale, t } = useLocale();
  const { user } = useAuth();
  const settings = useVoiceSettings();
  const [playing, setPlaying] = useState<VoiceId | null>(null);
  const [failed, setFailed] = useState(false);

  // Only the last voice clicked may play, however late its sample arrives.
  const latest = useRef(0);
  const stopRef = useRef<() => void>(() => {});
  useEffect(
    () => () => {
      latest.current = -1;
      stopRef.current();
    },
    [],
  );

  const choose = async (voice: VoiceId) => {
    const turn = ++latest.current;
    stopRef.current();
    writeVoiceSettings({ voice });
    setFailed(false);
    setPlaying(voice);
    try {
      const clip = await fetchSample(voice, locale);
      if (turn !== latest.current) return;
      const sample = playClip(clip);
      stopRef.current = sample.stop;
      await sample.done;
    } catch {
      if (turn === latest.current) setFailed(true);
    }
    if (turn === latest.current) setPlaying(null);
  };

  return (
    <>
      <label className="voice-switch">
        <input
          type="checkbox"
          role="switch"
          checked={settings.enabled}
          onChange={(e) => writeVoiceSettings({ enabled: e.target.checked })}
        />
        <span>{t("profile.voiceEnabled")}</span>
      </label>
      {settings.enabled ? (
        <>
          <label className="voice-name">
            <span>{t("profile.voiceName")}</span>
            <input
              type="text"
              maxLength={40}
              value={settings.name}
              placeholder={spokenName({ ...settings, name: "" }, user)}
              onChange={(e) => writeVoiceSettings({ name: e.target.value })}
            />
          </label>
          <div className="profile-locale-grid" role="radiogroup" aria-label={t("profile.voiceGroup")}>
            {VOICES.map((voice) => (
              <button
                key={voice}
                type="button"
                role="radio"
                aria-checked={settings.voice === voice}
                className={`profile-locale-option${settings.voice === voice ? " profile-locale-option--active" : ""}`}
                onClick={() => void choose(voice)}
              >
                <span className="profile-locale-option-label">{voice[0].toUpperCase() + voice.slice(1)}</span>
                <span className="profile-locale-option-code">
                  {playing === voice ? "♪ ♪ ♪" : `▶ ${t("profile.voiceTry")}`}
                </span>
              </button>
            ))}
          </div>
          {failed ? (
            <p className="profile-muted profile-error" role="alert">
              {t("profile.voiceSampleFailed")}
            </p>
          ) : null}
        </>
      ) : null}
    </>
  );
}
