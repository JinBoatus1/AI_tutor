"""The spoken welcome: what it says, what the welcome call may do, and the hand-over to the tutor."""

import base64
import json

import pytest
from fastapi.testclient import TestClient

import voice_call as vc
import voice_welcome as vw
from main import app

OFFER = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\n"


@pytest.mark.parametrize(
    "args, expected",
    [
        (("Bo", "DSP", "en"), "Hello, Bo! Do you want to continue DSP? You can tell me right away."),
        ((None, "DSP", "en"), "Hello! Do you want to continue DSP? You can tell me right away."),
        (("Bo", None, "xx"), "Hello, Bo! What would you like to learn today? You can tell me right away."),
        (("小金", "DSP", "zh"), "你好，小金！要继续学习 DSP 吗？直接告诉我就行。"),
    ],
)
def test_greeting_text(args, expected):
    assert vw.greeting_text(*args) == expected


def test_greeting_keeps_names_short_and_on_one_line():
    text = vw.greeting_text("a\n{b}" + "x" * 500, None, "en")
    assert "\n" not in text and "{" not in text
    assert len(text) < 150


class _Speech:
    def __init__(self):
        self.calls = []
        self.audio = self
        self.speech = self

    def create(self, **kw):
        self.calls.append(kw)
        return type("Clip", (), {"content": b"mp3"})()


def test_greeting_is_spoken_in_the_chosen_voice_and_cached(monkeypatch):
    fake = _Speech()
    vw._speak.cache_clear()
    monkeypatch.setattr(vw, "require_openai_client", lambda: fake)
    api = TestClient(app)
    body = {"name": "Bo", "course": "DSP", "voice": "coral"}
    for _ in range(2):
        r = api.post("/api/voice/greeting", json=body)
        assert r.status_code == 200, r.text
    assert base64.b64decode(r.json()["audio"]) == b"mp3"
    assert r.json()["text"].startswith("Hello, Bo!")
    assert [c["voice"] for c in fake.calls] == ["coral"]
    api.get("/api/voice/sample", params={"voice": "nope"})
    assert fake.calls[-1]["voice"] == vc.VOICE_NAME
    vw._speak.cache_clear()


def _relay(monkeypatch, path, body):
    seen = {}

    def fake_post(url, headers, files, timeout):
        seen.update(json.loads(files["session"][1]))
        return type("R", (), {"status_code": 201, "text": "v=0 answer"})()

    monkeypatch.setattr(vc, "API_KEY", "sk-test")
    monkeypatch.setattr(vc.httpx, "post", fake_post)
    r = TestClient(app).post(path, json={"sdp": OFFER, **body})
    assert r.status_code == 200, r.text
    return seen


def test_welcome_call_can_only_open_known_courses(monkeypatch):
    cfg = _relay(
        monkeypatch,
        "/api/voice/welcome_call",
        {"greeting": "Hello!", "courses": [{"id": "elen4810", "label": "DSP"}], "last_course": "elen4810", "voice": "ash"},
    )
    assert [t["name"] for t in cfg["tools"]] == ["open_page", "dismiss"]
    assert cfg["tools"][0]["parameters"]["properties"]["course"]["enum"] == ["elen4810"]
    assert "studied last: elen4810" in cfg["instructions"]
    assert cfg["audio"]["output"]["voice"] == "ash"


def test_tutor_picks_up_from_the_welcome_without_greeting_again(monkeypatch):
    body = {"textbook_id": "ieor4709", "voice": "sage"}
    asked = _relay(monkeypatch, "/api/voice/call", {**body, "opening": "explain  aliasing"})
    assert '"explain aliasing"' in asked["instructions"]
    assert "do not greet" in asked["instructions"]
    assert asked["audio"]["output"]["voice"] == "sage"
    assert [t["name"] for t in asked["tools"]] == ["write_in_chat"]
    resumed = _relay(monkeypatch, "/api/voice/call", {**body, "opening": ""})
    assert "carry on with the course" in resumed["instructions"]
    plain = _relay(monkeypatch, "/api/voice/call", body)
    assert "Start the call with a short, friendly greeting" in plain["instructions"]


def test_narrate_reads_the_tour_and_refuses_long_text(monkeypatch):
    fake = _Speech()
    vw._speak.cache_clear()
    monkeypatch.setattr(vw, "require_openai_client", lambda: fake)
    api = TestClient(app)
    assert api.post("/api/voice/narrate", json={"text": "Step one.", "voice": "ash"}).status_code == 200
    assert (fake.calls[0]["input"], fake.calls[0]["voice"]) == ("Step one.", "ash")
    assert api.post("/api/voice/narrate", json={"text": "x" * 501}).status_code == 422
    assert api.post("/api/voice/narrate", json={"text": " "}).status_code == 400
    vw._speak.cache_clear()
