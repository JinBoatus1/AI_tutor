"""Tests for the Live Tutor endpoints. The OpenAI client is faked; no network.

Run from backend/: pytest test_live_tutor.py
"""

import json
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import live_tutor as lt


def _fake_completion(content: str):
    return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))])


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(lt.router)
    return TestClient(app)


def test_build_messages_includes_frame_history_and_trigger():
    req = lt.LiveTurnRequest(
        problem="Solve $x^2-5x+6=0$",
        frame_b64="QUJD",
        trigger="voice",
        utterance="I need help",
        history=[{"role": "tutor", "text": "Hi!"}, {"role": "student", "text": "ok"}],
        hint_level=2,
        locale="zh",
    )
    msgs = lt.build_turn_messages(req)
    assert "Simplified Chinese" in msgs[0]["content"]
    assert msgs[1] == {"role": "assistant", "content": "Hi!"}
    assert msgs[2] == {"role": "user", "content": "ok"}
    last = msgs[-1]["content"]
    assert "Trigger: voice" in last[0]["text"]
    assert '"I need help"' in last[0]["text"]
    assert "Current hint level: 2" in last[0]["text"]
    assert last[1]["image_url"]["url"] == "data:image/jpeg;base64,QUJD"


def test_normalize_limits_hint_jump_and_silences_only_voice():
    voice = lt.LiveTurnRequest(trigger="voice", utterance="hmm", hint_level=1)
    out = lt.normalize_turn_output({"respond": False, "reply": "", "status": "working", "hint_level": 4}, voice)
    assert out.respond is False and out.reply == ""
    assert out.hint_level == 2  # at most one rung up

    idle = lt.LiveTurnRequest(trigger="idle", hint_level=0)
    out = lt.normalize_turn_output({"respond": False, "reply": "", "status": "bogus"}, idle)
    assert out.respond is True and out.reply
    assert out.status == "working"


def test_turn_route_parses_model_json(client, monkeypatch):
    captured = {}

    def fake_create(**kwargs):
        captured.update(kwargs)
        return _fake_completion(
            "```json\n"
            + json.dumps(
                {
                    "respond": True,
                    "reply": "Looks like you factored it. Which two numbers multiply to 6?",
                    "status": "stuck",
                    "hint_level": 1,
                    "observation": "Student wrote x^2-5x+6=0 and stopped.",
                }
            )
            + "\n```"
        )

    monkeypatch.setattr(lt, "create_chat_completion", fake_create)
    r = client.post("/api/live_tutor/turn", json={"problem": "p", "trigger": "idle", "idle_seconds": 90})
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "stuck" and body["hint_level"] == 1
    assert captured["response_format"] == {"type": "json_object"}
    assert "about 90 seconds" in captured["messages"][-1]["content"][0]["text"]


def test_turn_route_rejects_empty_voice(client):
    r = client.post("/api/live_tutor/turn", json={"trigger": "voice", "utterance": "  "})
    assert r.status_code == 400


def test_read_problem_none(client, monkeypatch):
    monkeypatch.setattr(lt, "create_chat_completion", lambda **kw: _fake_completion("NONE"))
    r = client.post("/api/live_tutor/read_problem", json={"frame_b64": "QUJD"})
    assert r.json() == {"problem": ""}


def test_transcribe_filters_hallucinations(client, monkeypatch):
    calls = []

    class FakeTranscriptions:
        def create(self, **kwargs):
            calls.append(kwargs)
            return SimpleNamespace(text="Thank you for watching!" if len(calls) == 1 else "我需要帮助")

    fake = SimpleNamespace(audio=SimpleNamespace(transcriptions=FakeTranscriptions()))
    monkeypatch.setattr(lt, "require_openai_client", lambda: fake)

    files = {"audio": ("speech.webm", b"\x1a\x45\xdf\xa3fake", "audio/webm")}
    assert client.post("/api/live_tutor/transcribe", files=files, data={"locale": "en"}).json() == {"text": ""}
    assert lt.clean_transcript("Thanks for watching!") == ""
    r = client.post("/api/live_tutor/transcribe", files=files, data={"locale": "zh"})
    assert r.json() == {"text": "我需要帮助"}
    assert calls[1]["language"] == "zh"
    assert calls[1]["file"].name == "speech.webm"
