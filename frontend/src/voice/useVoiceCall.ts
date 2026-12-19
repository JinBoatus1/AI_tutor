import { useCallback, useEffect, useRef, useState } from "react";
import { RealtimeCall, type CallContext, type CallHandlers, type CallState } from "./realtimeCall";

export type VoiceCallApi = {
  state: CallState | "idle";
  detail: string | null;
  muted: boolean;
  active: boolean;
  start: (ctx: CallContext) => void;
  stop: () => void;
  toggleMute: () => void;
  /** Stop the tutor's current sentence, not the call. */
  interrupt: () => void;
  sendContext: (note: string) => void;
  sendToolResult: (callId: string, output: string) => void;
};

/** One voice call at a time; transcripts go to the handlers, state to the bar. */
export function useVoiceCall(
  handlers: Pick<CallHandlers, "onTranscript" | "onDropLine" | "onToolCall">,
  post: (body: unknown) => Promise<Response>,
): VoiceCallApi {
  const [state, setState] = useState<CallState | "idle">("idle");
  const [detail, setDetail] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const callRef = useRef<RealtimeCall | null>(null);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const postRef = useRef(post);
  postRef.current = post;

  const stop = useCallback(() => {
    callRef.current?.stop();
    callRef.current = null;
  }, []);

  const start = useCallback(
    (ctx: CallContext) => {
      callRef.current?.stop();
      setDetail(null);
      setMuted(false);
      const call = new RealtimeCall(
        {
          onState: (s, d) => {
            if (callRef.current !== call) return;
            setState(s);
            if (d) setDetail(d);
            if (s === "ended" || s === "error") callRef.current = null;
          },
          onTranscript: (line) => handlersRef.current.onTranscript(line),
          onDropLine: (id) => handlersRef.current.onDropLine?.(id),
          onToolCall: (tc) => handlersRef.current.onToolCall?.(tc),
        },
        (body) => postRef.current(body),
      );
      callRef.current = call;
      void call.start(ctx);
    },
    [],
  );

  const toggleMute = useCallback(() => {
    setMuted((m) => {
      callRef.current?.setMuted(!m);
      return !m;
    });
  }, []);

  const interrupt = useCallback(() => callRef.current?.interrupt(), []);
  const sendContext = useCallback((note: string) => callRef.current?.sendContext(note), []);
  const sendToolResult = useCallback(
    (callId: string, output: string) => callRef.current?.sendToolResult(callId, output),
    [],
  );

  useEffect(() => () => callRef.current?.stop(), []);

  const active = state !== "idle" && state !== "ended" && state !== "error";
  return { state, detail, muted, active, start, stop, toggleMute, interrupt, sendContext, sendToolResult };
}
