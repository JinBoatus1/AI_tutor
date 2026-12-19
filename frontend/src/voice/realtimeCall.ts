/**
 * A live voice call with the tutor over WebRTC (OpenAI Realtime).
 *
 * Our backend (/api/voice/call) adds the tutor's instructions and the open section's notes,
 * and relays the SDP offer with the server's key. Audio then flows directly between the
 * browser and OpenAI, and transcripts of both sides arrive on the "oai-events" channel.
 * The student can interrupt at any time: the model's voice activity detection stops the
 * tutor mid-sentence when the student starts talking.
 */

import { takeStage } from "./stage";

export type CallState = "connecting" | "listening" | "user-speaking" | "thinking" | "speaking" | "ended" | "error";

export type CallContext = {
  textbookId: string;
  sectionHint: string | null;
  lessonSection: string | null;
  /** What the student has attached and not sent yet ("a PDF named hw7.pdf"); the voice cannot see it. */
  attachmentNote?: string | null;
  locale: string;
  voice?: string;
  /** What the student asked for in the spoken welcome ("" = just continue); the tutor then skips its greeting. */
  opening?: string | null;
  /** False when the student was just asked something: wait for them to talk. */
  speakFirst?: boolean;
};

/** The tutor asked to run a tool (e.g. write_in_chat); `args` is its JSON arguments string. */
export type ToolCall = { callId: string; name: string; args: string };

export type CallHandlers = {
  onState: (s: CallState, detail?: string) => void;
  /** A transcript line, keyed by conversation item; `final` once it is complete. */
  onTranscript: (line: { id: string; role: "student" | "tutor"; text: string; final: boolean }) => void;
  /** A student line that turned out to be empty (noise). */
  onDropLine?: (id: string) => void;
  /** The tutor called a tool; answer with RealtimeCall.sendToolResult. */
  onToolCall?: (call: ToolCall) => void;
};

export type ServerEvent = { type: string; [k: string]: unknown };

/** Longest call before we hang up on our own, to bound cost. */
export const MAX_CALL_MS = 15 * 60 * 1000;

/**
 * Turns Realtime server events into call states and transcript lines. Kept apart from
 * WebRTC so it can be tested with plain event objects.
 */
export class CallEventReducer {
  private tutorText = new Map<string, string>();
  private studentText = new Map<string, string>();
  private tutorSpeaking = false;
  private h: CallHandlers;

  constructor(h: CallHandlers) {
    this.h = h;
  }

  get speaking(): boolean {
    return this.tutorSpeaking;
  }

  handle(ev: ServerEvent): void {
    const itemId = typeof ev.item_id === "string" ? ev.item_id : "";
    switch (ev.type) {
      case "input_audio_buffer.speech_started":
        this.h.onState("user-speaking");
        break;
      case "input_audio_buffer.speech_stopped":
        this.h.onState("thinking");
        break;
      case "input_audio_buffer.committed":
        // Hold the student's place in the conversation until the transcript arrives.
        if (itemId && !this.studentText.has(itemId)) {
          this.studentText.set(itemId, "");
          this.h.onTranscript({ id: itemId, role: "student", text: "…", final: false });
        }
        break;
      case "conversation.item.input_audio_transcription.delta": {
        if (!itemId) break;
        const text = (this.studentText.get(itemId) ?? "") + String(ev.delta ?? "");
        this.studentText.set(itemId, text);
        if (text.trim()) this.h.onTranscript({ id: itemId, role: "student", text, final: false });
        break;
      }
      case "conversation.item.input_audio_transcription.completed": {
        if (!itemId) break;
        const text = String(ev.transcript ?? "").trim();
        this.studentText.set(itemId, text);
        if (text) this.h.onTranscript({ id: itemId, role: "student", text, final: true });
        else this.h.onDropLine?.(itemId);
        break;
      }
      case "conversation.item.input_audio_transcription.failed":
        if (itemId) this.h.onDropLine?.(itemId);
        break;
      case "response.output_audio_transcript.delta": {
        if (!itemId) break;
        const text = (this.tutorText.get(itemId) ?? "") + String(ev.delta ?? "");
        this.tutorText.set(itemId, text);
        this.tutorSpeaking = true;
        this.h.onState("speaking");
        this.h.onTranscript({ id: itemId, role: "tutor", text, final: false });
        break;
      }
      case "response.output_audio_transcript.done": {
        if (!itemId) break;
        const text = String(ev.transcript ?? this.tutorText.get(itemId) ?? "");
        this.tutorText.set(itemId, text);
        this.h.onTranscript({ id: itemId, role: "tutor", text, final: true });
        break;
      }
      case "output_audio_buffer.started":
        this.tutorSpeaking = true;
        this.h.onState("speaking");
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        this.tutorSpeaking = false;
        this.h.onState("listening");
        break;
      case "response.done":
        // Over WebRTC the audio may still be playing; output_audio_buffer.stopped ends it.
        if (!this.tutorSpeaking) this.h.onState("listening");
        break;
      case "response.output_item.done": {
        // A finished function call carries its name, call id and full arguments.
        const item = ev.item as { type?: string; call_id?: string; name?: string; arguments?: string } | undefined;
        if (item?.type === "function_call" && item.call_id) {
          this.h.onToolCall?.({ callId: item.call_id, name: String(item.name ?? ""), args: String(item.arguments ?? "{}") });
        }
        break;
      }
      case "error": {
        const err = ev.error as { message?: string; code?: string } | undefined;
        // interrupt() came after the words were complete, while they were still being heard.
        if (err?.code === "response_cancel_not_active") break;
        console.warn("[Voice] server error", ev);
        this.h.onState("error", err?.message ?? "The voice service reported an error.");
        break;
      }
      default:
        break;
    }
  }
}

export class RealtimeCall {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private mic: MediaStream | null = null;
  private audio: HTMLAudioElement | null = null;
  private timer: number | null = null;
  private reducer: CallEventReducer;
  private ended = false;
  private leaveStage: () => void = () => {};
  private h: CallHandlers;
  private post: (body: unknown) => Promise<Response>;

  constructor(h: CallHandlers, post: (body: unknown) => Promise<Response>) {
    this.h = h;
    this.post = post;
    this.reducer = new CallEventReducer(h);
  }

  async start(ctx: CallContext): Promise<void> {
    this.leaveStage = takeStage(() => this.stop());
    this.h.onState("connecting");
    try {
      this.mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      this.fail("mic");
      return;
    }
    if (this.ended) return this.cleanup();

    const pc = new RTCPeerConnection();
    this.pc = pc;
    const audio = document.createElement("audio");
    audio.autoplay = true;
    this.audio = audio;
    pc.ontrack = (e) => {
      audio.srcObject = e.streams[0];
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "disconnected") this.fail("dropped");
    };
    for (const track of this.mic.getAudioTracks()) pc.addTrack(track, this.mic);

    const dc = pc.createDataChannel("oai-events");
    this.dc = dc;
    dc.onmessage = (e) => {
      try {
        this.reducer.handle(JSON.parse(String(e.data)) as ServerEvent);
      } catch {
        /* not JSON: ignore */
      }
    };
    dc.onopen = () => {
      this.h.onState("listening");
      // The instructions say how the tutor opens the call.
      if (ctx.speakFirst !== false) this.send({ type: "response.create" });
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const resp = await this.post({
        sdp: offer.sdp,
        textbook_id: ctx.textbookId,
        section_hint: ctx.sectionHint,
        lesson_section: ctx.lessonSection,
        attachment_note: ctx.attachmentNote ?? null,
        locale: ctx.locale,
        voice: ctx.voice ?? null,
        opening: ctx.opening ?? null,
      });
      const data = (await resp.json().catch(() => ({}))) as { sdp?: string; detail?: string };
      if (!resp.ok || !data.sdp) {
        this.fail(data.detail || `HTTP ${resp.status}`);
        return;
      }
      if (this.ended) return this.cleanup();
      await pc.setRemoteDescription({ type: "answer", sdp: data.sdp });
    } catch (e) {
      this.fail((e as Error).message || "connect");
      return;
    }
    this.timer = window.setTimeout(() => this.stop(), MAX_CALL_MS);
  }

  /** Tell the tutor what the student is looking at now, without asking it to speak. */
  sendContext(note: string): void {
    this.send({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: `[Context update, not spoken by the student: ${note}]` }],
      },
    });
  }

  /** Return a tool's result to the tutor and let it speak about it. */
  sendToolResult(callId: string, output: string): void {
    this.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: callId, output } });
    this.send({ type: "response.create" });
  }

  /** Cut the tutor off mid-sentence because the student did something else; the call goes on. */
  interrupt(): void {
    if (!this.reducer.speaking) return;
    this.send({ type: "response.cancel" });
    this.send({ type: "output_audio_buffer.clear" });
  }

  setMuted(muted: boolean): void {
    for (const t of this.mic?.getAudioTracks() ?? []) t.enabled = !muted;
  }

  stop(): void {
    if (this.ended) return;
    this.ended = true;
    this.cleanup();
    this.h.onState("ended");
  }

  private send(ev: object): void {
    if (this.dc?.readyState === "open") this.dc.send(JSON.stringify(ev));
  }

  private fail(detail: string): void {
    if (this.ended) return;
    this.ended = true;
    this.cleanup();
    this.h.onState("error", detail);
  }

  private cleanup(): void {
    this.leaveStage();
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = null;
    try {
      this.dc?.close();
    } catch {
      /* already closed */
    }
    try {
      this.pc?.close();
    } catch {
      /* already closed */
    }
    for (const t of this.mic?.getTracks() ?? []) t.stop();
    if (this.audio) this.audio.srcObject = null;
    this.dc = null;
    this.pc = null;
    this.mic = null;
    this.audio = null;
  }
}
