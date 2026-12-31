"""Voice calls with the tutor: a live, interruptible conversation in the Learning Mode chat.

The browser sends its WebRTC offer here with what the student has open. We build the
tutor's instructions — persona, spoken style, language and the open section's text — and
forward the offer to OpenAI's Realtime API with our key, so neither the key nor the notes
pass through the browser. The SDP answer goes back to the browser, which then talks to
OpenAI directly (audio, plus an "oai-events" data channel for transcripts).

POST /api/voice/call  {sdp, textbook_id, section_hint, lesson_section, attachment_note, locale, voice,
                       opening} -> {sdp}

Spoken answers suit short exchanges. When the student wants a full solution, a derivation, or help
with a file they attached (the voice model cannot see attachments), the tutor calls the
`write_in_chat` tool: the browser sends that question to the regular written tutor (/api/chat,
with the attachment), shows the answer in the chat, and hands it back so the voice can sum it up.
"""

from __future__ import annotations

import json
import os
from typing import Any, Dict, List, Optional

import httpx
from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

import builtin_books as bb
import course_release as cr
import learning_resources as lr
from auth import verify_token
from deps import API_KEY

router = APIRouter()

REALTIME_CALLS_URL = "https://api.openai.com/v1/realtime/calls"
VOICE_MODEL = os.getenv("VOICE_MODEL", "gpt-realtime-mini")
VOICE_NAME = os.getenv("VOICE_NAME", "marin")
# Voices that both the live model and text-to-speech have, so the greeting and the tutor sound alike.
# Keep in sync with VOICES in frontend/src/voice/voiceSettings.ts.
VOICES = ("marin", "cedar", "coral", "sage", "ash", "verse")
VOICE_TRANSCRIBE_MODEL = os.getenv("VOICE_TRANSCRIBE_MODEL", "gpt-4o-mini-transcribe")

MAX_SDP_CHARS = 200_000
NOTES_BUDGET = 9000

WRITE_IN_CHAT_TOOL: Dict[str, Any] = {
    "type": "function",
    "name": "write_in_chat",
    "description": (
        "Have the written tutor answer in the chat, with full working and formulas. Use it when the student "
        "asks for a full or complete solution, the final answer to a problem, a derivation or proof, written "
        "steps, anything about a file or image they attached (you cannot see attachments), or anything that "
        "needs more than a couple of formulas. It takes a little while; the answer is returned to you."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "question": {
                "type": "string",
                "description": (
                    "The request for the written tutor, complete on its own: restate exactly what to solve or "
                    "explain with every detail from the conversation (which problem, numbers, what the student "
                    "wants, e.g. 'the full solution'), and say 'the attached PDF' or 'the attached image' if "
                    "it is about an attachment."
                ),
            }
        },
        "required": ["question"],
    },
}


def pick_voice(wanted: Optional[str]) -> str:
    return wanted if wanted in VOICES else VOICE_NAME


LOCALE_LANG = {"en": "English", "zh": "Simplified Chinese (Mandarin)", "es": "Spanish"}


class VoiceCallRequest(BaseModel):
    sdp: str
    textbook_id: Optional[str] = None
    section_hint: Optional[str] = None
    lesson_section: Optional[str] = None
    attachment_note: Optional[str] = None
    locale: str = "en"
    voice: Optional[str] = None
    # Set when the spoken welcome brought the student here: what they asked for, "" if just to continue.
    opening: Optional[str] = None


def speaking_rules(lang: str) -> List[str]:
    """How every live tutor talks, whatever it is teaching."""
    return [
        "This is a live voice conversation. Speak naturally, like a teacher talking, not like a written answer:",
        "- Keep each turn short: one to three sentences, then let the student respond.",
        "- Never read out formulas in symbols or LaTeX. Say them in words, e.g. 'x bar is at least c'.",
        "- When the student is exploring, teach by asking: check what they think and give hints first.",
        "- But follow what the student asks for. If they ask for the answer or the full solution, do not "
        "keep quizzing them: give it.",
        "- If the student interrupts, stop and follow their question.",
        "",
        "Written answers: you have a tool, write_in_chat, that has the written tutor answer in the chat "
        "with full working. Use it for full or complete solutions, final answers to problems, derivations "
        "and proofs, written steps, anything about a file or image the student attached (you cannot see "
        "attachments, so never guess their content), and anything with more than a couple of formulas. "
        "Before calling it, say one short sentence such as 'Sure, I'll write the full solution in the chat, "
        "give me a moment.' Make the question complete on its own. When the result comes back, do not read "
        "it out: in two or three sentences, say the key idea and the final answer in words, and tell the "
        "student the full working is in the chat.",
        "- If you are unsure what they said, ask them to repeat.",
        f"Speak {lang} by default, but reply in whatever language the student speaks.",
    ]


def build_instructions(
    *,
    book_label: str,
    section_name: Optional[str],
    notes_text: str,
    lesson_section: Optional[str],
    locale: str,
    attachment_note: Optional[str] = None,
    opening: Optional[str] = None,
) -> str:
    """The tutor's standing instructions for one call."""
    parts = [
        f"You are a warm, patient tutor for {book_label}, sitting next to the student while they study.",
        *speaking_rules(LOCALE_LANG.get(locale, "English")),
    ]
    if section_name:
        parts.append(f"\nThe student has this section open: {section_name}.")
    if lesson_section:
        parts.append(f"In the interactive lesson they are on the part titled: {lesson_section}.")
    if attachment_note:
        parts.append(
            f"The student has attached: {attachment_note}. You cannot see it; for anything about it use write_in_chat."
        )
    if notes_text:
        parts.append(
            "Ground your explanations in the course material below. When you use it, say where it comes "
            "from (for example 'the example after Lemma 4.1'), so the student can find it.\n"
            f"--- Course material ({section_name or 'open section'}) ---\n{notes_text}\n--- End ---"
        )
    if opening is not None:
        parts.append(
            "\nThe student was greeted a moment ago and chose to come here, so do not greet them again. "
            + (
                f'They said they want this: "{opening}". Start helping with it right away.'
                if opening
                else "They want to carry on with the course. In one or two short sentences, name the section "
                "they have open and offer a first step. If no section is open, do not guess what they did last "
                "time: ask which topic to pick up."
            )
        )
        return "\n".join(parts)
    parts.append(
        "\nStart the call with a short, friendly greeting (one sentence) and ask what they would like to work on"
        + (" in this section." if section_name else ".")
    )
    return "\n".join(parts)


def session_config(
    instructions: str,
    *,
    voice: Optional[str] = None,
    tools: Optional[List[Dict[str, Any]]] = None,
    eagerness: str = "medium",
) -> Dict[str, Any]:
    return {
        "type": "realtime",
        "model": VOICE_MODEL,
        "instructions": instructions,
        "tools": [WRITE_IN_CHAT_TOOL] if tools is None else tools,
        "tool_choice": "auto",
        "audio": {
            "input": {
                "transcription": {"model": VOICE_TRANSCRIBE_MODEL},
                "turn_detection": {"type": "semantic_vad", "eagerness": eagerness},
            },
            "output": {"voice": pick_voice(voice)},
        },
    }


def _section_context(section_hint: Optional[str]) -> tuple[Optional[str], str]:
    """The open section's name and text, from the book that is active for this request."""
    if not section_hint:
        return None, ""
    info = lr.get_section_start_end_name(section_hint)
    if not info:
        return None, ""
    start_book, end_book, name = info
    pdf = lr.get_effective_pdf_bytes()
    if not pdf:
        return name, ""
    text = lr.select_section_text(
        pdf,
        start_book,
        end_book,
        offset=lr.effective_pdf_page_offset(),
        budget=NOTES_BUDGET,
    )
    return name, text or ""


def check_offer(sdp: str) -> None:
    if not API_KEY:
        raise HTTPException(status_code=503, detail="Voice is not configured on this server (no OpenAI key).")
    if not (sdp or "").lstrip().startswith("v=") or len(sdp) > MAX_SDP_CHARS:
        raise HTTPException(status_code=400, detail="Invalid SDP offer.")


def relay_offer(sdp: str, config: Dict[str, Any]) -> str:
    """Set the call up with our key and return OpenAI's SDP answer."""
    check_offer(sdp)
    try:
        resp = httpx.post(
            REALTIME_CALLS_URL,
            headers={"Authorization": f"Bearer {API_KEY}"},
            files={
                "sdp": (None, sdp, "application/sdp"),  # as is: SDP lines end in CRLF, the last one too
                "session": (None, json.dumps(config), "application/json"),
            },
            timeout=20.0,
        )
    except httpx.HTTPError as e:
        print(f"[Voice] call setup failed: {e}", flush=True)
        raise HTTPException(status_code=502, detail="Could not reach the voice service.")
    if resp.status_code >= 300:
        print(f"[Voice] OpenAI refused the call: {resp.status_code} {resp.text[:500]}", flush=True)
        raise HTTPException(status_code=502, detail=f"The voice service refused the call ({resp.status_code}).")
    return resp.text


@router.post("/api/voice/call")
def voice_call(req: VoiceCallRequest, authorization: Optional[str] = Header(None)) -> Dict[str, str]:
    check_offer(req.sdp)
    user_email = verify_token(authorization)
    tid = (req.textbook_id or bb.DEFAULT_BOOK_ID).strip() or bb.DEFAULT_BOOK_ID
    if not user_email and tid.startswith("user_"):
        tid = bb.DEFAULT_BOOK_ID
    hidden = cr.hidden_lectures(tid, authorization)
    cr.check_section_open(req.section_hint, hidden)
    with lr.request_book(tid, user_email, hidden):
        section_name, notes = _section_context((req.section_hint or "").strip() or None)
        instructions = build_instructions(
            book_label=lr.active_display_name(),
            section_name=section_name,
            notes_text=notes,
            lesson_section=(req.lesson_section or "").strip()[:200] or None,
            locale=req.locale,
            attachment_note=(req.attachment_note or "").strip()[:300] or None,
            opening=None if req.opening is None else " ".join(req.opening.split())[:300],
        )

    answer = relay_offer(req.sdp, session_config(instructions, voice=req.voice))
    print(f"[Voice] call started (model={VOICE_MODEL}, section={section_name!r})", flush=True)
    return {"sdp": answer}
