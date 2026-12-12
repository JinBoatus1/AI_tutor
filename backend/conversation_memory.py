"""Conversation memory for the tutor: the current conversation, plus searchable earlier history.

Current conversation. Walking back from the newest message, every exchange belongs to the current
conversation while the gap to the next one is at most 30 minutes (3:00, 3:20, 3:30, 3:50, 4:10 are
one conversation; a 2:00 question before them is not). Its last 5 exchanges go to the model word
for word; earlier exchanges of the same conversation go in as short dated lines.

Earlier history (signed-in students). After each reply the exchange is stored with a one-sentence
summary and an embedding (collection `chat_memory`). For a new question, the most relevant earlier
exchanges from before the current conversation are listed in the prompt, oldest first, with their
age; the model can read one in full with the `get_past_exchange` tool.

Guests have no stored history: they get the current conversation only (sent by the browser).
"""

from __future__ import annotations

import math
import os
import re
import threading
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple

CHAIN_GAP = timedelta(minutes=30)
VERBATIM_EXCHANGES = 5
RETRIEVE_K = 5
RETRIEVE_MIN_SCORE = 0.25
RETRIEVE_SCAN_LIMIT = 500
STORED_ANSWER_CHARS = 6000
TOOL_ANSWER_CHARS = 6000

SUMMARY_MODEL = os.getenv("MEMORY_SUMMARY_MODEL", "gpt-4o-mini")
EMBED_MODEL = os.getenv("MEMORY_EMBED_MODEL", "text-embedding-3-small")


# ---------------------------------------------------------------------------
# Exchanges and the current conversation
# ---------------------------------------------------------------------------


@dataclass
class Exchange:
    question: str = ""
    answers: List[str] = field(default_factory=list)
    ts: Optional[datetime] = None

    @property
    def answer(self) -> str:
        return "\n\n".join(a for a in self.answers if a)


def parse_ts(value: Any) -> Optional[datetime]:
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        dt = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def group_exchanges(history: Iterable[dict]) -> List[Exchange]:
    """Pair each student message with the tutor replies that follow it (a voice greeting may come first)."""
    out: List[Exchange] = []
    for msg in history:
        text = str(msg.get("text") or "").strip()
        if not text:
            continue
        ts = parse_ts(msg.get("ts"))
        if msg.get("sender") == "user":
            out.append(Exchange(question=text, ts=ts))
        else:
            if not out:
                out.append(Exchange(ts=ts))
            out[-1].answers.append(text)
            if out[-1].ts is None:
                out[-1].ts = ts
    return out


def split_current_conversation(
    exchanges: Sequence[Exchange], now: datetime, gap: timedelta = CHAIN_GAP
) -> Tuple[List[Exchange], List[Exchange]]:
    """(earlier, current): `current` is the newest run of exchanges with no gap over `gap`, ending now.

    An exchange without a time (older clients) is taken to be continuous with its neighbour.
    """
    later = now
    start = len(exchanges)
    for i in range(len(exchanges) - 1, -1, -1):
        t = exchanges[i].ts or later
        if later - t > gap:
            break
        later = t
        start = i
    return list(exchanges[:start]), list(exchanges[start:])


def describe_age(ts: Optional[datetime], now: datetime) -> str:
    if ts is None:
        return "earlier"
    s = max(0, int((now - ts).total_seconds()))
    if s < 90:
        return "just now"
    if s < 3600:
        return f"{s // 60} min ago"
    if s < 2 * 86400:
        h = s // 3600
        return f"{h} hour{'s' if h != 1 else ''} ago"
    d = s // 86400
    if d < 60:
        return f"{d} days ago"
    return ts.strftime("%Y-%m-%d")


def _clip(text: str, n: int) -> str:
    t = re.sub(r"\s+", " ", text or "").strip()
    return t if len(t) <= n else t[: n - 1].rstrip() + "…"


def abridge(ex: Exchange) -> str:
    """A short line for an exchange that has no stored summary."""
    q = _clip(ex.question, 200) or "(no question)"
    a = _clip(ex.answer, 240)
    return f"Student: {q}" + (f" — Tutor: {a}" if a else "")


def current_conversation_messages(
    current: Sequence[Exchange],
    now: datetime,
    summary_for: Callable[[Exchange], Optional[str]] = lambda ex: None,
) -> Tuple[str, List[Dict[str, str]]]:
    """(system note, chat messages) for the current conversation.

    The note explains what the messages are and lists, oldest first, the exchanges of this
    conversation that are too old to quote in full.
    """
    if not current:
        return "", []
    recent = current[-VERBATIM_EXCHANGES:]
    earlier = current[: -VERBATIM_EXCHANGES] if len(current) > VERBATIM_EXCHANGES else []
    started = describe_age(current[0].ts, now)
    lines = [
        "Current conversation: the student has been talking with you without a break of more than 30 "
        f"minutes (it started {started}). The messages before the new question are its latest exchanges, "
        "word for word. Treat them as the context of the new question: it may refer back to them "
        "('that problem', 'the second part', 'explain again')."
    ]
    if earlier:
        lines.append("Earlier in this same conversation (summarized, oldest first):")
        for ex in earlier:
            lines.append(f"- [{describe_age(ex.ts, now)}] {summary_for(ex) or abridge(ex)}")
    msgs: List[Dict[str, str]] = []
    for ex in recent:
        if ex.question:
            msgs.append({"role": "user", "content": ex.question})
        if ex.answer:
            msgs.append({"role": "assistant", "content": ex.answer})
    return "\n".join(lines), msgs


# ---------------------------------------------------------------------------
# Earlier history: storage and retrieval (signed-in students)
# ---------------------------------------------------------------------------


def cosine(a: Sequence[float], b: Sequence[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


_WORD = re.compile(r"[a-z0-9]+|[一-鿿]", re.I)


def keyword_score(query: str, text: str) -> float:
    q = {w.lower() for w in _WORD.findall(query) if len(w) > 2 or "一" <= w <= "鿿"}
    if not q:
        return 0.0
    t = {w.lower() for w in _WORD.findall(text)}
    return len(q & t) / len(q)


def rank_records(
    records: Sequence[dict],
    query: str,
    query_embedding: Optional[Sequence[float]],
    k: int = RETRIEVE_K,
    min_score: float = RETRIEVE_MIN_SCORE,
) -> List[dict]:
    """The k most relevant records (by embedding, else by shared words), returned oldest first."""
    scored: List[Tuple[float, dict]] = []
    for r in records:
        emb = r.get("embedding")
        if query_embedding and emb:
            s = cosine(query_embedding, emb)
        else:
            s = keyword_score(query, f"{r.get('summary', '')} {r.get('question', '')}")
        if s >= min_score:
            scored.append((s, r))
    scored.sort(key=lambda p: p[0], reverse=True)
    top = [r for _, r in scored[:k]]
    top.sort(key=lambda r: parse_ts(r.get("ts")) or datetime.min.replace(tzinfo=timezone.utc))
    return top


def history_note(records: Sequence[dict], now: datetime) -> str:
    if not records:
        return ""
    lines = [
        "Earlier history: exchanges from the student's past conversations, before the current one "
        "(oldest first, with how long ago). They are background only: use one if the new question "
        "builds on it, and say so ('last time we looked at ...'). Call get_past_exchange with an id "
        "to read that exchange in full."
    ]
    for r in records:
        where = " · ".join(x for x in (r.get("book_label"), r.get("section")) if x)
        lines.append(
            f"- [id {r['id']}, {describe_age(parse_ts(r.get('ts')), now)}{', ' + where if where else ''}] "
            f"{r.get('summary') or _clip(r.get('question', ''), 200)}"
        )
    return "\n".join(lines)


GET_PAST_EXCHANGE_TOOL = {
    "type": "function",
    "function": {
        "name": "get_past_exchange",
        "description": "Read one exchange from the student's earlier history in full (question and your answer).",
        "parameters": {
            "type": "object",
            "properties": {"id": {"type": "string", "description": "The id shown in the Earlier history list."}},
            "required": ["id"],
        },
    },
}


class HistoryStore:
    """Earlier-history records in MongoDB (collection `chat_memory`), one per exchange."""

    def __init__(self, collection: Any, openai_client: Any):
        self.col = collection
        self.client = openai_client

    def embed(self, text: str) -> Optional[List[float]]:
        if self.client is None or not text.strip():
            return None
        try:
            resp = self.client.embeddings.create(model=EMBED_MODEL, input=text[:8000], timeout=15.0)
            return list(resp.data[0].embedding)
        except Exception as e:  # retrieval falls back to keywords
            print(f"[Memory] embedding failed: {e}", flush=True)
            return None

    def summarize(self, question: str, answer: str) -> str:
        fallback = _clip(question, 200)
        if self.client is None:
            return fallback
        try:
            resp = self.client.chat.completions.create(
                model=SUMMARY_MODEL,
                messages=[
                    {
                        "role": "system",
                        "content": "Summarize this tutoring exchange in one sentence of at most 35 words: the "
                        "topic, what the student asked, and the key result or conclusion. Plain text, no LaTeX.",
                    },
                    {"role": "user", "content": f"Student: {question[:3000]}\n\nTutor: {answer[:4000]}"},
                ],
                timeout=30.0,
            )
            return _clip(resp.choices[0].message.content or "", 400) or fallback
        except Exception as e:
            print(f"[Memory] summary failed: {e}", flush=True)
            return fallback

    def add(self, *, user_email: str, question: str, answer: str, book_label: str, section: Optional[str]) -> None:
        summary = self.summarize(question, answer)
        doc = {
            "user_email": user_email,
            "ts": datetime.now(timezone.utc),
            "question": question[:4000],
            "answer": answer[:STORED_ANSWER_CHARS],
            "summary": summary,
            "embedding": self.embed(f"{summary}\n{question[:1500]}"),
            "book_label": book_label,
            "section": section,
        }
        self.col.insert_one(doc)

    def add_in_background(self, **kwargs: Any) -> None:
        def run() -> None:
            try:
                self.add(**kwargs)
            except Exception as e:
                print(f"[Memory] store failed: {e}", flush=True)

        threading.Thread(target=run, daemon=True).start()

    def recent_records(self, user_email: str, before: datetime) -> List[dict]:
        cur = (
            self.col.find(
                {"user_email": user_email, "ts": {"$lt": before}},
                {"answer": 0},
            )
            .sort("ts", -1)
            .limit(RETRIEVE_SCAN_LIMIT)
        )
        out = []
        for d in cur:
            d["id"] = str(d.pop("_id"))[-8:]
            out.append(d)
        return out

    def summary_by_question(self, user_email: str, questions: Sequence[str]) -> Dict[str, str]:
        if not questions:
            return {}
        cur = self.col.find(
            {"user_email": user_email, "question": {"$in": [q[:4000] for q in questions]}},
            {"question": 1, "summary": 1},
        )
        return {d["question"]: d.get("summary", "") for d in cur}

    def full_exchange(self, user_email: str, short_id: str) -> str:
        short_id = (short_id or "").strip().lower()
        if not re.fullmatch(r"[0-9a-f]{4,24}", short_id):
            return "No such exchange."
        for d in self.col.find({"user_email": user_email}, {"question": 1, "answer": 1, "ts": 1}).sort("ts", -1).limit(
            RETRIEVE_SCAN_LIMIT
        ):
            if str(d["_id"]).endswith(short_id):
                ts = parse_ts(d.get("ts"))
                when = ts.strftime("%Y-%m-%d %H:%M UTC") if ts else "unknown time"
                return f"[{when}]\nStudent: {d.get('question', '')}\n\nTutor: {_clip_keep_lines(d.get('answer', ''), TOOL_ANSWER_CHARS)}"
        return "No such exchange."


def _clip_keep_lines(text: str, n: int) -> str:
    return text if len(text) <= n else text[:n] + "\n…[truncated]"


# ---------------------------------------------------------------------------
# Putting it together for one request
# ---------------------------------------------------------------------------


@dataclass
class MemoryContext:
    system_note: str = ""
    messages: List[Dict[str, str]] = field(default_factory=list)
    tools: List[dict] = field(default_factory=list)
    handlers: Dict[str, Callable[[dict], str]] = field(default_factory=dict)


def build_memory_context(
    history: Sequence[dict],
    question: str,
    *,
    user_email: Optional[str],
    store: Optional[HistoryStore],
    now: Optional[datetime] = None,
) -> MemoryContext:
    now = now or datetime.now(timezone.utc)
    exchanges = group_exchanges(history)
    _, current = split_current_conversation(exchanges, now)

    summaries: Dict[str, str] = {}
    if store is not None and user_email and len(current) > VERBATIM_EXCHANGES:
        try:
            summaries = store.summary_by_question(user_email, [ex.question for ex in current[:-VERBATIM_EXCHANGES]])
        except Exception as e:
            print(f"[Memory] summary lookup failed: {e}", flush=True)
    note, msgs = current_conversation_messages(current, now, lambda ex: summaries.get(ex.question[:4000]))
    ctx = MemoryContext(system_note=note, messages=msgs)

    if store is not None and user_email:
        chain_start = current[0].ts if current and current[0].ts else now
        try:
            records = store.recent_records(user_email, before=chain_start)
            if records:
                top = rank_records(records, question, store.embed(question) if records else None)
                hist = history_note(top, now)
                if hist:
                    ctx.system_note = (ctx.system_note + "\n\n" + hist).strip()
                    ctx.tools.append(GET_PAST_EXCHANGE_TOOL)
                    ctx.handlers["get_past_exchange"] = lambda args: store.full_exchange(
                        user_email, str(args.get("id", ""))
                    )
        except Exception as e:
            print(f"[Memory] history retrieval failed: {e}", flush=True)
    return ctx
