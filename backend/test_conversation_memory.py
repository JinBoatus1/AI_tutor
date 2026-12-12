"""Conversation memory: the 30-minute current conversation, 5 verbatim exchanges, earlier-history retrieval."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from bson import ObjectId
from fastapi import FastAPI
from fastapi.testclient import TestClient

import api_routes
import conversation_memory as cm
import learning_resources as lr
import student_bar_store as sbs

NOW = datetime(2026, 12, 11, 16, 15, tzinfo=timezone.utc)


def at(h: int, m: int, day: int = 11) -> str:
    return datetime(2026, 12, day, h, m, tzinfo=timezone.utc).isoformat()


def exchange(q: str, a: str, ts: str) -> list[dict]:
    return [{"sender": "user", "text": q, "ts": ts}, {"sender": "ai", "text": a, "ts": ts}]


# --- the current conversation ---------------------------------------------------


def test_the_current_conversation_is_the_run_without_a_30_minute_gap():
    # The example from the design: 2:00 stands alone; 3:00 … 4:10 is one conversation.
    hist = []
    for h, m in [(14, 0), (15, 0), (15, 20), (15, 30), (15, 50), (16, 10)]:
        hist += exchange(f"q{h}:{m:02d}", f"a{h}:{m:02d}", at(h, m))
    earlier, current = cm.split_current_conversation(cm.group_exchanges(hist), NOW)
    assert [e.question for e in earlier] == ["q14:00"]
    assert [e.question for e in current] == ["q15:00", "q15:20", "q15:30", "q15:50", "q16:10"]


def test_a_long_silence_before_the_new_question_starts_a_new_conversation():
    hist = exchange("old", "ans", at(15, 0))
    earlier, current = cm.split_current_conversation(cm.group_exchanges(hist), NOW)
    assert current == [] and len(earlier) == 1


def test_messages_without_times_count_as_continuous():
    hist = [{"sender": "user", "text": "a"}, {"sender": "ai", "text": "b"}]
    _, current = cm.split_current_conversation(cm.group_exchanges(hist), NOW)
    assert len(current) == 1


def test_a_tutor_greeting_before_any_question_is_kept():
    hist = [{"sender": "ai", "text": "Hi! What shall we work on?", "ts": at(16, 0)}] + exchange("Sampling?", "…", at(16, 1))
    ex = cm.group_exchanges(hist)
    assert ex[0].question == "" and ex[0].answer.startswith("Hi!")
    assert ex[1].question == "Sampling?"


def test_only_the_last_five_exchanges_are_word_for_word():
    hist = []
    for i in range(8):
        hist += exchange(f"question {i}", f"answer {i}", at(15, 5 * i))
    note, msgs = cm.current_conversation_messages(cm.group_exchanges(hist), NOW)
    assert [m["content"] for m in msgs if m["role"] == "user"] == [f"question {i}" for i in range(3, 8)]
    assert "Earlier in this same conversation" in note
    assert "question 0" in note and "question 2" in note
    assert "question 3" not in note


def test_the_note_says_the_messages_are_context():
    note, msgs = cm.current_conversation_messages(cm.group_exchanges(exchange("q", "a", at(16, 0))), NOW)
    assert note.startswith("Current conversation:")
    assert "context of the new question" in note
    assert msgs == [{"role": "user", "content": "q"}, {"role": "assistant", "content": "a"}]


def test_ages_are_described_relative_to_now():
    assert cm.describe_age(NOW - timedelta(minutes=25), NOW) == "25 min ago"
    assert cm.describe_age(NOW - timedelta(hours=3), NOW) == "3 hours ago"
    assert cm.describe_age(NOW - timedelta(days=4), NOW) == "4 days ago"


# --- earlier history --------------------------------------------------------------


def test_retrieval_picks_the_most_relevant_and_lists_them_oldest_first():
    recs = [
        {"id": "a1", "ts": NOW - timedelta(days=3), "summary": "Nyquist sampling theorem and aliasing", "embedding": [1, 0, 0]},
        {"id": "b2", "ts": NOW - timedelta(days=1), "summary": "Grades and the final exam", "embedding": [0, 1, 0]},
        {"id": "c3", "ts": NOW - timedelta(days=5), "summary": "Aliasing when sampling too slowly", "embedding": [0.9, 0.1, 0]},
    ]
    top = cm.rank_records(recs, "aliasing", [1, 0, 0], k=2)
    assert [r["id"] for r in top] == ["c3", "a1"]


def test_retrieval_falls_back_to_shared_words_without_embeddings():
    recs = [
        {"id": "a1", "ts": NOW, "summary": "z-transform region of convergence"},
        {"id": "b2", "ts": NOW, "summary": "likelihood ratio test"},
    ]
    assert [r["id"] for r in cm.rank_records(recs, "What is the region of convergence?", None)] == ["a1"]


def test_the_history_note_marks_entries_as_background_with_ids_and_ages():
    note = cm.history_note(
        [{"id": "a1b2c3d4", "ts": NOW - timedelta(days=2), "summary": "ROC of a two-sided sequence", "book_label": "DSP", "section": "Lecture 10"}],
        NOW,
    )
    assert "before the current one" in note and "background only" in note
    assert "[id a1b2c3d4, 2 days ago, DSP · Lecture 10] ROC of a two-sided sequence" in note


# --- a fake database and model for the store ----------------------------------------


class FakeCursor(list):
    def sort(self, key, direction):
        return FakeCursor(sorted(self, key=lambda d: d[key], reverse=direction < 0))

    def limit(self, n):
        return FakeCursor(self[:n])


class FakeCollection:
    def __init__(self):
        self.docs: list[dict] = []

    def insert_one(self, doc):
        self.docs.append({"_id": ObjectId(), **doc})

    def find(self, flt, projection=None):
        def ok(d):
            for k, v in flt.items():
                if isinstance(v, dict) and "$lt" in v:
                    if not d[k] < v["$lt"]:
                        return False
                elif isinstance(v, dict) and "$in" in v:
                    if d.get(k) not in v["$in"]:
                        return False
                elif d.get(k) != v:
                    return False
            return True

        out = []
        for d in self.docs:
            if ok(d):
                row = dict(d)
                if projection and 0 in projection.values():
                    for k, v in projection.items():
                        if v == 0:
                            row.pop(k, None)
                out.append(row)
        return FakeCursor(out)


class FakeOpenAI:
    """Embeds by keyword buckets; summarizes as 'S: <question>'."""

    BUCKETS = ["sampl", "alias", "grade", "convergence"]

    def __init__(self):
        self.embeddings = SimpleNamespace(create=self._embed)
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._summary))

    def _embed(self, model, input, timeout=None):
        vec = [1.0 if b in input.lower() else 0.0 for b in self.BUCKETS] + [0.01]
        return SimpleNamespace(data=[SimpleNamespace(embedding=vec)])

    def _summary(self, model, messages, timeout=None):
        q = messages[1]["content"].split("\n\n")[0].removeprefix("Student: ")
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=f"S: {q}"))])


def test_the_store_saves_a_summary_and_reads_an_exchange_back_in_full():
    col = FakeCollection()
    store = cm.HistoryStore(col, FakeOpenAI())
    store.add(user_email="s@x.edu", question="Why does sampling cause aliasing?", answer="Because …" * 10, book_label="DSP", section="Lecture 6")
    doc = col.docs[0]
    assert doc["summary"] == "S: Why does sampling cause aliasing?"
    assert doc["embedding"][:2] == [1.0, 1.0]
    full = store.full_exchange("s@x.edu", str(doc["_id"])[-8:])
    assert "Why does sampling cause aliasing?" in full and "Because" in full
    assert store.full_exchange("other@x.edu", str(doc["_id"])[-8:]) == "No such exchange."


def test_build_context_retrieves_only_history_from_before_the_current_conversation():
    col = FakeCollection()
    store = cm.HistoryStore(col, FakeOpenAI())
    col.docs += [
        {"_id": ObjectId(), "user_email": "s@x.edu", "ts": NOW - timedelta(days=2), "question": "Explain aliasing", "summary": "Aliasing from undersampling", "embedding": [0, 1, 0, 0, 0.01]},
        {"_id": ObjectId(), "user_email": "s@x.edu", "ts": NOW - timedelta(minutes=10), "question": "Sampling now", "summary": "Part of today's chat", "embedding": [1, 1, 0, 0, 0.01]},
        {"_id": ObjectId(), "user_email": "other@x.edu", "ts": NOW - timedelta(days=1), "question": "aliasing?", "summary": "Someone else's aliasing", "embedding": [0, 1, 0, 0, 0.01]},
    ]
    hist = exchange("Sampling now", "…", (NOW - timedelta(minutes=10)).isoformat())
    ctx = cm.build_memory_context(hist, "Remind me about aliasing", user_email="s@x.edu", store=store, now=NOW)
    assert "Aliasing from undersampling" in ctx.system_note
    assert "Part of today's chat" not in ctx.system_note  # already in the current conversation
    assert "Someone else's" not in ctx.system_note
    assert ctx.tools and ctx.tools[0]["function"]["name"] == "get_past_exchange"
    assert ctx.messages[0] == {"role": "user", "content": "Sampling now"}


def test_guests_get_no_history_lookup():
    ctx = cm.build_memory_context(exchange("q", "a", NOW.isoformat()), "next", user_email=None, store=None, now=NOW)
    assert ctx.tools == [] and "Earlier history" not in ctx.system_note
    assert ctx.messages[0]["content"] == "q"


# --- through /api/chat ----------------------------------------------------------------


@pytest.fixture
def model(monkeypatch, tmp_path):
    calls = []

    def fake(**kwargs):
        calls.append(kwargs)
        first = kwargs["messages"][0]["content"]
        content = "5.1 Ordinary Induction" if first.startswith("You are matching a student question") else "OK."
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content, tool_calls=None))])

    monkeypatch.setattr(api_routes, "create_chat_completion", fake)
    monkeypatch.setattr(lr, "create_chat_completion", fake)
    monkeypatch.setattr(sbs, "STUDENT_BAR_DIR", str(tmp_path / "student_bars"))
    monkeypatch.setattr(api_routes, "MEMORY_ROOT", str(tmp_path / "memory"))
    monkeypatch.setattr(api_routes, "_persist_chat_messages", lambda *a, **k: None)
    return calls


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(api_routes.router)
    return TestClient(app)


def _tutor_call(calls):
    return next(c for c in calls if c["messages"][0]["content"].startswith("You are an AI math tutor"))


def test_a_question_with_a_section_open_now_sees_the_conversation(client, model):
    recent = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    hist = exchange("What is strong induction?", "It assumes all smaller cases.", recent)
    client.post(
        "/api/chat",
        json={"message": "Can you give an example of that?", "textbook_id": "focs", "section_hint": "5.2", "history": hist},
    )
    call = _tutor_call(model)
    msgs = call["messages"]
    assert "Current conversation:" in msgs[0]["content"]
    assert msgs[1] == {"role": "user", "content": "What is strong induction?"}
    assert msgs[2] == {"role": "assistant", "content": "It assumes all smaller cases."}
    assert msgs[-1] == {"role": "user", "content": "Can you give an example of that?"}


def test_an_old_exchange_is_left_out_of_the_conversation(client, model):
    old = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    hist = exchange("An old question", "An old answer", old)
    client.post("/api/chat", json={"message": "New topic please", "textbook_id": "focs", "section_hint": "5.2", "history": hist})
    msgs = _tutor_call(model)["messages"]
    assert all(m["content"] != "An old question" for m in msgs)
    assert "Current conversation:" not in msgs[0]["content"]
