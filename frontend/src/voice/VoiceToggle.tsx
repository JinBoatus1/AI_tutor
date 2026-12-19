import { useLocale } from "../i18n/LocaleContext";
import { useVoiceSettings, writeVoiceSettings } from "./voiceSettings";
import "./VoiceToggle.css";

/** The small speaker button that turns every voice on the site on or off. */
export default function VoiceToggle({ labelled = false }: { labelled?: boolean }) {
  const { t } = useLocale();
  const { enabled } = useVoiceSettings();
  const action = t(enabled ? "voice.turnOff" : "voice.turnOn");
  return (
    <button
      type="button"
      className={`voice-toggle${enabled ? "" : " voice-toggle--off"}`}
      title={action}
      aria-label={action}
      onClick={() => writeVoiceSettings({ enabled: !enabled })}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z" />
        {enabled ? (
          <>
            <path d="M15.5 9a4.2 4.2 0 0 1 0 6" />
            <path d="M18 6.5a7.8 7.8 0 0 1 0 11" />
          </>
        ) : (
          <path d="m16 9.5 5 5m0-5-5 5" />
        )}
      </svg>
      {labelled ? <span>{t(enabled ? "voice.isOn" : "voice.isOff")}</span> : null}
    </button>
  );
}
