"""Talk through one homework problem by voice.

POST /api/homework/{hid}/problems/{pid}/voice_call   {sdp, locale, voice} -> {sdp}
POST /api/homework/{hid}/problems/{pid}/spoken       {messages: [{role, text}]} -> {messages, status}

What was said is kept in the problem's main conversation, so the written tutor can build on it.
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter
from pydantic import BaseModel, Field

import homework_store as store
from homework import MAIN_THREAD, MAX_MAIN_CONTEXT, Owners, _load, _mutate, _problem, _thread
from voice_call import LOCALE_LANG, WRITE_IN_CHAT_TOOL, check_offer, relay_offer, session_config, speaking_rules

router = APIRouter(prefix="/api/homework")

MAX_STATEMENT = 8000
MAX_APPROACH = 4000

# The written tutor already has the problem, the notes and this conversation in front of it.
WRITE_TOOL: Dict[str, Any] = {
    **WRITE_IN_CHAT_TOOL,
    "parameters": {
        "type": "object",
        "properties": {
            "question": {
                "type": "string",
                "description": (
                    "What to write, in one short sentence, e.g. 'the full solution of part (a)' or 'why the ROC "
                    "must be a ring'. The written tutor sees the problem, so do not restate it or its formulas."
                ),
            }
        },
        "required": ["question"],
    },
}


class HomeworkCallRequest(BaseModel):
    sdp: str
    locale: str = "en"
    voice: Optional[str] = None


class SpokenLine(BaseModel):
    role: Literal["student", "tutor"]
    text: str = Field(max_length=8000)


class SpokenLines(BaseModel):
    messages: List[SpokenLine] = Field(max_length=400)


def homework_instructions(problem: Dict[str, Any], locale: str) -> str:
    parts = [
        "You are a warm, patient tutor sitting next to a student who is working through one homework problem. "
        "The problem and their own approach notes are on their screen, so refer to them; never read them out in full.",
        *speaking_rules(LOCALE_LANG.get(locale, "English")),
        "- When they ask how to do it, give the next useful idea or step and let them try. Work it out yourself "
        "before judging their answer.",
        "- For write_in_chat, only say what to write (e.g. 'the full solution of part (a)'); the written tutor sees "
        "the problem.",
        f"\nPROBLEM {problem['label']}:\n{problem['statement'][:MAX_STATEMENT]}",
    ]
    if problem.get("has_figure"):
        parts.append("The problem has a figure that you cannot see; use write_in_chat for anything that depends on it.")
    approach = problem.get("approach", "").strip()
    parts.append(f"\nTHE STUDENT'S APPROACH NOTES:\n{approach[:MAX_APPROACH] or '(nothing written yet)'}")
    main = _thread(problem, MAIN_THREAD)
    recent = (main["messages"] if main else [])[-MAX_MAIN_CONTEXT:]
    if recent:
        lines = "\n\n".join(f"{m['role'].upper()}: {m['text'][:2000]}" for m in recent)
        parts.append(f"\nTHE WRITTEN CONVERSATION SO FAR:\n{lines}")
    parts.append(
        "\nStart the call with one short sentence: name the problem and ask where they are stuck"
        + (", or offer to go on from the last point discussed." if recent else ".")
    )
    return "\n".join(parts)


@router.post("/{hid}/problems/{pid}/voice_call")
def homework_voice_call(hid: str, pid: str, req: HomeworkCallRequest, owners: List[str] = Owners) -> Dict[str, str]:
    check_offer(req.sdp)
    problem = _problem(_load(hid, owners), pid)
    config = session_config(homework_instructions(problem, req.locale), voice=req.voice, tools=[WRITE_TOOL])
    return {"sdp": relay_offer(req.sdp, config)}


@router.post("/{hid}/problems/{pid}/spoken")
def save_spoken(hid: str, pid: str, body: SpokenLines, owners: List[str] = Owners):
    at = store.now_iso()
    added = [{"role": m.role, "text": m.text.strip(), "at": at} for m in body.messages if m.text.strip()]

    def change(doc: Dict[str, Any]) -> None:
        problem = _problem(doc, pid)
        _thread(problem, MAIN_THREAD)["messages"].extend(added)
        if added and problem["status"] == "todo":
            problem["status"] = "in_progress"

    return {"messages": added, "status": _problem(_mutate(hid, owners, change), pid)["status"]}
