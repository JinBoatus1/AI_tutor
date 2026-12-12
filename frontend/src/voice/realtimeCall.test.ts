import { describe, expect, it } from "vitest";
import { CallEventReducer, type CallState } from "./realtimeCall";

function setup() {
  const states: [CallState, string | undefined][] = [];
  const lines: { id: string; role: string; text: string; final: boolean }[] = [];
  const dropped: string[] = [];
  const r = new CallEventReducer({
    onState: (s, d) => states.push([s, d]),
    onTranscript: (l) => lines.push(l),
    onDropLine: (id) => dropped.push(id),
  });
  return { r, states, lines, dropped };
}

describe("CallEventReducer", () => {
  it("follows a student turn: speaking, a held place, then the transcript", () => {
    const { r, states, lines } = setup();
    r.handle({ type: "input_audio_buffer.speech_started" });
    r.handle({ type: "input_audio_buffer.speech_stopped" });
    r.handle({ type: "input_audio_buffer.committed", item_id: "u1" });
    r.handle({ type: "conversation.item.input_audio_transcription.delta", item_id: "u1", delta: "why is " });
    r.handle({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: " why is c fixed? " });
    expect(states.map((s) => s[0])).toEqual(["user-speaking", "thinking"]);
    expect(lines[0]).toEqual({ id: "u1", role: "student", text: "…", final: false });
    expect(lines.at(-1)).toEqual({ id: "u1", role: "student", text: "why is c fixed?", final: true });
  });

  it("drops a student line that was only noise", () => {
    const { r, dropped } = setup();
    r.handle({ type: "input_audio_buffer.committed", item_id: "u2" });
    r.handle({ type: "conversation.item.input_audio_transcription.completed", item_id: "u2", transcript: "  " });
    expect(dropped).toEqual(["u2"]);
  });

  it("streams the tutor's words and returns to listening when the audio stops", () => {
    const { r, states, lines } = setup();
    r.handle({ type: "response.output_audio_transcript.delta", item_id: "a1", delta: "Good " });
    r.handle({ type: "response.output_audio_transcript.delta", item_id: "a1", delta: "question." });
    r.handle({ type: "response.output_audio_transcript.done", item_id: "a1", transcript: "Good question." });
    r.handle({ type: "response.done" });
    expect(states.at(-1)?.[0]).toBe("speaking"); // audio may still be playing
    r.handle({ type: "output_audio_buffer.stopped" });
    expect(states.at(-1)?.[0]).toBe("listening");
    expect(lines.map((l) => l.text)).toEqual(["Good ", "Good question.", "Good question."]);
    expect(lines.at(-1)?.final).toBe(true);
  });

  it("goes back to listening after a response with no audio", () => {
    const { r, states } = setup();
    r.handle({ type: "response.done" });
    expect(states.at(-1)?.[0]).toBe("listening");
  });

  it("reports server errors", () => {
    const { r, states } = setup();
    r.handle({ type: "error", error: { message: "bad session" } });
    expect(states.at(-1)).toEqual(["error", "bad session"]);
  });
  it("reports a finished tool call with its id, name and arguments", () => {
    const calls: unknown[] = [];
    const r = new CallEventReducer({ onState: () => {}, onTranscript: () => {}, onToolCall: (c) => calls.push(c) });
    r.handle({ type: "response.function_call_arguments.delta", call_id: "c1", delta: "{\"question\":" });
    r.handle({ type: "response.output_item.done", item: { type: "message", id: "m1" } });
    r.handle({
      type: "response.output_item.done",
      item: {
        type: "function_call",
        call_id: "c1",
        name: "write_in_chat",
        arguments: '{"question":"Full solution to problem 2 of the attached PDF"}',
      },
    });
    expect(calls).toEqual([
      { callId: "c1", name: "write_in_chat", args: '{"question":"Full solution to problem 2 of the attached PDF"}' },
    ]);
  });
});
