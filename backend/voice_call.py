"""Voice calls with the tutor: a live, interruptible conversation in the Learning Mode chat.

The browser sends its WebRTC offer here with what the student has open. We build the
tutor's instructions — persona, spoken style, language and the open section's text — and
forward the offer to OpenAI's Realtime API with our key, so neither the key nor the notes
pass through the browser. The SDP answer goes back to the browser, which then talks to
OpenAI directly (audio, plus an "oai-events" data channel for transcripts).

POST /api/voice/call  {sdp, textbook_id, section_hint, lesson_section, locale} -> {sdp}
"""

from __future__ import annotations

import json
import os
from typing import Any, Dict, Optional

import httpx
from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

import builtin_books as bb
import learning_resources as lr
from auth import verify_token
from deps import API_KEY

router = APIRouter()

REALTIME_CALLS_URL = "https://api.openai.com/v1/realtime/calls"
VOICE_MODEL = os.getenv("VOICE_MODEL", "gpt-realtime-mini")
VOICE_NAME = os.getenv("VOICE_NAME", "marin")
VOICE_TRANSCRIBE_MODEL = os.getenv("VOICE_TRANSCRIBE_MODEL", "gpt-4o-mini-transcribe")

MAX_SDP_CHARS = 200_000
NOTES_BUDGET = 9000

LOCALE_LANG = {"en": "English", "zh": "Simplified Chinese (Mandarin)", "es": "Spanish"}


class VoiceCallRequest(BaseModel):
    sdp: str
    textbook_id: Optional[str] = None
    section_hint: Optional[str] = None
    lesson_section: Optional[str] = None
    locale: str = "en"


def build_instructions(
    *,
    book_label: str,
    section_name: Optional[str],
    notes_text: str,
    lesson_section: Optional[str],
    locale: str,
) -> str:
    """The tutor's standing instructions for one call."""
    lang = LOCALE_LANG.get(locale, "English")
    parts = [
        f"You are a warm, patient tutor for {book_label}, sitting next to the student while they study.",
        "This is a live voice conversation. Speak naturally, like a teacher talking, not like a written answer:",
        "- Keep each turn short: one to three sentences, then let the student respond.",
        "- Never read out formulas in symbols or LaTeX. Say them in words, e.g. 'x bar is at least c'.",
        "- Teach by asking: check what the student thinks before explaining, and give hints before answers.",
        "- If the student interrupts, stop and follow their question.",
        "- If you are unsure what they said, ask them to repeat.",
        f"Speak {lang} by default, but reply in whatever language the student speaks.",
    ]
    if section_name:
        parts.append(f"\nThe student has this section open: {section_name}.")
    if lesson_section:
        parts.append(f"In the interactive lesson they are on the part titled: {lesson_section}.")
    if notes_text:
        parts.append(
            "Ground your explanations in the course material below. When you use it, say where it comes "
            "from (for example 'the example after Lemma 4.1'), so the student can find it.\n"
            f"--- Course material ({section_name or 'open section'}) ---\n{notes_text}\n--- End ---"
        )
    parts.append(
        "\nStart the call with a short, friendly greeting (one sentence) and ask what they would like to work on"
        + (" in this section." if section_name else ".")
    )
    return "\n".join(parts)


def session_config(instructions: str) -> Dict[str, Any]:
    return {
        "type": "realtime",
        "model": VOICE_MODEL,
        "instructions": instructions,
        "audio": {
            "input": {
                "transcription": {"model": VOICE_TRANSCRIBE_MODEL},
                "turn_detection": {"type": "semantic_vad", "eagerness": "medium"},
            },
            "output": {"voice": VOICE_NAME},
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


@router.post("/api/voice/call")
def voice_call(req: VoiceCallRequest, authorization: Optional[str] = Header(None)) -> Dict[str, str]:
    if not API_KEY:
        raise HTTPException(status_code=503, detail="Voice is not configured on this server (no OpenAI key).")
    sdp = req.sdp or ""  # sent as is: SDP lines end in CRLF, including the last one
    if not sdp.lstrip().startswith("v=") or len(sdp) > MAX_SDP_CHARS:
        raise HTTPException(status_code=400, detail="Invalid SDP offer.")

    user_email = verify_token(authorization)
    tid = (req.textbook_id or bb.DEFAULT_BOOK_ID).strip() or bb.DEFAULT_BOOK_ID
    if not user_email and tid.startswith("user_"):
        tid = bb.DEFAULT_BOOK_ID
    with lr.request_book(tid, user_email):
        section_name, notes = _section_context((req.section_hint or "").strip() or None)
        instructions = build_instructions(
            book_label=lr.active_display_name(),
            section_name=section_name,
            notes_text=notes,
            lesson_section=(req.lesson_section or "").strip()[:200] or None,
            locale=req.locale,
        )

    try:
        resp = httpx.post(
            REALTIME_CALLS_URL,
            headers={"Authorization": f"Bearer {API_KEY}"},
            files={
                "sdp": (None, sdp, "application/sdp"),
                "session": (None, json.dumps(session_config(instructions)), "application/json"),
            },
            timeout=20.0,
        )
    except httpx.HTTPError as e:
        print(f"[Voice] call setup failed: {e}", flush=True)
        raise HTTPException(status_code=502, detail="Could not reach the voice service.")
    if resp.status_code >= 300:
        print(f"[Voice] OpenAI refused the call: {resp.status_code} {resp.text[:500]}", flush=True)
        raise HTTPException(status_code=502, detail=f"The voice service refused the call ({resp.status_code}).")
    print(f"[Voice] call started (model={VOICE_MODEL}, section={section_name!r})", flush=True)
    return {"sdp": resp.text}
