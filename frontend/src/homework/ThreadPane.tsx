import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import MarkdownMessage from "../MarkdownMessage";
import { VoiceCallBar, VoiceCallButton } from "../voice/VoiceCall";
import type { Thread } from "./api";
import type { HomeworkStrings } from "./strings";
import type { ProblemVoice } from "./useProblemVoice";

type Props = {
  s: HomeworkStrings;
  thread: Thread;
  side: boolean;
  header?: ReactNode;
  /** The question waiting for a reply, or undefined. */
  pending: string | undefined;
  error: string | undefined;
  draft: string;
  onDraft: (text: string) => void;
  onSend: (text: string) => void;
  onPin: (text: string) => void;
  /** Open a side question about a whole reply. */
  onAskAbout?: (text: string) => void;
  /** Talking about the problem; the main conversation only. */
  voice?: ProblemVoice;
};

export default function ThreadPane({
  s, thread, side, header, pending, error, draft, onDraft, onSend, onPin, onAskAbout, voice,
}: Props) {
  const logRef = useRef<HTMLDivElement>(null);
  const lastQuestionRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const count = thread.messages.length;

  // Show the latest question at the top, so a long reply is read from its beginning.
  useLayoutEffect(() => {
    const log = logRef.current;
    const question = lastQuestionRef.current;
    if (log && question) log.scrollTop = question.offsetTop - log.offsetTop - 8;
  }, [thread.id, count, pending]);

  // Follow the words of a call as they are spoken.
  const live = voice?.live ?? [];
  const spoken = live.at(-1)?.text;
  useLayoutEffect(() => {
    if (spoken && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [spoken]);

  const rows = [...thread.messages, ...live, ...(pending === undefined ? [] : [{ role: "student" as const, text: pending }])];
  const lastQuestion = rows.map((m) => m.role).lastIndexOf("student");

  const send = (text: string) => {
    if (text.trim() && pending === undefined) onSend(text.trim());
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter also confirms a pinyin candidate; that one must not send.
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    send(draft);
  };

  return (
    <section className={`hw-thread${side ? " hw-thread--side" : ""}`} aria-label={side ? s.sideThread : s.mainThread}>
      {header}
      <div className="hw-log" ref={logRef}>
        {thread.quote ? (
          <blockquote className="hw-quote">
            <span className="hw-quote-tag">{s.about}</span>
            <MarkdownMessage>{thread.quote}</MarkdownMessage>
          </blockquote>
        ) : null}
        {rows.length === 0 ? (
          <div className="hw-empty">
            <p>{side ? s.sideEmpty : s.mainEmpty}</p>
            {side ? null : (
              <div className="hw-quick">
                {s.quick.map((q) => (
                  <button type="button" key={q} className="hw-chip" onClick={() => send(q)}>{q}</button>
                ))}
              </div>
            )}
          </div>
        ) : null}
        {rows.map((m, i) => (
          <div
            key={i}
            ref={i === lastQuestion ? lastQuestionRef : undefined}
            className={`hw-msg hw-msg--${m.role}`}
          >
            <span className="hw-sr">{m.role === "student" ? s.you : s.tutor}</span>
            <div data-quotable>
              <MarkdownMessage>{m.text}</MarkdownMessage>
            </div>
            {m.role === "tutor" && i < count ? (
              <div className="hw-msg-actions">
                {onAskAbout ? (
                  <button type="button" className="hw-link" onClick={() => onAskAbout(m.text)}>{s.askAbout}</button>
                ) : null}
                <button
                  type="button"
                  className="hw-link"
                  onClick={() => {
                    onPin(m.text);
                    setPinned(i);
                  }}
                >
                  {pinned === i ? s.pinned : s.pin}
                </button>
              </div>
            ) : null}
          </div>
        ))}
        {pending !== undefined ? <p className="hw-thinking" role="status">{s.thinking}</p> : null}
      </div>
      {error ? <p className="hw-error" role="alert">{error}</p> : null}
      {voice ? <div className="hw-voice"><VoiceCallBar call={voice.call} /></div> : null}
      <div className="hw-composer">
        {voice?.shown ? <VoiceCallButton call={voice.call} onStart={voice.start} /> : null}
        <textarea
          rows={2}
          value={draft}
          placeholder={side ? s.sidePlaceholder : s.mainPlaceholder}
          aria-label={side ? s.sidePlaceholder : s.mainPlaceholder}
          maxLength={8000}
          autoFocus={side}
          onChange={(e) => onDraft(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          className="hw-btn hw-btn--primary"
          disabled={!draft.trim() || pending !== undefined}
          onClick={() => send(draft)}
        >
          {s.send}
        </button>
      </div>
    </section>
  );
}
