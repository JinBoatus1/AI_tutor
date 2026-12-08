import { useLocale } from "../i18n/LocaleContext";
import type { MessageKey } from "../i18n/messages";
import type { CallState } from "./realtimeCall";
import type { VoiceCallApi } from "./useVoiceCall";
import "./VoiceCall.css";

const STATE_KEY: Record<CallState, MessageKey> = {
  connecting: "voice.connecting",
  listening: "voice.listening",
  "user-speaking": "voice.userSpeaking",
  thinking: "voice.thinking",
  speaking: "voice.speaking",
  ended: "voice.ended",
  error: "voice.error",
};

/** The live call strip above the chat input: what the tutor is doing, mute, hang up. */
export function VoiceCallBar({ call }: { call: VoiceCallApi }) {
  const { t } = useLocale();
  if (call.state === "idle" || call.state === "ended") return null;
  if (call.state === "error") {
    const mic = call.detail === "mic";
    return (
      <div className="voice-bar voice-bar--error" role="status">
        <span className="voice-bar-label">{mic ? t("voice.micDenied") : t("voice.error")}</span>
        {!mic && call.detail ? <span className="voice-bar-detail">{call.detail}</span> : null}
      </div>
    );
  }
  return (
    <div className={`voice-bar voice-bar--${call.state}`} role="status" aria-live="polite">
      <span className="voice-bar-orb" aria-hidden>
        <span />
        <span />
        <span />
      </span>
      <span className="voice-bar-label">{call.muted ? t("voice.mutedLabel") : t(STATE_KEY[call.state])}</span>
      <button type="button" className="voice-bar-btn" onClick={call.toggleMute} aria-pressed={call.muted}>
        {call.muted ? t("voice.unmute") : t("voice.mute")}
      </button>
      <button type="button" className="voice-bar-btn voice-bar-btn--end" onClick={call.stop}>
        {t("voice.end")}
      </button>
    </div>
  );
}

/** The phone button in the input row. */
export function VoiceCallButton({ call, onStart, disabled }: { call: VoiceCallApi; onStart: () => void; disabled?: boolean }) {
  const { t } = useLocale();
  const label = call.active ? t("voice.end") : t("voice.start");
  return (
    <button
      type="button"
      className={"input-icon-btn voice-call-btn" + (call.active ? " voice-call-btn--active" : "")}
      onClick={() => (call.active ? call.stop() : onStart())}
      title={label}
      aria-label={label}
      aria-pressed={call.active}
      disabled={disabled && !call.active}
    >
      <svg className="input-icon-svg" viewBox="0 0 24 24" aria-hidden>
        <rect x="9" y="2.5" width="6" height="11" rx="3" fill="none" stroke="currentColor" strokeWidth="1.75" />
        <path d="M5.5 10.5a6.5 6.5 0 0 0 13 0" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        <line x1="12" y1="17" x2="12" y2="21" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      </svg>
    </button>
  );
}
