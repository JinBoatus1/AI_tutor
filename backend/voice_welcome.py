"""The spoken welcome: greet the student when they open the site, then hear what they want.

The greeting is a short text-to-speech clip, so it needs no microphone and costs little. Only when
the student may answer does the browser open a live call, whose one job is to find out where to
go; Learning Mode then starts the real tutoring call (voice_call.py) with what they asked for.

POST /api/voice/greeting      {name, course, locale, voice} -> {text, audio}   (audio: base64 MP3)
POST /api/voice/narrate       {text, voice} -> {text, audio}           (the product tour)
GET  /api/voice/sample        ?voice=&locale=               -> {text, audio}
POST /api/voice/welcome_call  {sdp, greeting, courses, last_course, locale, voice} -> {sdp}
"""

from __future__ import annotations

import base64
import os
import re
from functools import lru_cache
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException
from openai import OpenAIError
from pydantic import BaseModel, Field

from deps import require_openai_client
from voice_call import LOCALE_LANG, pick_voice, relay_offer, session_config

router = APIRouter()

TTS_MODEL = os.getenv("VOICE_TTS_MODEL", "gpt-4o-mini-tts")
MAX_NAME = 40
MAX_COURSE = 60
MAX_COURSES = 30
MAX_NARRATION = 500

_GREETING = {
    "en": {
        "hello": "Hello!",
        "hello_name": "Hello, {name}!",
        "continue": "Do you want to continue {course}? You can tell me right away.",
        "new": "What would you like to learn today? You can tell me right away.",
        "sample": "Hi, I'm your tutor. Let's work through it together, one step at a time.",
    },
    "zh": {
        "hello": "你好！",
        "hello_name": "你好，{name}！",
        "continue": "要继续学习 {course} 吗？直接告诉我就行。",
        "new": "今天想学什么？直接告诉我就行。",
        "sample": "你好，我是你的老师。我们一步一步来，一起把它弄懂。",
    },
    "es": {
        "hello": "¡Hola!",
        "hello_name": "¡Hola, {name}!",
        "continue": "¿Quieres continuar con {course}? Puedes decírmelo ahora mismo.",
        "new": "¿Qué te gustaría aprender hoy? Puedes decírmelo ahora mismo.",
        "sample": "Hola, soy tu tutor. Vamos a resolverlo juntos, paso a paso.",
    },
}


def _clean(text: Optional[str], limit: int) -> str:
    """One line of plain words: names and course titles come from the browser."""
    return re.sub(r"[\s\x00-\x1f{}<>]+", " ", text or "").strip()[:limit].strip()


def greeting_text(name: Optional[str], course: Optional[str], locale: str) -> str:
    words = _GREETING.get(locale, _GREETING["en"])
    name, course = _clean(name, MAX_NAME), _clean(course, MAX_COURSE)
    hello = words["hello_name"].format(name=name) if name else words["hello"]
    ask = words["continue"].format(course=course) if course else words["new"]
    return f"{hello}{'' if locale == 'zh' else ' '}{ask}"


@lru_cache(maxsize=256)
def _speak(text: str, voice: str) -> str:
    """Base64 MP3. Cached: greetings, samples and the tour are the same sentences again and again."""
    clip = require_openai_client().audio.speech.create(
        model=TTS_MODEL,
        voice=voice,
        input=text,
        instructions="A warm, friendly tutor talking to a student. Natural and unhurried.",
        response_format="mp3",
        timeout=20.0,
    )
    return base64.b64encode(clip.content).decode("ascii")


def _clip(text: str, voice: Optional[str]) -> Dict[str, str]:
    try:
        return {"text": text, "audio": _speak(text, pick_voice(voice))}
    except OpenAIError as e:
        print(f"[Voice] speech failed: {e.__class__.__name__}", flush=True)
        raise HTTPException(status_code=502, detail="Could not create the speech.") from e


class GreetingRequest(BaseModel):
    name: Optional[str] = None
    course: Optional[str] = None
    locale: str = "en"
    voice: Optional[str] = None


@router.post("/api/voice/greeting")
def voice_greeting(req: GreetingRequest) -> Dict[str, str]:
    return _clip(greeting_text(req.name, req.course, req.locale), req.voice)


class NarrateRequest(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_NARRATION)
    voice: Optional[str] = None


@router.post("/api/voice/narrate")
def voice_narrate(req: NarrateRequest) -> Dict[str, str]:
    text = _clean(req.text, MAX_NARRATION)
    if not text:
        raise HTTPException(status_code=400, detail="Nothing to say.")
    return _clip(text, req.voice)


@router.get("/api/voice/sample")
def voice_sample(voice: str, locale: str = "en") -> Dict[str, str]:
    return _clip(_GREETING.get(locale, _GREETING["en"])["sample"], voice)


class CourseRef(BaseModel):
    id: str
    label: str


class WelcomeCallRequest(BaseModel):
    sdp: str
    greeting: str = ""
    courses: List[CourseRef] = Field(default_factory=list)
    last_course: Optional[str] = None
    locale: str = "en"
    voice: Optional[str] = None


def welcome_tools(course_ids: List[str]) -> List[Dict[str, Any]]:
    course: Dict[str, Any] = {"type": "string", "description": "The course id, for the learning page."}
    if course_ids:
        course["enum"] = course_ids
    return [
        {
            "type": "function",
            "name": "open_page",
            "description": (
                "Take the student where they want to go. 'learning' opens a course with the tutor, who carries on "
                "the conversation; 'homework' is for working through an assignment; 'grades' shows their grades."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "page": {"type": "string", "enum": ["learning", "homework", "grades"]},
                    "course": course,
                    "request": {
                        "type": "string",
                        "description": (
                            "What the student said they want to do, in one sentence, e.g. 'explain aliasing'. "
                            "Empty if they only said yes."
                        ),
                    },
                },
                "required": ["page"],
            },
        },
        {
            "type": "function",
            "name": "dismiss",
            "description": "The student does not want anything now. Close the welcome.",
            "parameters": {"type": "object", "properties": {}},
        },
    ]


def welcome_instructions(req: WelcomeCallRequest) -> str:
    courses = "\n".join(f"- {_clean(c.id, 80)}: {_clean(c.label, MAX_COURSE)}" for c in req.courses[:MAX_COURSES])
    last = _clean(req.last_course, 80)
    return "\n".join(
        [
            "You welcome a student to a tutoring site by voice and find out where they want to go.",
            f'You have just said: "{_clean(req.greeting, 300)}" Do not greet them again.',
            f"The courses, as id: name\n{courses}",
            f"The course they studied last: {last}." if last else "They have not studied a course here yet.",
            "As soon as you know what they want, call open_page without saying anything first.",
            "- 'Yes' or 'continue' means: open the learning page with the course they studied last.",
            "- If they name another course or topic, or ask a question, open the learning page with the course that "
            "fits best and put what they asked in request. Do not answer it yourself; the tutor there will.",
            "- If they say no, or not now, call dismiss.",
            "- If you did not understand, ask one short question. Ignore background noise and speech not meant for you.",
            f"Speak {LOCALE_LANG.get(req.locale, 'English')} by default, but reply in whatever language they speak.",
        ]
    )


@router.post("/api/voice/welcome_call")
def voice_welcome_call(req: WelcomeCallRequest) -> Dict[str, str]:
    config = session_config(
        welcome_instructions(req),
        voice=req.voice,
        eagerness="high",  # a short yes or no: do not wait long for more
        tools=welcome_tools([_clean(c.id, 80) for c in req.courses[:MAX_COURSES]]),
    )
    return {"sdp": relay_offer(req.sdp, config)}
