"""Opening lectures one by one: who may change it, and that a closed lecture stays closed."""

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

import api_routes
import auth
import course_release as cr
import database
import learning_resources as lr
import voice_call as vc
from main import app

client = TestClient(app)
URL = "/api/courses/ieor4709/release"
PROF = {"Authorization": "Bearer prof@columbia.edu"}
STUDENT = {"Authorization": "Bearer student@columbia.edu"}


@pytest.fixture(autouse=True)
def env(monkeypatch, tmp_path):
    monkeypatch.setattr(cr, "RELEASE_DIR", str(tmp_path))
    monkeypatch.setattr(database, "_db", None)
    monkeypatch.setenv("COURSE_INSTRUCTORS", "focs:x@y.edu; ieor4709: Prof@columbia.edu , ta@columbia.edu")
    monkeypatch.setattr(cr, "verified_email", lambda a: a[7:] if a else None)
    cr._cache.clear()
    yield
    cr._cache.clear()


def put(lectures, headers=PROF):
    return client.put(URL, json={"lectures": lectures}, headers=headers)


def row(lid, headers=None):
    return next(r for r in client.get(URL, headers=headers or {}).json()["lectures"] if r["id"] == lid)


def pages(start, end, headers=None):
    return client.get(
        "/api/textbook_pages", params={"textbook_id": "ieor4709", "start_book": start, "end_book": end}, headers=headers or {}
    )


def test_an_unmanaged_course_is_fully_open():
    body = client.get(URL).json()
    assert len(body["lectures"]) == 27
    assert all(r["open"] for r in body["lectures"])
    assert body["can_manage"] is False


def test_only_this_courses_instructors_can_change_it():
    assert put({"9": {"state": "closed"}}, STUDENT).status_code == 403
    assert put({"9": {"state": "closed"}}, {}).status_code == 403
    assert put({"9": {"state": "closed"}}, {"Authorization": "Bearer x@y.edu"}).status_code == 403
    assert row("9")["open"] is True
    assert put({"9": {"state": "closed"}}).status_code == 200
    assert row("9")["open"] is False
    assert client.get(URL, headers=PROF).json()["can_manage"] is True


def test_an_unverified_email_is_not_an_instructor(monkeypatch):
    monkeypatch.setattr(auth, "_ensure_init", lambda: True)
    claims = {"email": "prof@columbia.edu", "email_verified": False}
    monkeypatch.setattr(auth.firebase_auth, "verify_id_token", lambda t: claims)
    assert auth.verified_email("Bearer t") is None
    claims["email_verified"] = True
    assert auth.verified_email("Bearer t") == "prof@columbia.edu"


def test_a_scheduled_lecture_opens_by_itself():
    now = datetime.now(timezone.utc)
    assert put({"9": {"state": "scheduled", "opens_at": (now + timedelta(days=1)).isoformat()}}).status_code == 200
    assert row("9")["open"] is False
    setting = cr.load("ieor4709")["9"]
    assert cr.is_open(setting, now + timedelta(days=2)) is True


@pytest.mark.parametrize("bad", [{"9": {"state": "scheduled"}}, {"9": {"state": "scheduled", "opens_at": "2027-01-20T10:00:00"}}, {"99": {"state": "closed"}}])
def test_bad_settings_are_refused(bad):
    assert put(bad).status_code == 400


def test_closed_pages_are_refused_even_inside_a_wider_range():
    put({"8": {"state": "closed"}})
    assert pages(27, 31).status_code == 403
    assert pages(20, 28).status_code == 403
    assert pages(24, 26).status_code == 200
    assert pages(27, 27, PROF).status_code == 200


def test_the_tutor_does_not_see_a_closed_lecture(monkeypatch):
    put({"8": {"state": "closed"}})
    seen = {}

    def direct(msg, email, hint, tid):
        seen["titles"] = list(lr.get_effective_raw())
        return {"reply": "ok"}

    monkeypatch.setattr(api_routes, "_chat_direct_in_section", direct)
    ask = lambda hint, h=None: client.post("/api/chat", json={"message": "hi", "textbook_id": "ieor4709", "section_hint": hint}, headers=h or {})
    assert ask("8").status_code == 403
    assert ask("7").status_code == 200
    assert not any(t.startswith("8 ") for t in seen["titles"])
    assert ask("8", PROF).status_code == 200
    assert any(t.startswith("8 ") for t in seen["titles"])


def test_a_voice_call_cannot_open_a_closed_lecture(monkeypatch):
    put({"8": {"state": "closed"}})
    monkeypatch.setattr(vc, "check_offer", lambda sdp: None)
    monkeypatch.setattr(vc, "relay_offer", lambda sdp, config: "v=0")
    call = lambda hint: client.post("/api/voice/call", json={"sdp": "v=0", "textbook_id": "ieor4709", "section_hint": hint})
    assert call("8").status_code == 403
    assert call("7").status_code == 200


def test_a_database_error_does_not_break_the_course(monkeypatch):
    def boom(_):
        raise RuntimeError("down")

    monkeypatch.setattr(cr, "_read", boom)
    assert cr.hidden_lectures("ieor4709", None) == frozenset()
