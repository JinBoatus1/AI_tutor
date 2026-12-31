"""Which lectures of a course students can open, and when.

An instructor sets each lecture of a builtin book to open, closed, or opening at a date. A
lecture with no setting is open, so a course nobody manages behaves as it always has.

Instructors are listed in COURSE_INSTRUCTORS, e.g. "ieor4709:a@x.edu,b@x.edu;elen4810:c@x.edu".
Settings live in MongoDB when connected, in files under data/course_release/ otherwise.
"""

from __future__ import annotations

import json
import os
import threading
import time
from datetime import datetime, timezone
from typing import Any, Dict, FrozenSet, List, Literal, Optional

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field

import builtin_books as bb
import database
from auth import verified_email

router = APIRouter()

RELEASE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "course_release")
CACHE_SECONDS = 15.0
NOT_OPEN_DETAIL = "This lecture is not open yet."

_lock = threading.Lock()
_cache: Dict[str, tuple[float, Dict[str, Any]]] = {}


class LectureSetting(BaseModel):
    state: Literal["open", "closed", "scheduled"]
    opens_at: Optional[datetime] = None


class ReleaseUpdate(BaseModel):
    lectures: Dict[str, LectureSetting] = Field(default_factory=dict)


def lecture_id(title: str) -> str:
    """ "8 Likelihood Ratio Tests" -> "8" """
    return (title or "").strip().split(" ", 1)[0]


def lecture_of_hint(hint: Optional[str]) -> str:
    """ "8.1" -> "8" """
    return lecture_id(hint or "").split(".", 1)[0]


def _instructors(book_id: str) -> FrozenSet[str]:
    for entry in os.getenv("COURSE_INSTRUCTORS", "").split(";"):
        book, _, emails = entry.partition(":")
        if book.strip() == book_id:
            return frozenset(e.strip().lower() for e in emails.split(",") if e.strip())
    return frozenset()


def can_manage(book_id: str, authorization: Optional[str]) -> bool:
    allowed = _instructors(book_id)
    if not allowed:
        return False
    email = verified_email(authorization)
    return bool(email) and email.lower() in allowed


def _path(book_id: str) -> str:
    return os.path.join(RELEASE_DIR, f"{book_id}.json")


def _read(book_id: str) -> Dict[str, Any]:
    col = database.course_release()
    if col is not None:
        return (col.find_one({"_id": book_id}) or {}).get("lectures") or {}
    try:
        with open(_path(book_id), encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def load(book_id: str) -> Dict[str, Any]:
    """The saved settings, remembered briefly: every chat message asks for them."""
    now = time.monotonic()
    with _lock:
        hit = _cache.get(book_id)
    if hit and now - hit[0] < CACHE_SECONDS:
        return hit[1]
    try:
        settings = _read(book_id)
    except Exception as e:
        # The course must keep working while the database is down: use what we last knew.
        print(f"[Release] could not read settings for {book_id}: {e}", flush=True)
        return hit[1] if hit else {}
    with _lock:
        _cache[book_id] = (now, settings)
    return settings


def save(book_id: str, settings: Dict[str, Any]) -> None:
    col = database.course_release()
    if col is not None:
        col.replace_one({"_id": book_id}, {"lectures": settings}, upsert=True)
    else:
        os.makedirs(RELEASE_DIR, exist_ok=True)
        tmp = _path(book_id) + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(settings, f, indent=2)
        os.replace(tmp, _path(book_id))
    with _lock:
        _cache[book_id] = (time.monotonic(), settings)


def is_open(setting: Optional[Dict[str, Any]], now: Optional[datetime] = None) -> bool:
    if not setting or setting.get("state") == "open":
        return True
    if setting.get("state") == "scheduled" and setting.get("opens_at"):
        return (now or datetime.now(timezone.utc)) >= datetime.fromisoformat(setting["opens_at"])
    return False


def _lecture_titles(book_id: str) -> List[str]:
    return [k for k, v in (bb.load_outline(book_id) or {}).items() if isinstance(v, dict)]


def hidden_lectures(book_id: str, authorization: Optional[str]) -> FrozenSet[str]:
    """Lectures this caller may not open. Empty for the course's instructors."""
    if not bb.is_builtin(book_id):
        return frozenset()
    closed = frozenset(i for i, s in load(book_id).items() if not is_open(s))
    if closed and can_manage(book_id, authorization):
        return frozenset()
    return closed


def check_section_open(hint: Optional[str], hidden: FrozenSet[str]) -> None:
    if hint and lecture_of_hint(hint) in hidden:
        raise HTTPException(status_code=403, detail=NOT_OPEN_DETAIL)


def check_pages_open(book_id: str, start: int, end: int, hidden: FrozenSet[str]) -> None:
    """Refuse a page range that touches a hidden lecture, whatever section it claims to be."""
    if not hidden:
        return
    for title, node in (bb.load_outline(book_id) or {}).items():
        if not isinstance(node, dict) or lecture_id(title) not in hidden:
            continue
        r = node.get("_range") or node
        s = r.get("start")
        if s is not None and start <= (r.get("end") or s) and end >= s:
            raise HTTPException(status_code=403, detail=NOT_OPEN_DETAIL)


def _view(book_id: str, authorization: Optional[str]) -> Dict[str, Any]:
    settings = load(book_id)
    return {
        "book_id": book_id,
        "can_manage": can_manage(book_id, authorization),
        "lectures": [
            {
                "id": lecture_id(t),
                "title": t,
                "state": settings.get(lecture_id(t), {}).get("state", "open"),
                "opens_at": settings.get(lecture_id(t), {}).get("opens_at"),
                "open": is_open(settings.get(lecture_id(t))),
            }
            for t in _lecture_titles(book_id)
        ],
    }


@router.get("/api/courses/{book_id}/release")
def get_release(book_id: str, authorization: Optional[str] = Header(None)) -> Dict[str, Any]:
    if not bb.is_builtin(book_id):
        raise HTTPException(status_code=404, detail="Course not found")
    return _view(book_id, authorization)


@router.put("/api/courses/{book_id}/release")
def put_release(book_id: str, body: ReleaseUpdate, authorization: Optional[str] = Header(None)) -> Dict[str, Any]:
    if not bb.is_builtin(book_id):
        raise HTTPException(status_code=404, detail="Course not found")
    if not can_manage(book_id, authorization):
        raise HTTPException(status_code=403, detail="Only this course's instructors can change this.")
    known = {lecture_id(t) for t in _lecture_titles(book_id)}
    settings: Dict[str, Any] = {}
    for lid, s in body.lectures.items():
        if lid not in known:
            raise HTTPException(status_code=400, detail=f"Unknown lecture: {lid[:20]}")
        if s.state == "scheduled":
            if s.opens_at is None or s.opens_at.tzinfo is None:
                raise HTTPException(status_code=400, detail=f"Lecture {lid} needs an opening date and time.")
            settings[lid] = {"state": "scheduled", "opens_at": s.opens_at.astimezone(timezone.utc).isoformat()}
        elif s.state == "closed":
            settings[lid] = {"state": "closed", "opens_at": None}
    save(book_id, settings)
    return _view(book_id, authorization)
