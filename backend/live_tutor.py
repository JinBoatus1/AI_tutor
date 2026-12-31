"""Live Tutor: watch a student's workspace on camera and tutor them through ONE problem.

The browser does the cheap, continuous work (camera frames, motion/idle detection, voice
activity detection). It calls this module only at moments that need a model:

- POST /api/live_tutor/transcribe    audio clip -> text (speech-to-text)
- POST /api/live_tutor/read_problem  camera frame -> problem statement
- POST /api/live_tutor/turn          one tutoring turn (student spoke, went idle, or asked)

A turn is stateless on the server: the client sends the problem, the latest frame of the
student's paper, the short dialogue so far and the current hint level, and gets back what
the tutor says plus what it saw. That keeps "one problem" sessions simple and cheap.
"""

from __future__ import annotations

import io
import json
import os
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from openai import OpenAIError
from pydantic import BaseModel, Field

from deps import create_chat_completion, require_openai_client

router = APIRouter()

TUTOR_MODEL = os.getenv("LIVE_TUTOR_MODEL", "gpt-5.2")
STT_MODEL = os.getenv("LIVE_TUTOR_STT_MODEL", "whisper-1")

MAX_AUDIO_BYTES = 10 * 1024 * 1024
MAX_FRAME_B64_CHARS = 4 * 1024 * 1024
MAX_HISTORY_TURNS = 16
MAX_HINT_LEVEL = 4

# Whisper tends to "hear" these in silence or noise; treat them as nothing said.
_STT_HALLUCINATIONS = {
    "",
    "you",
    "thank you.",
    "thank you",
    "thanks for watching!",
    "thank you for watching!",
    "thank you for watching.",
    "thanks for watching.",
    "bye.",
    "谢谢观看",
    "谢谢大家",
    "字幕由amara.org社区提供",
    "请不吝点赞 订阅 转发 打赏支持明镜与点点栏目",
}

LOCALE_LANG = {"en": "English", "zh": "Simplified Chinese", "es": "Spanish"}

Trigger = Literal["voice", "idle", "manual", "start"]


class LiveTurn(BaseModel):
    role: Literal["student", "tutor"]
    text: str


class LiveTurnRequest(BaseModel):
    problem: str = ""
    frame_b64: Optional[str] = None  # JPEG/PNG, with or without data: prefix
    trigger: Trigger = "manual"
    utterance: Optional[str] = None  # what the student just said (trigger == "voice")
    history: List[LiveTurn] = Field(default_factory=list)
    hint_level: int = 0
    idle_seconds: Optional[int] = None
    locale: str = "en"


class LiveTurnResponse(BaseModel):
    respond: bool  # False when the student was talking to themselves; stay quiet
    reply: str
    status: Literal["not_started", "working", "stuck", "mistake", "solved"]
    hint_level: int
    observation: str  # what the tutor saw on the paper (shown small in the UI)


class ReadProblemRequest(BaseModel):
    frame_b64: str
    locale: str = "en"


SYSTEM_PROMPT = """You are a patient one-on-one math tutor sitting next to a student while they work
on ONE problem on paper. You see their paper through a webcam snapshot and hear what they say.
Your goal is that the STUDENT finishes the problem themselves, step by step.

How you tutor:
- Look at the snapshot first. Work out which step they are on, what is correct so far, and
  whether there is a mistake. If the image is blurry, cut off or shows no work, say so briefly
  and ask them to adjust the camera or paper.
- Use a hint ladder. The current hint level is given to you. Move up at most ONE level per turn,
  and only when the student is stuck or asks for more help; move down to 0-1 when they are
  progressing on their own.
    0 = check in / ask what they are thinking or trying ("What's your plan for this step?")
    1 = nudge: name the idea or tool that applies, as a question
    2 = point to the exact spot in their work that needs attention, or the specific next move
    3 = show HOW to start the next step (a partial line they can finish)
    4 = fully work the next step only, then hand control back
  Never reveal the full solution or final answer unless the student has already reached it or
  has explicitly insisted after a level-4 hint.
- If you spot a mistake, do not just fix it: point at where it is and ask them to re-check it.
- When their work shows the correct final answer, confirm it, praise one specific thing they
  did well, and set status "solved".
- Speak like a person talking out loud: 1-3 short sentences, warm, no headings or bullet lists.
  Your reply will be read aloud, so keep math light; use simple inline LaTeX ($x^2$) only when
  needed.
- Reply in {language}.

Trigger handling:
- "start": the student just started. Greet briefly, confirm the problem you see, and ask how
  they plan to begin. Hint level 0.
- "voice": the student said something. If it is clearly NOT addressed to you (reading the
  problem aloud, self-talk, talking to someone else, noise), set respond=false and reply "".
  If they ask for help or ask a question, answer it at the right hint level.
- "idle": the student has not moved for a while. Gently check whether they are stuck,
  referring to what you see on the page ("Looks like you stopped after expanding the square —
  want a hint for the next step?"). Do not give the hint yet unless the work shows a clear
  mistake; offer it.
- "manual": the student pressed "help". Give the next appropriate hint.

Return ONLY a JSON object with these keys:
{{"respond": true|false,
  "reply": "what you say to the student",
  "status": "not_started"|"working"|"stuck"|"mistake"|"solved",
  "hint_level": 0-4,
  "observation": "one short sentence on what is written on the paper right now"}}
"""


def _strip_data_url(b64: str) -> str:
    s = (b64 or "").strip()
    if s.startswith("data:") and "base64," in s:
        return s.split("base64,", 1)[1]
    return s


def _frame_data_url(b64: str) -> str:
    s = (b64 or "").strip()
    if s.startswith("data:"):
        return s
    return f"data:image/jpeg;base64,{s}"


def _language(locale: str) -> str:
    return LOCALE_LANG.get((locale or "en").split("-")[0].lower(), "English")


def _clamp_hint(v: Any) -> int:
    try:
        n = int(v)
    except (TypeError, ValueError):
        return 0
    return max(0, min(MAX_HINT_LEVEL, n))


def _parse_json_object(raw: str) -> Dict[str, Any]:
    text = (raw or "").strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.lower().startswith("json"):
            text = text[4:]
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("no JSON object in model output")
    return json.loads(text[start : end + 1])


def build_turn_messages(req: LiveTurnRequest) -> List[Dict[str, Any]]:
    """Messages for one tutoring turn. Pure function so it can be unit-tested."""
    messages: List[Dict[str, Any]] = [
        {"role": "system", "content": SYSTEM_PROMPT.format(language=_language(req.locale))}
    ]
    for turn in req.history[-MAX_HISTORY_TURNS:]:
        text = (turn.text or "").strip()
        if not text:
            continue
        messages.append({"role": "assistant" if turn.role == "tutor" else "user", "content": text})

    lines = [
        f"Problem: {req.problem.strip() or '(not typed — read it from the paper in the snapshot)'}",
        f"Trigger: {req.trigger}",
        f"Current hint level: {_clamp_hint(req.hint_level)}",
    ]
    if req.trigger == "idle" and req.idle_seconds:
        lines.append(f"The student has not moved for about {int(req.idle_seconds)} seconds.")
    if req.trigger == "voice":
        lines.append(f'The student just said: "{(req.utterance or "").strip()}"')
    if not req.frame_b64:
        lines.append("(No camera snapshot this turn.)")

    content: List[Dict[str, Any]] = [{"type": "text", "text": "\n".join(lines)}]
    if req.frame_b64:
        content.append({"type": "image_url", "image_url": {"url": _frame_data_url(req.frame_b64)}})
    messages.append({"role": "user", "content": content})
    return messages


def normalize_turn_output(data: Dict[str, Any], req: LiveTurnRequest) -> LiveTurnResponse:
    status = data.get("status")
    if status not in ("not_started", "working", "stuck", "mistake", "solved"):
        status = "working"
    reply = str(data.get("reply") or "").strip()
    respond = bool(data.get("respond", True)) and bool(reply)
    # Only a voice turn may stay silent; idle/manual/start always need an answer.
    if not respond and req.trigger != "voice":
        respond = True
        reply = reply or "How is it going? Tell me where you are and I can give you a hint."
    # Never jump more than one rung up the ladder in a single turn.
    prev = _clamp_hint(req.hint_level)
    level = min(_clamp_hint(data.get("hint_level", prev)), prev + 1)
    return LiveTurnResponse(
        respond=respond,
        reply=reply if respond else "",
        status=status,
        hint_level=level,
        observation=str(data.get("observation") or "").strip(),
    )


@router.post("/api/live_tutor/turn", response_model=LiveTurnResponse)
def live_tutor_turn(req: LiveTurnRequest) -> LiveTurnResponse:
    if req.frame_b64 and len(req.frame_b64) > MAX_FRAME_B64_CHARS:
        raise HTTPException(status_code=413, detail="Camera frame too large.")
    if req.trigger == "voice" and not (req.utterance or "").strip():
        raise HTTPException(status_code=400, detail="Voice turn needs an utterance.")

    resp = create_chat_completion(
        model=TUTOR_MODEL,
        messages=build_turn_messages(req),
        response_format={"type": "json_object"},
        timeout=60.0,
    )
    raw = resp.choices[0].message.content or ""
    try:
        data = _parse_json_object(raw)
    except (ValueError, json.JSONDecodeError):
        data = {"respond": True, "reply": raw.strip(), "status": "working", "hint_level": req.hint_level}
    return normalize_turn_output(data, req)


@router.post("/api/live_tutor/read_problem")
def live_tutor_read_problem(req: ReadProblemRequest) -> Dict[str, str]:
    if not req.frame_b64:
        raise HTTPException(status_code=400, detail="Missing camera frame.")
    if len(req.frame_b64) > MAX_FRAME_B64_CHARS:
        raise HTTPException(status_code=413, detail="Camera frame too large.")
    resp = create_chat_completion(
        model=TUTOR_MODEL,
        messages=[
            {
                "role": "system",
                "content": (
                    "Transcribe the math problem statement visible in the image, exactly, using "
                    "Markdown with inline LaTeX ($...$). Only the problem statement, not any "
                    "student work or solution. If no problem is readable, return exactly: NONE"
                ),
            },
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "Read the problem."},
                    {"type": "image_url", "image_url": {"url": _frame_data_url(req.frame_b64)}},
                ],
            },
        ],
        timeout=60.0,
    )
    text = (resp.choices[0].message.content or "").strip()
    return {"problem": "" if text.upper() == "NONE" else text}


def clean_transcript(text: str) -> str:
    t = (text or "").strip()
    return "" if t.lower() in _STT_HALLUCINATIONS else t


@router.post("/api/live_tutor/transcribe")
async def live_tutor_transcribe(
    audio: UploadFile = File(...),
    locale: str = Form("en"),
) -> Dict[str, str]:
    data = await audio.read()
    if not data:
        return {"text": ""}
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Audio clip too large.")

    client = require_openai_client()
    buf = io.BytesIO(data)
    buf.name = audio.filename or "speech.webm"  # the SDK infers the format from the name
    lang = (locale or "en").split("-")[0].lower()
    try:
        kwargs: Dict[str, Any] = {
            "model": STT_MODEL,
            "file": buf,
            "prompt": "A student working on a math problem asks a tutor for help.",
            "timeout": 30.0,
        }
        if lang in LOCALE_LANG:
            kwargs["language"] = lang
        result = client.audio.transcriptions.create(**kwargs)
    except OpenAIError as exc:
        raise HTTPException(status_code=502, detail=f"Transcription failed: {exc.__class__.__name__}") from exc
    return {"text": clean_transcript(getattr(result, "text", "") or "")}


__all__ = ["router", "build_turn_messages", "normalize_turn_output", "clean_transcript", "LiveTurnRequest"]
