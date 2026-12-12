"""Voice call setup: instructions, session config, and the relay to OpenAI (mocked)."""

import json

import httpx
import pytest
from fastapi.testclient import TestClient

import voice_call as vc
from main import app

OFFER = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\n"


def test_instructions_ground_the_tutor_in_the_open_section():
    text = vc.build_instructions(
        book_label="IEOR 4709",
        section_name="8 Likelihood Ratio Tests",
        notes_text="Lemma 4.1 (Neyman-Pearson Lemma) ...",
        lesson_section="Practice: a second strategy",
        locale="zh",
    )
    assert "IEOR 4709" in text
    assert "8 Likelihood Ratio Tests" in text
    assert "Lemma 4.1 (Neyman-Pearson Lemma)" in text
    assert "Practice: a second strategy" in text
    assert "Simplified Chinese" in text
    assert "one to three sentences" in text


def test_instructions_without_a_section_still_greet():
    text = vc.build_instructions(book_label="FOCS", section_name=None, notes_text="", lesson_section=None, locale="xx")
    assert "Course material" not in text
    assert "Speak English" in text
    assert "greeting" in text


def test_session_config_uses_the_mini_model_with_transcripts():
    cfg = vc.session_config("hi")
    assert cfg["type"] == "realtime"
    assert cfg["model"] == "gpt-realtime-mini"
    assert cfg["audio"]["input"]["transcription"]["model"]
    assert cfg["audio"]["input"]["turn_detection"]["type"] == "semantic_vad"
    assert cfg["audio"]["output"]["voice"]


class _Resp:
    def __init__(self, status_code, text):
        self.status_code = status_code
        self.text = text


def test_call_relays_the_offer_with_the_sections_notes(monkeypatch):
    seen = {}

    def fake_post(url, headers, files, timeout):
        seen["url"] = url
        seen["auth"] = headers["Authorization"]
        seen["sdp"] = files["sdp"][1]
        seen["session"] = json.loads(files["session"][1])
        return _Resp(201, "v=0 answer")

    monkeypatch.setattr(vc, "API_KEY", "sk-test")
    monkeypatch.setattr(vc.httpx, "post", fake_post)
    r = TestClient(app).post(
        "/api/voice/call",
        json={"sdp": OFFER, "textbook_id": "ieor4709", "section_hint": "8", "locale": "en"},
    )
    assert r.status_code == 200, r.text
    assert r.json() == {"sdp": "v=0 answer"}
    assert seen["url"] == vc.REALTIME_CALLS_URL
    assert seen["auth"] == "Bearer sk-test"
    assert seen["sdp"] == OFFER
    instructions = seen["session"]["instructions"]
    assert "8 Likelihood Ratio Tests" in instructions
    assert "Neyman" in instructions  # Lecture 8's notes made it into the call


def test_call_rejects_a_bad_offer(monkeypatch):
    monkeypatch.setattr(vc, "API_KEY", "sk-test")
    r = TestClient(app).post("/api/voice/call", json={"sdp": "hello"})
    assert r.status_code == 400


def test_call_without_a_key_is_unavailable(monkeypatch):
    monkeypatch.setattr(vc, "API_KEY", None)
    r = TestClient(app).post("/api/voice/call", json={"sdp": OFFER})
    assert r.status_code == 503


def test_openai_refusal_becomes_a_502(monkeypatch):
    monkeypatch.setattr(vc, "API_KEY", "sk-test")
    monkeypatch.setattr(vc.httpx, "post", lambda *a, **k: _Resp(400, "bad model"))
    r = TestClient(app).post("/api/voice/call", json={"sdp": OFFER})
    assert r.status_code == 502


def test_network_failure_becomes_a_502(monkeypatch):
    def boom(*a, **k):
        raise httpx.ConnectError("down")

    monkeypatch.setattr(vc, "API_KEY", "sk-test")
    monkeypatch.setattr(vc.httpx, "post", boom)
    r = TestClient(app).post("/api/voice/call", json={"sdp": OFFER})
    assert r.status_code == 502


def test_session_offers_the_write_in_chat_tool():
    cfg = vc.session_config("hi")
    assert cfg["tool_choice"] == "auto"
    (tool,) = cfg["tools"]
    assert tool["name"] == "write_in_chat"
    assert tool["parameters"]["required"] == ["question"]


def test_instructions_hand_full_solutions_and_attachments_to_the_chat():
    text = vc.build_instructions(
        book_label="DSP",
        section_name=None,
        notes_text="",
        lesson_section=None,
        locale="en",
        attachment_note="a PDF named hw7.pdf",
    )
    assert "write_in_chat" in text
    assert "full solution" in text
    assert "a PDF named hw7.pdf" in text
    assert "cannot see" in text
