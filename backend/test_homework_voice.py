"""Voice calls about a homework problem: what the tutor is told, and keeping what was said."""

import json

import pytest
from fastapi.testclient import TestClient

import database
import homework as hw
import homework_store as store
import voice_call as vc
from main import app

ME = {"X-Student-Id": "student_aaaa1111"}
OTHER = {"X-Student-Id": "student_bbbb2222"}


@pytest.fixture
def base(monkeypatch, tmp_path):
    monkeypatch.setattr(store, "HOMEWORK_DIR", str(tmp_path / "hw"))
    monkeypatch.setattr(database, "homework", lambda: None)
    monkeypatch.setattr(database, "homework_pages", lambda: None)
    problem = {**hw.new_problem("3", "Find the ROC.", [1], True), "id": "p3", "approach": "try partial fractions"}
    doc = store.create({"id": store.new_id(), "owner": "student:student_aaaa1111", "title": "HW", "filename": "a.pdf",
                        "page_count": 0, "active_problem": "p3", "problems": [problem]}, [])
    return f"/api/homework/{doc['id']}"


def test_spoken_lines_join_the_main_conversation_and_reach_the_next_call(base, monkeypatch):
    api, url = TestClient(app), f"{base}/problems/p3"
    lines = [{"role": "student", "text": "why is it causal"}, {"role": "tutor", "text": "look at the ROC"}, {"role": "tutor", "text": " "}]
    r = api.post(f"{url}/spoken", json={"messages": lines}, headers=ME)
    assert r.status_code == 200 and r.json()["status"] == "in_progress"
    main = api.get(base, headers=ME).json()["problems"][0]["threads"][0]["messages"]
    assert [m["text"] for m in main] == ["why is it causal", "look at the ROC"]

    seen = {}

    def fake_post(url, headers, files, timeout):
        seen.update(json.loads(files["session"][1]))
        return type("R", (), {"status_code": 201, "text": "v=0 answer"})()

    monkeypatch.setattr(vc, "API_KEY", "sk-test")
    monkeypatch.setattr(vc.httpx, "post", fake_post)
    r = api.post(f"{url}/voice_call", json={"sdp": "v=0\r\n", "voice": "ash"}, headers=ME)
    assert r.json() == {"sdp": "v=0 answer"}
    for part in ("Find the ROC.", "try partial fractions", "why is it causal", "figure that you cannot see"):
        assert part in seen["instructions"]
    assert seen["audio"]["output"]["voice"] == "ash"
    assert [t["name"] for t in seen["tools"]] == ["write_in_chat"]


def test_other_students_cannot_call_or_write(base, monkeypatch):
    monkeypatch.setattr(vc, "API_KEY", "sk-test")
    api, url = TestClient(app), f"{base}/problems/p3"
    assert api.post(f"{url}/voice_call", json={"sdp": "v=0\r\n"}, headers=OTHER).status_code == 404
    assert api.post(f"{url}/spoken", json={"messages": []}, headers=OTHER).status_code == 404
