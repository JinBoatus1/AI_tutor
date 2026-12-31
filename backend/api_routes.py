"""FastAPI routes split out from main.py to keep main minimal."""

import base64
import json
import os
import re
import shutil
import tempfile
import time
from typing import Any, Dict, List, Optional

import fitz  # PyMuPDF
from fastapi import APIRouter, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from deps import clamp_int_0_100, create_chat_completion
import deps
import conversation_memory as cm
import builtin_books as bb
import course_release as cr
import learning_resources as lr
import student_bar_store as sbs
import user_textbook_store as uts
from bson import ObjectId
from datetime import datetime, timezone
from AutoGrader.public_api import (
    AutoGraderBatchGradeRequest,
    AutoGraderBatchPaperRequest,
    AutoGraderGradeRequest,
    grade_paper_once,
    grade_papers_once,
)

from auth import verify_token
import database
import feedback as fb
import grade_store
import grades_serde as g_serde
import grades_math as g_math
import grades_report as g_report
import grades_syllabus as g_syllabus

try:
    from memory import open_memory, Status
    _MEMORY_AVAILABLE = True
except ImportError:
    _MEMORY_AVAILABLE = False

MEMORY_ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "memory")


router = APIRouter()

# 与本 subtopic 相关的 memory：summary 进 prompt；完整 events 通过 tool 按需拉取
MAX_SUMMARY_IN_PROMPT_CHARS = 12000
MAX_EVENTS_TOOL_CHARS = 120000
TUTOR_TOOL_ROUNDS_MAX = 8

MEMORY_TOOL_DEFS: List[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "get_subtopic_memory_full",
            "description": (
                "Load the complete past Q&A transcript (full event log) for the current textbook subtopic. "
                "Call this when the summary lines in the system prompt are not enough, or when the student "
                "refers to something from a previous session and you need exact prior wording."
            ),
            "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
        },
    }
]


def _format_summary_records_for_prompt(records: List[dict[str, Any]]) -> str:
    if not records:
        return ""
    lines: List[str] = []
    for i, rec in enumerate(records, start=1):
        c = (rec.get("content") or "").strip()
        if not c:
            continue
        ts = rec.get("ts") or ""
        lines.append(f"[{i}] ({ts}) {c}")
    text = "\n".join(lines)
    if len(text) > MAX_SUMMARY_IN_PROMPT_CHARS:
        text = text[: MAX_SUMMARY_IN_PROMPT_CHARS] + "\n...[truncated]"
    return text


def _format_events_for_tool(events: List[dict[str, Any]]) -> str:
    if not events:
        return "（暂无完整问答记录）"
    parts: List[str] = []
    for i, ev in enumerate(events, start=1):
        c = (ev.get("content") or "").strip()
        if not c:
            continue
        parts.append(f"--- 第 {i} 轮 ({ev.get('ts', '')}) ---\n{c}")
    return "\n\n".join(parts)


def run_tutor_with_optional_memory_tool(
    messages: List[dict[str, Any]],
    *,
    memory_addr: Optional[str],
    mem: Any,
    enable_memory_tool: bool,
    extra_tools: Optional[List[dict]] = None,
    tool_handlers: Optional[dict] = None,
    temperature: Optional[float] = None,
) -> str:
    """
    若 enable_memory_tool 且 mem/addr 有效，则注册 get_subtopic_memory_full，
    模型可多次调用以读取该 subtopic 下 events.jsonl 的完整历史（有长度上限）。
    """
    for _ in range(TUTOR_TOOL_ROUNDS_MAX):
        kwargs: dict[str, Any] = {
            "model": "gpt-5.2",
            "messages": messages,
        }
        if temperature is not None:
            kwargs["temperature"] = temperature
        tools = list(MEMORY_TOOL_DEFS) if (enable_memory_tool and mem is not None and memory_addr) else []
        tools += list(extra_tools or [])
        if tools:
            kwargs["tools"] = tools
            kwargs["tool_choice"] = "auto"
            kwargs["parallel_tool_calls"] = False
        resp = create_chat_completion(**kwargs)
        msg = resp.choices[0].message
        tool_calls = getattr(msg, "tool_calls", None)
        if tool_calls:
            messages.append(
                {
                    "role": "assistant",
                    "content": msg.content or None,
                    "tool_calls": [
                        {
                            "id": tc.id,
                            "type": "function",
                            "function": {
                                "name": tc.function.name,
                                "arguments": tc.function.arguments or "{}",
                            },
                        }
                        for tc in tool_calls
                    ],
                }
            )
            for tc in tool_calls:
                fn = tc.function.name
                tid = tc.id
                if tool_handlers and fn in tool_handlers:
                    try:
                        args = json.loads(tc.function.arguments or "{}")
                    except Exception:
                        args = {}
                    try:
                        full_text = str(tool_handlers[fn](args))
                    except Exception as e:
                        print(f"[Chat] tool {fn} failed: {e}", flush=True)
                        full_text = "(tool failed)"
                elif fn == "get_subtopic_memory_full" and mem is not None and memory_addr:
                    st_ev, ev_recs = mem.read(memory_addr)
                    # Status.OK == 1（避免 memory 未安装时 NameError）
                    full_text = _format_events_for_tool(ev_recs if st_ev == 1 else [])
                    if len(full_text) > MAX_EVENTS_TOOL_CHARS:
                        full_text = full_text[:MAX_EVENTS_TOOL_CHARS] + "\n\n...[truncated]"
                else:
                    full_text = "（工具不可用）"
                messages.append({"role": "tool", "tool_call_id": tid, "content": full_text})
            continue
        return msg.content or ""
    return ""


class ChatMessage(BaseModel):
    message: str
    history: List[dict] = []  # [{sender:"user"/"ai", text:"..."}]
    images_b64: Optional[List[str]] = None  # 当前轮用户附带的图片（base64，无 data URL 前缀）
    pdf_b64: Optional[str] = None  # 单份 PDF（可带 data:application/pdf;base64, 前缀）；服务端渲染前若干页为图
    student_id: Optional[str] = None
    session_id: Optional[str] = None
    textbook_id: Optional[str] = None  # "focs" 或 "user_<id>"（后者需登录且为本人教材）
    section_hint: Optional[str] = None  # 前端当前打开的小节（如 9.1）；有则直接答疑，不再列可选小节
    viewing_page: Optional[int] = None  # 学生在打开的小节里正在看的书页（印刷页码）；长小节按这一页节选原文
    silent: bool = False  # 不写会话/Memory/进度条；用于仅拉书页的降级请求


# 教材整本 PDF 上限（聊天附件与 /api/user_textbooks/from_pdf 共用）；可用环境变量 MAX_USER_PDF_MB（1–512，默认 100）
def _max_user_pdf_mb() -> int:
    raw = os.getenv("MAX_USER_PDF_MB", "100").strip()
    try:
        v = int(raw)
    except ValueError:
        return 100
    v = max(1, min(v, 512))
    # 忽略误配的旧上限（如 14）；低于 25 一律按默认 100MB，避免线上仍显示「max 14 MB」
    if v < 25:
        return 100
    return v


MAX_USER_PDF_MB = _max_user_pdf_mb()
MAX_USER_PDF_BYTES = MAX_USER_PDF_MB * 1024 * 1024
MAX_USER_PDF_PAGES_RENDER = 8
# Learning Mode: sidebar outline → PDF preview (max pages per request)
MAX_TEXTBOOK_PREVIEW_PAGES = 72


def _strip_base64_payload(s: str) -> str:
    t = (s or "").strip()
    if "base64," in t:
        return t.split("base64,", 1)[1]
    return t


def _should_compute_confidence(
    user_message: str,
    tutor_answer: str,
    *,
    section_hint: Optional[str],
    has_prior_user_messages: bool,
) -> bool:
    """Only show confidence for concrete problem-solving Q&A."""
    if not user_message or not user_message.strip():
        return False
    if not has_prior_user_messages:
        # 首轮通常是 intake / 选章导航，不显示 confidence
        return False

    msg = user_message.strip().lower()
    ans = (tutor_answer or "").lower()

    # 纯章节/小节选择，不是解题
    if re.fullmatch(r"(?:chapter|ch\.?|section|sec\.?|topic)?\s*\d+(?:\.\d+)*", msg):
        return False

    # 计划/选题/导航型提问：不显示 confidence
    meta_keywords = [
        "topic",
        "chapter",
        "section",
        "plan",
        "roadmap",
        "curriculum",
        "review plan",
        "study plan",
        "which chapter",
        "what to learn",
        "学到",
        "章节",
        "小节",
        "计划",
        "复习",
        "新内容",
        "topic tree",
        "tree structure",
    ]
    if any(k in msg for k in meta_keywords):
        return False

    # Tutor reply is organizing tasks / navigation instead of solving
    answer_meta_signals = [
        "study plan",
        "task 1",
        "task 2",
        "pick one section",
        "quick summary of the whole topic",
        "which section",
    ]
    if any(k in ans for k in answer_meta_signals):
        return False

    # 用户明确给了 section hint 且消息很短，通常是选章节
    if section_hint and len(msg) <= 24:
        return False

    return True


# The frontend appends its reply-language line ("ask.replyLang" in frontend/src/i18n/messages.ts)
# to every message in the Chinese and Spanish UI; the student's own text is classified without it.
_REPLY_LANGUAGE_HINTS = ("请用简体中文回答。", "Responde en español.")

# Words that make a "what is ..." question something other than a request for a definition.
_NOT_A_DEFINITION_EN = re.compile(
    r"\b(?:prove|proofs?|show\s+that|derive|calculate|solve|evaluate|compute|examples?|exercise|problems?|homework"
    r"|difference|differ|compare|versus|vs|wrong|mistake|why|how|explain|intuition|idea)\b"
)
_NOT_A_DEFINITION_ZH = ("证明", "推导", "计算", "求解", "例", "习题", "题", "区别", "不同", "比较", "为什么", "怎么", "如何", "错")

# "what is X", "define X", "meaning of X", "X is what", and the Chinese forms.
_DEFINITION_PATTERNS = (
    re.compile(r"^(?:what\s+is|what's|whats|wat\s+is|define|definition\s+of|meaning\s+of):?\s+(?:an?\s+|the\s+)?(?P<term>.+?)\s*[?？]*$"),
    re.compile(r"^(?P<term>.+?)\s+is\s+what\s*[?？]*$"),
    re.compile(r"^(?:什么是|啥是)\s*(?P<term>.+?)\s*[?？]*$"),
    re.compile(r"^(?P<term>.+?)\s*(?:是什么意思|是什么|是啥|什么意思|的意思是什么|的定义是什么|的定义是|的定义|的含义是什么|的含义|指什么)\s*[?？]*$"),
    re.compile(r"^定义\s*(?P<term>.+?)\s*[?？]*$"),
    # A bare English term asked as a question: "induction?". Without the question mark a single
    # word is as likely to be "continue" or "thanks" as a term. A bare Chinese question has no
    # spaces to tell a term from a short sentence, so it gets the normal answer.
    re.compile(r"^(?P<term>[a-z][a-z\-]{1,29})\s*[?？]+$"),
)

# Whole terms that are never the thing being asked about: pronouns, pleasantries, reactions,
# and asks for an answer.
_NOT_A_TERM = {
    "it", "this", "that", "these", "those", "he", "she", "they", "up", "going on", "new", "next",
    "hi", "hello", "hey", "thanks", "thank you", "ok", "okay", "yes", "no", "help", "please",
    "what", "huh", "lol", "really", "sure", "right", "correct", "true", "false", "wait", "again", "more",
    "answer", "the answer", "result", "solution", "hint",
    "你好", "谢谢", "好的",
}

# Words that tie an English term to the conversation or the problem at hand ("what is this
# section about", "what is my grade", "what is the next step", "what is the hint").
_CONTEXT_WORDS = {
    "it", "this", "that", "these", "those", "my", "your", "our", "about", "here", "again",
    "next", "step", "steps", "answer", "solution", "result", "going", "hint", "hints",
    "question", "questions", "part", "proof",
}

# The same for a Chinese term: requests (please, in detail, explain, talk, say), question
# particles, you and I, "just now", answer, next step, this chapter or section, this / that / it,
# "chapter N", and "find" as in a homework problem.
_CONTEXT_CHARS_ZH = (
    "请", "详细", "解释", "讲", "说", "吗", "呢", "吧", "啊", "啥", "你", "我", "刚才",
    "答案", "下一步", "本章", "本节", "这", "那", "它", "第", "求",
)


def _without_reply_language_hint(message: str) -> str:
    s = message.rstrip()
    for hint in _REPLY_LANGUAGE_HINTS:
        if s.endswith(hint):
            return s[: -len(hint)].rstrip()
    return s


def _is_simple_definition_question(message: str) -> bool:
    """Whether the message only asks what a term means ("what is induction", "define
    convolution", "induction?", or the Chinese equivalents). Those get a short answer drawn
    from the textbook. Questions that only look short, such as "what is wrong with my proof",
    a comparison, a request for more detail, a greeting, or a section number, get the normal
    answer.
    """
    if not message or not isinstance(message, str):
        return False
    s = _without_reply_language_hint(message).strip()
    if not s or len(s) > 120:
        return False
    low = s.lower()
    # Placeholder text when the client sends attachments without a caption.
    if low in {"(image)", "(attachments)"} or low.startswith("(pdf:"):
        return False
    if _NOT_A_DEFINITION_EN.search(low) or any(k in low for k in _NOT_A_DEFINITION_ZH):
        return False
    for pattern in _DEFINITION_PATTERNS:
        m = pattern.match(low)
        if m:
            term = m.group("term").strip(" \"'“”‘’")
            return _is_a_term(term)
    return False


def _is_a_term(term: str) -> bool:
    if not term or len(term) > 40 or term in _NOT_A_TERM:
        return False
    words = re.findall(r"[a-z0-9]+", term)
    if len(words) > 5 or set(words) & _CONTEXT_WORDS:
        return False
    # Digits mean a computation, an exercise or a section ("x^2", "question 3", "5.1",
    # "chapter 5"), not a term; so does a lone letter ("what is a").
    if re.search(r"\d", term) or re.fullmatch(r"[a-z]", term):
        return False
    chinese = re.findall(r"[\u4e00-\u9fff]", term)
    if chinese:
        if len(chinese) > 10 or any(w in term for w in _CONTEXT_CHARS_ZH):
            return False
        # Punctuation and operators mean a problem statement, not a term.
        return not re.search(r"[，,=+*/^(){}\[\]<>；;：:]", term)
    return bool(words)


_INTAKE_REPLY_MARKERS = (
    "intake (",
    "intake:",
    "please answer all 3",
    "pick one section",
    "new topic or review",
    "study plan (",
    "study plan:",
    "closest match:",
    "other nearby options",
    "which chapter(s)/section(s)",
    "study intake",
    "可选小节",
    "学习前小测",
    "学习前确认",
    "before we begin, three quick things",
)


def _sanitize_chat_history(history: Optional[List[dict]]) -> List[dict]:
    """Drop welcome placeholders and old intake/section-menu assistant replies."""
    out: List[dict] = []
    for msg in history or []:
        text = str(msg.get("text") or "").strip()
        if not text or text == "__welcome__":
            continue
        if msg.get("sender") == "ai":
            low = text.lower()
            if any(m in low for m in _INTAKE_REPLY_MARKERS):
                continue
        out.append(msg)
    return out


def _history_store() -> Optional[cm.HistoryStore]:
    """Earlier-history store for signed-in students, or None when the database is off."""
    col = database.chat_memory()
    return cm.HistoryStore(col, deps.client) if col is not None else None


def _memory_context(chat_message: "ChatMessage", user_email: Optional[str]) -> cm.MemoryContext:
    """Current conversation (from the browser) plus, for signed-in students, retrieved earlier history."""
    try:
        return cm.build_memory_context(
            _sanitize_chat_history(chat_message.history),
            chat_message.message,
            user_email=user_email,
            store=_history_store() if user_email else None,
        )
    except Exception as e:
        print(f"[Memory] context failed: {e}", flush=True)
        return cm.MemoryContext()


def _remember_exchange(chat_message: "ChatMessage", user_email: Optional[str], answer: str, result: dict) -> None:
    """Store the exchange for later retrieval (signed-in students only; summary + embedding in the background)."""
    if not user_email or chat_message.silent or not answer.strip():
        return
    store = _history_store()
    if store is None:
        return
    section = ((result.get("matched_topic") or {}).get("name")) if isinstance(result, dict) else None
    store.add_in_background(
        user_email=user_email,
        question=chat_message.message,
        answer=answer,
        book_label=lr.active_display_name(),
        section=section,
    )


def _persist_chat_messages(
    chat_message: ChatMessage,
    user_email: Optional[str],
    answer: str,
    result: dict[str, Any],
) -> None:
    if not user_email or chat_message.silent:
        return
    _remember_exchange(chat_message, user_email, answer, result)
    col = database.chat_sessions()
    if col is None:
        return
    now = datetime.now(timezone.utc).isoformat()
    new_msg_pair = [
        {"sender": "user", "text": chat_message.message, "ts": now},
        {"sender": "ai", "text": answer, "ts": now},
    ]
    if chat_message.session_id:
        try:
            col.update_one(
                {"_id": ObjectId(chat_message.session_id), "user_email": user_email},
                {
                    "$push": {"messages": {"$each": new_msg_pair}},
                    "$set": {"updated_at": now},
                },
            )
        except Exception as e:
            print(f"[DB] session update failed: {e}", flush=True)
    else:
        try:
            title = chat_message.message[:80]
            doc = col.insert_one(
                {
                    "user_email": user_email,
                    "title": title,
                    "created_at": now,
                    "updated_at": now,
                    "messages": new_msg_pair,
                }
            )
            result["session_id"] = str(doc.inserted_id)
        except Exception as e:
            print(f"[DB] session create failed: {e}", flush=True)


def _chat_direct_in_section(
    chat_message: ChatMessage,
    user_email: Optional[str],
    section_hint: str,
    textbook_id: str,
) -> dict[str, Any]:
    """Answer in the context of the section the student has open — no history, memory, bar, or intake."""
    _book_label = lr.active_display_name()
    system_content = (
        f"You are an AI math tutor for {_book_label}. "
        "The student is viewing a specific textbook section (reference below). "
        "Answer their question directly with a clear explanation and a short example when helpful. "
        "When the reference below covers the question, base your answer on it and say where it comes from "
        "(for example the lemma, example or equation), so the student can find it in their material. "
        "Never ask intake questions, never list optional sections, never say 'closest match', "
        "and never ask them to pick a chapter or section."
    )
    section_info = lr.get_section_start_end_name(section_hint)
    if section_info:
        start_book, end_book, section_name = section_info
        start_pdf = start_book + lr.effective_pdf_page_offset()
        end_pdf = end_book + lr.effective_pdf_page_offset()
        system_content += f"\n\nOpen section: {section_name}."
        _pdf = lr.get_effective_pdf_bytes()
        if _pdf:
            ctx = lr.select_section_text(
                _pdf,
                start_book,
                end_book,
                offset=lr.effective_pdf_page_offset(),
                question=chat_message.message,
                focus_book=chat_message.viewing_page,
            )
            if ctx:
                system_content += (
                    f"\n\n--- Textbook reference ({section_name}, PDF pp. {start_pdf}-{end_pdf}) ---\n"
                    f"{ctx}\n--- End ---"
                )

    try:
        matched_topic = lr.match_topic_with_llm(chat_message.message)
    except Exception:
        matched_topic = None
    if matched_topic and section_info and (matched_topic.get("name") or "") != section_info[2]:
        s = matched_topic["start"] + lr.effective_pdf_page_offset()
        e = matched_topic["end"] + lr.effective_pdf_page_offset()
        _pdf = lr.get_effective_pdf_bytes()
        if _pdf:
            mt_ctx = lr.select_section_text(
                _pdf,
                matched_topic["start"],
                matched_topic["end"],
                offset=lr.effective_pdf_page_offset(),
                question=chat_message.message,
                budget=8000,
            )
            if mt_ctx:
                system_content += (
                    f"\n\n--- Also relevant ({matched_topic['name']}, PDF pp. {s}-{e}) ---\n"
                    f"{mt_ctx}\n--- End ---"
                )

    memory = _memory_context(chat_message, user_email)
    if memory.system_note:
        system_content += "\n\n" + memory.system_note
    answer = run_tutor_with_optional_memory_tool(
        [{"role": "system", "content": system_content}, *memory.messages, {"role": "user", "content": chat_message.message}],
        memory_addr=None,
        mem=None,
        enable_memory_tool=False,
        extra_tools=memory.tools,
        tool_handlers=memory.handlers,
        temperature=0.3,
    ).strip()
    result: dict[str, Any] = {"reply": answer}

    if section_info:
        start_book, end_book, name = section_info
        start_pdf = start_book + lr.effective_pdf_page_offset()
        end_pdf = end_book + lr.effective_pdf_page_offset()
        result["matched_topic"] = {
            "name": name,
            "start_book": start_book,
            "end_book": end_book,
            "start_pdf": start_pdf,
            "end_pdf": end_pdf,
            "start": start_pdf,
            "end": end_pdf,
        }
        _pdf = lr.get_effective_pdf_bytes()
        if _pdf:
            pages_b64 = lr.render_pdf_page_range_to_base64(_pdf, start_pdf, end_pdf)
            if pages_b64:
                result["reference_section_pages_b64"] = pages_b64

    _persist_chat_messages(chat_message, user_email, answer, result)
    print("[Chat] direct section response sent", flush=True)
    return result


@router.get("/api/version")
async def api_version():
    """
    Deploy probe for Render (or any host): returns build identifiers if available.
    - Render sets RENDER_GIT_COMMIT for the deployed revision.
    """
    return {
        "render_git_commit": (os.getenv("RENDER_GIT_COMMIT") or "").strip() or None,
        "service_name": (os.getenv("RENDER_SERVICE_NAME") or "").strip() or None,
        "utc_epoch": int(time.time()),
    }


@router.post("/api/chat")
async def chat(chat_message: ChatMessage, authorization: Optional[str] = Header(None)):
    print("[Chat] request received", flush=True)
    chat_history = _sanitize_chat_history(chat_message.history)
    has_prior_user_messages = any((m.get("sender") == "user") for m in chat_history)
    student_id = chat_message.student_id or "default_student"
    user_email = verify_token(authorization)
    client_section_hint = (chat_message.section_hint or "").strip() or None

    has_attachments = bool(chat_message.images_b64) or bool(chat_message.pdf_b64)

    # Section-open direct Q&A: bypass bar, memory, history, and any intake/section-menu behavior.
    if client_section_hint and not has_attachments:
        tid = (chat_message.textbook_id or bb.DEFAULT_BOOK_ID).strip() or bb.DEFAULT_BOOK_ID
        if not user_email and tid.startswith("user_"):
            tid = bb.DEFAULT_BOOK_ID
        hidden = cr.hidden_lectures(tid, authorization)
        cr.check_section_open(client_section_hint, hidden)
        with lr.request_book(tid, user_email, hidden):
            return _chat_direct_in_section(chat_message, user_email, client_section_hint, tid)

    combined_images: List[str] = list(chat_message.images_b64 or [])
    if chat_message.pdf_b64:
        try:
            raw = _strip_base64_payload(chat_message.pdf_b64)
            pdf_bytes = base64.b64decode(raw, validate=False)
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid PDF (base64).")
        if len(pdf_bytes) > MAX_USER_PDF_BYTES:
            raise HTTPException(
                status_code=400,
                detail=f"PDF too large (max {MAX_USER_PDF_MB} MB).",
            )
        try:
            pdf_pages = lr.render_user_pdf_first_pages_to_base64(
                pdf_bytes, max_pages=MAX_USER_PDF_PAGES_RENDER
            )
        except Exception as e:
            print(f"[Chat] user PDF render failed: {e}", flush=True)
            raise HTTPException(status_code=400, detail="Could not open or render PDF.")
        if not pdf_pages:
            raise HTTPException(status_code=400, detail="PDF has no pages to render.")
        combined_images.extend(pdf_pages)
    tid = (chat_message.textbook_id or bb.DEFAULT_BOOK_ID).strip() or bb.DEFAULT_BOOK_ID
    if not user_email and tid.startswith("user_"):
        tid = bb.DEFAULT_BOOK_ID
    hidden = cr.hidden_lectures(tid, authorization)
    cr.check_section_open(client_section_hint, hidden)
    with lr.request_book(tid, user_email, hidden):

        # 0) LLM 匹配 topic → 从 data 书本提取对应页
        page_context = ""
        matched_topic: Optional[dict[str, Any]] = None
        try:
            matched_topic = lr.match_topic_with_llm(chat_message.message)
            if matched_topic:
                pdf_bytes = lr.get_effective_pdf_bytes()
                if pdf_bytes:
                    page_context = lr.extract_pdf_pages_text(
                        pdf_bytes,
                        matched_topic["start"] + lr.effective_pdf_page_offset(),
                        matched_topic["end"] + lr.effective_pdf_page_offset(),
                    )
        except Exception as e:
            print(f"[Learning] topic match/page extract failed: {e}")

        _book_label = lr.active_display_name()
        if tid.startswith("user_"):
            # Uploaded books don't get a curated display name — tell the model this
            # endpoint is grounding it in the outline + PDF pages it just fetched above,
            # not implying deeper familiarity with the book than that.
            _book_label = f"{_book_label} (outline + PDF pages)"
        is_simple_def = _is_simple_definition_question(chat_message.message) and not combined_images
        if is_simple_def:
            system_content = (
                f"You are an AI math tutor for {_book_label}. "
                "The student asked what a term means. Give its definition in one or two sentences, then one "
                "sentence of intuition or a tiny example. Take the definition and notation from the textbook "
                "reference below when there is one; if there is no reference, do not say the book says it. "
                "Keep it short: no headings, no step-by-step lists, no study plans, and no follow-up questions."
            )
        else:
            system_content = (
                f"You are an AI math tutor for {_book_label}. "
                "Answer the student's question directly: explain clearly step-by-step, use the textbook reference below when available, "
                "and include a short worked example when it helps. "
                "Never list optional sections, never ask the student to pick a section/chapter, "
                "never run a pre-study quiz or intake questionnaire, and never output a multi-step 'Study Plan' unless they explicitly ask for one. "
                "If chat history contains old section menus or intake prompts, ignore them and answer the latest student question directly."
            )
        # Hidden per-student progress bar from tree structure (skipped for short definition answers).
        if not chat_message.silent and not is_simple_def:
            try:
                if user_email:
                    bar = sbs.load_bar_mongo(user_email, tid)
                    bar = sbs.update_bar_from_message_on_bar(bar, chat_message.message, tid, user_email)
                    bar["textbook_id"] = tid
                    sbs.save_bar_mongo(user_email, bar, tid)
                else:
                    bar = sbs.update_bar_from_message(student_id, chat_message.message, tid)
                system_content += sbs.build_bar_prompt(bar, user_email)
            except Exception as e:
                print(f"[StudentBar] update failed: {e}")
            # Grade standing (server-only, D8): compact one-liner so the tutor can answer
            # "what do I need on the final?". Guarded in its OWN try/except — a slow or
            # throwing grade read must never break chat or the student_bar prompt above.
            if user_email:
                try:
                    saved_course = grade_store.load_course(user_email)
                    if saved_course:
                        system_content += g_report.build_standing_prompt(saved_course)
                except Exception as e:
                    print(f"[Grades] standing injection skipped: {e}")
        section_hint = client_section_hint or lr.extract_section_from_message(chat_message.message)
        section_info = lr.get_section_start_end_name(section_hint) if section_hint else None

        if section_info:
            start_book, end_book, section_name = section_info
            start_pdf = start_book + lr.effective_pdf_page_offset()
            end_pdf = end_book + lr.effective_pdf_page_offset()
            system_content += (
                f"\n\nThe student is working in section: {section_name}. "
                "Use the reference below to answer their question; do not redirect them to pick another section."
            )
            _pdf = lr.get_effective_pdf_bytes()
            if _pdf:
                page_context = lr.select_section_text(
                    _pdf,
                    start_book,
                    end_book,
                    offset=lr.effective_pdf_page_offset(),
                    question=chat_message.message,
                    # The viewed page belongs to the section the student has open, not to one named in the message.
                    focus_book=chat_message.viewing_page if client_section_hint else None,
                )
                if page_context:
                    system_content += (
                        f"\n\n--- Reference from textbook ({section_name}, PDF pp. {start_pdf}-{end_pdf}) ---\n"
                        f"{page_context}\n"
                        "--- End of reference ---\n\n"
                        "Use the above to explain. Point to the right-hand pages when relevant."
                    )
        if matched_topic:
            mt_name = matched_topic.get("name") or ""
            open_name = section_info[2] if section_info else ""
            already_has_open_section = bool(
                open_name and mt_name and (open_name == mt_name or open_name.startswith(mt_name.split()[0]))
            )
            if not already_has_open_section:
                s = matched_topic["start"] + lr.effective_pdf_page_offset()
                e = matched_topic["end"] + lr.effective_pdf_page_offset()
                _pdf = lr.get_effective_pdf_bytes()
                mt_context = ""
                if _pdf:
                    mt_context = lr.select_section_text(
                        _pdf,
                        matched_topic["start"],
                        matched_topic["end"],
                        offset=lr.effective_pdf_page_offset(),
                        question=chat_message.message,
                    )
                if mt_context:
                    system_content += (
                        f"\n\n--- Reference from textbook (topic: {mt_name}, PDF pages {s}-{e}) ---\n"
                        f"{mt_context}\n"
                        "--- End of reference ---\n\n"
                        "Use the above to answer the question directly."
                    )
                    if not page_context:
                        page_context = mt_context

        # 与写入 memory 时相同的 subtopic 地址：优先小节名，否则 LLM 匹配的 topic 名
        memory_addr: Optional[str] = None
        if matched_topic and section_info and (matched_topic.get("name") or "") != section_info[2]:
            memory_addr = lr.topic_name_to_memory_address(matched_topic["name"])
        elif section_hint and section_info:
            memory_addr = lr.topic_name_to_memory_address(section_info[2])
        elif matched_topic:
            memory_addr = lr.topic_name_to_memory_address(matched_topic["name"])

        mem: Any = None
        enable_memory_tool = False
        # Memory summaries often contain legacy intake replies; do not inject into the tutor prompt.

        if chat_message.pdf_b64 and not is_simple_def:
            system_content += (
                "\n\nThe student attached a PDF file. Their message may include up to "
                f"{MAX_USER_PDF_PAGES_RENDER} rendered page images from that PDF in order, after any separate photos."
            )

        if is_simple_def:
            # The references above can run to thousands of characters; restate the length limit last.
            system_content += (
                "\n\nKeep the answer short: the definition in one or two sentences plus one line of "
                "intuition or a tiny example."
            )

        # 1) Tutor answer（当前轮可带图片，走 vision）
        # Memory: the current conversation word for word, earlier history summarized and searchable.
        # Short definition questions skip it, to keep those answers short.
        memory = cm.MemoryContext() if is_simple_def else _memory_context(chat_message, user_email)
        if memory.system_note:
            system_content += "\n\n" + memory.system_note
        messages: List[dict[str, Any]] = [{"role": "system", "content": system_content}, *memory.messages]
        # 最后一条 user：无图则纯文本，有图则 content 为多 part（text + image_url）
        if not combined_images:
            messages.append({"role": "user", "content": chat_message.message})
        else:
            parts: List[dict[str, Any]] = [{"type": "text", "text": chat_message.message or "(attachments)"}]
            for b64 in combined_images:
                url = f"data:image/png;base64,{b64}" if not b64.startswith("data:") else b64
                parts.append({"type": "image_url", "image_url": {"url": url}})
            messages.append({"role": "user", "content": parts})

        answer = run_tutor_with_optional_memory_tool(
            messages,
            memory_addr=memory_addr,
            mem=mem,
            enable_memory_tool=enable_memory_tool,
            extra_tools=memory.tools,
            tool_handlers=memory.handlers,
        )

        result: dict[str, Any] = {"reply": answer}
        # A short definition gets no confidence score, which would cost another model call.
        if not is_simple_def and _should_compute_confidence(
            chat_message.message,
            answer,
            section_hint=section_hint,
            has_prior_user_messages=has_prior_user_messages,
        ):
            # 2) Evaluator confidence (0-100)
            eval_messages = [
                {
                    "role": "system",
                    "content": (
                        "You are a strict evaluator for a math tutor. "
                        "Score the reliability of the tutor's answer for a student. "
                        "Return ONLY one integer from 0 to 100. No other words."
                    ),
                },
                {
                    "role": "user",
                    "content": (
                        f"Student question:\n{chat_message.message}\n\nTutor answer:\n{answer}\n\n"
                        "Give confidence score 0-100:"
                    ),
                },
            ]

            eval_resp = create_chat_completion(
                model="gpt-5.2",
                messages=eval_messages,
                temperature=0.0,
            )
            raw_score = eval_resp.choices[0].message.content
            result["confidence"] = clamp_int_0_100(raw_score)

        # 若用户问的是某一章或小节（chapter 5 / 5.1 / 5.1.1），左侧显示该章/节全部页并可翻页，不跑 snippet 检索
        if section_hint:
            section_info = lr.get_section_start_end_name(section_hint)
            if section_info:
                start_book, end_book, name = section_info
                start_pdf = start_book + lr.effective_pdf_page_offset()
                end_pdf = end_book + lr.effective_pdf_page_offset()
                # Return BOTH book-page numbers (from outline) and PDF page numbers (after offset).
                # Frontend should display book pages to match the outline tree.
                result["matched_topic"] = {
                    "name": name,
                    "start_book": start_book,
                    "end_book": end_book,
                    "start_pdf": start_pdf,
                    "end_pdf": end_pdf,
                    # Back-compat: keep existing keys as PDF pages (legacy UI used these).
                    "start": start_pdf,
                    "end": end_pdf,
                }
                _pdf = lr.get_effective_pdf_bytes()
                if _pdf:
                    pages_b64 = lr.render_pdf_page_range_to_base64(_pdf, start_pdf, end_pdf)
                    if pages_b64:
                        result["reference_section_pages_b64"] = pages_b64
                if _MEMORY_AVAILABLE and not chat_message.silent:
                    try:
                        if mem is None:
                            mem = open_memory(MEMORY_ROOT, lr.effective_memory_book_id())
                        addr = lr.topic_name_to_memory_address(name)
                        event_content = f"Q: {chat_message.message}\nA: {answer}"
                        if mem.write(addr, event_content) == Status.OK:
                            summary_line = (
                                f"Q: {chat_message.message[:100]}{'...' if len(chat_message.message) > 100 else ''} | "
                                f"A: {answer[:200]}{'...' if len(answer) > 200 else ''}"
                            )
                            mem.write(f"{addr}/__summary__", summary_line)
                    except Exception as e:
                        print(f"[Memory] write failed for topic {name}: {e}")
        elif matched_topic:
            start_pdf = matched_topic["start"] + lr.effective_pdf_page_offset()
            end_pdf = matched_topic["end"] + lr.effective_pdf_page_offset()
            result["matched_topic"] = {
                "name": matched_topic["name"],
                "start_book": matched_topic["start"],
                "end_book": matched_topic["end"],
                "start_pdf": start_pdf,
                "end_pdf": end_pdf,
                # Back-compat
                "start": start_pdf,
                "end": end_pdf,
            }
            # 与显式 chapter/section 一致：展示该 topic 在目录中的整段书页（可翻页），避免仅在首页做
            # snippet 裁剪导致「问 Induction 却像随机切块」的观感。
            _pdf = lr.get_effective_pdf_bytes()
            if _pdf:
                pages_b64 = lr.render_pdf_page_range_to_base64(_pdf, start_pdf, end_pdf)
                if pages_b64:
                    result["reference_section_pages_b64"] = pages_b64

            # 按 FOCS topic 写入 memory：事件（完整 Q&A，带时间）+ summary 流
            if _MEMORY_AVAILABLE and matched_topic and not chat_message.silent:
                try:
                    if mem is None:
                        mem = open_memory(MEMORY_ROOT, lr.effective_memory_book_id())
                    addr = lr.topic_name_to_memory_address(matched_topic["name"])
                    event_content = f"Q: {chat_message.message}\nA: {answer}"
                    if mem.write(addr, event_content) == Status.OK:
                        summary_line = (
                            f"Q: {chat_message.message[:100]}{'...' if len(chat_message.message) > 100 else ''} | "
                            f"A: {answer[:200]}{'...' if len(answer) > 200 else ''}"
                        )
                        mem.write(f"{addr}/__summary__", summary_line)
                except Exception as e:
                    print(f"[Memory] write failed for topic {matched_topic.get('name')}: {e}")
        _persist_chat_messages(chat_message, user_email, answer, result)

        print("[Chat] response sent", flush=True)
        return result


@router.get("/api/textbook_tree")
async def textbook_tree(id: str = Query(bb.DEFAULT_BOOK_ID)):
    """Outline tree for a builtin book."""
    return bb.load_outline((id or bb.DEFAULT_BOOK_ID).strip()) or {}


@router.get("/api/focs_tree")
async def focs_tree():
    """Deprecated alias for /api/textbook_tree?id=focs."""
    return bb.load_outline(bb.DEFAULT_BOOK_ID) or {}


FOCS_STYLE_OUTLINE_PROMPT_HEAD = """You must return ONLY a valid JSON object. No markdown, no code fences.

The JSON must match this textbook outline shape (same style as FOCS / MCS):
- Top-level keys are chapter or section titles as strings (e.g. "1 Introduction" or "5 Induction: ...").
- Do NOT return a flat "topics" / "chapters" curriculum wrapper — use ONLY nested objects like the example.
- Each node that covers printed book pages is an object with EITHER:
  - "_range": {"start": <int>, "end": <int>} (inclusive printed book page numbers), OR
  - "start": <int>, "end": <int> (same meaning)
- Subsections are nested as more keys inside their parent object.
- Use printed book page numbers for start/end (not PDF file index unless they are the same).

Also at the ROOT of the JSON object, include once:
- "pdf_page_offset": integer such that PDF_page = printed_book_page + pdf_page_offset (if printed page 1 is PDF page 16, pdf_page_offset is 15). If unknown, use 0.

Example fragment:
{
  "pdf_page_offset": 0,
  "1 Introduction": {
    "_range": {"start": 1, "end": 10},
    "1.1 Basics": {"start": 1, "end": 5},
    "1.2 Advanced": {"start": 6, "end": 10}
  }
}

Now build the full tree from the OCR text below.

OCR text:
"""

TEXTBOOK_CLASSIFY_PROMPT = """You classify OCR text taken from the first pages of a PDF.

Answer whether this is primarily a **textbook or standard course book** for teaching/learning: structured chapters or sections, instructional prose, definitions, examples, exercises—meant to be studied over many pages.

Answer **not** a textbook if it is mainly: a single research paper or preprint, a benchmark/score report, an exam paper, worksheets only, slide decks, legal or financial forms, a novel or news article, a CV/resume, a poster, marketing material, or similar non-textbook documents.

OCR excerpt:
---
{snippet}
---

Return ONLY valid JSON on one line: {{"is_textbook": true}} or {{"is_textbook": false}}. No markdown, no code fences, no other text."""


def _ocr_looks_like_textbook(ocr_text: str) -> bool:
    """LLM gate: My Profile only saves uploads that look like real textbooks/course books."""
    snippet = (ocr_text or "").strip()[:8000]
    if len(snippet) < 30:
        return False
    prompt = TEXTBOOK_CLASSIFY_PROMPT.format(snippet=snippet)
    resp = create_chat_completion(
        model="gpt-5.2",
        messages=[{"role": "user", "content": prompt}],
        temperature=0.0,
    )
    raw = (resp.choices[0].message.content or "").strip()
    cleaned = re.sub(r"```(?:json)?\s*|\s*```", "", raw, flags=re.I).strip()
    try:
        obj = json.loads(cleaned)
    except json.JSONDecodeError:
        m = re.search(r'\{\s*"is_textbook"\s*:\s*(true|false)\s*\}', cleaned, re.I)
        if not m:
            return False
        try:
            obj = json.loads(m.group(0))
        except json.JSONDecodeError:
            return False
    val = obj.get("is_textbook")
    if val is True:
        return True
    if val is False:
        return False
    if isinstance(val, str) and val.lower() in ("true", "false"):
        return val.lower() == "true"
    return False


NOT_TEXTBOOK_UPLOAD_DETAIL = (
    "This PDF does not look like a textbook or standard course book. "
    "My Profile only accepts textbook-style PDFs for Learning Mode."
)


@router.get("/api/user_textbooks")
async def list_my_textbooks(authorization: Optional[str] = Header(None)):
    email = verify_token(authorization)
    if not email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    return {
        "textbooks": [
            {"id": r["id"], "label": f"{r['label']} (built-in)"} for r in bb.list_builtin()
        ]
        + uts.list_user_textbooks(email),
    }


@router.get("/api/user_textbooks/{book_id}/tree")
async def get_user_textbook_tree(book_id: str, authorization: Optional[str] = Header(None)):
    email = verify_token(authorization)
    if not email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    if bb.is_builtin(book_id):
        return bb.load_outline(book_id) or {}
    if not uts.is_valid_user_book_id(book_id) or not uts.user_owns_book(email, book_id):
        raise HTTPException(status_code=404, detail="Textbook not found")
    outline = uts.load_outline(email, book_id)
    return outline if isinstance(outline, dict) else {}


@router.get("/api/textbook_pages")
async def render_textbook_pages(
    textbook_id: str = Query(bb.DEFAULT_BOOK_ID),
    start_book: int = Query(..., ge=1, le=10000),
    end_book: int = Query(..., ge=1, le=10000),
    section_title: str = Query(""),
    authorization: Optional[str] = Header(None),
):
    """
    Render PDF page images for an outline book-page range (printed page numbers in the tree).
    Same offset rules as chat; used when the student clicks a section in the learning progress tree.
    """
    user_email = verify_token(authorization)
    tid = (textbook_id or bb.DEFAULT_BOOK_ID).strip() or bb.DEFAULT_BOOK_ID
    if tid.startswith("user_"):
        if not user_email:
            raise HTTPException(status_code=401, detail="Not authenticated")
        if not uts.is_valid_user_book_id(tid) or not uts.user_owns_book(user_email, tid):
            raise HTTPException(status_code=404, detail="Textbook not found")
    elif not bb.is_builtin(tid):
        tid = bb.DEFAULT_BOOK_ID

    sb = min(start_book, end_book)
    eb = max(start_book, end_book)
    name = (section_title or "").strip()[:600] or "Section"
    cr.check_pages_open(tid, sb, eb, cr.hidden_lectures(tid, authorization))

    with lr.request_book(tid, user_email):
        pdf = lr.get_effective_pdf_bytes()
        off = lr.effective_pdf_page_offset()
        start_pdf = sb + off
        end_pdf = eb + off
        if not pdf:
            return {
                "pages_b64": [],
                "matched_topic": {
                    "name": name,
                    "start_book": sb,
                    "end_book": eb,
                    "start_pdf": start_pdf,
                    "end_pdf": end_pdf,
                    # Back-compat
                    "start": start_pdf,
                    "end": end_pdf,
                },
            }

        try:
            doc = fitz.open(stream=pdf, filetype="pdf")
            doc_len = len(doc)
            doc.close()
        except Exception:
            return {
                "pages_b64": [],
                "matched_topic": {
                    "name": name,
                    "start_book": sb,
                    "end_book": eb,
                    "start_pdf": start_pdf,
                    "end_pdf": end_pdf,
                    "start": start_pdf,
                    "end": end_pdf,
                },
            }

        start_pdf = max(1, min(start_pdf, doc_len))
        end_pdf = max(start_pdf, min(end_pdf, doc_len))
        if end_pdf - start_pdf + 1 > MAX_TEXTBOOK_PREVIEW_PAGES:
            end_pdf = start_pdf + MAX_TEXTBOOK_PREVIEW_PAGES - 1

        pages_b64 = lr.render_pdf_page_range_to_base64(pdf, start_pdf, end_pdf)
        return {
            "pages_b64": pages_b64,
            "matched_topic": {
                "name": name,
                "start_book": sb,
                "end_book": eb,
                "start_pdf": start_pdf,
                "end_pdf": end_pdf,
                "start": start_pdf,
                "end": end_pdf,
            },
        }


def _delete_user_textbook_core(email: str, book_id: str) -> Dict[str, Any]:
    """Delete uploaded book + learning bars. Raises HTTPException."""
    if bb.is_builtin(book_id) or not uts.is_valid_user_book_id(book_id):
        raise HTTPException(status_code=400, detail="Cannot delete this textbook.")
    if not uts.user_owns_book(email, book_id):
        raise HTTPException(status_code=404, detail="Textbook not found")
    if not uts.delete_user_textbook(email, book_id):
        raise HTTPException(status_code=404, detail="Textbook not found")
    col = database.learning_bars()
    if col is not None:
        try:
            col.delete_one({"user_email": email, "subject": book_id})
        except Exception as e:
            print(f"[user_textbooks] Mongo learning_bars delete failed: {e}", flush=True)
    try:
        sbs.delete_all_file_bars_for_textbook(book_id)
    except Exception as e:
        print(f"[user_textbooks] file bar cleanup failed: {e}", flush=True)
    return {"ok": True, "id": book_id}


@router.delete("/api/user_textbooks/{book_id}")
async def delete_my_user_textbook(book_id: str, authorization: Optional[str] = Header(None)):
    """Permanently delete an uploaded textbook (not FOCS). Also drops learning-bar data for that book."""
    email = verify_token(authorization)
    if not email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    return _delete_user_textbook_core(email, book_id)


@router.post("/api/user_textbooks/{book_id}/delete")
async def delete_my_user_textbook_post(book_id: str, authorization: Optional[str] = Header(None)):
    """Same as DELETE /api/user_textbooks/{book_id}; POST for proxies that block DELETE."""
    email = verify_token(authorization)
    if not email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    return _delete_user_textbook_core(email, book_id)


@router.post("/api/user_textbooks/from_pdf")
async def create_user_textbook_from_pdf(
    authorization: Optional[str] = Header(None),
    file: UploadFile = File(...),
    label: str = Form("My textbook"),
    pdf_page_offset: int = Form(0),
):
    email = verify_token(authorization)
    if not email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    pdf_bytes = await file.read()
    if len(pdf_bytes) > MAX_USER_PDF_BYTES:
        raise HTTPException(
            status_code=400,
            detail=f"PDF too large (max {MAX_USER_PDF_MB} MB).",
        )

    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    pages_b64: List[str] = []
    try:
        for page in doc[:10]:
            pix = page.get_pixmap(dpi=120)
            img_bytes = pix.tobytes("png")
            b64 = base64.b64encode(img_bytes).decode("utf-8")
            pages_b64.append(b64)
    finally:
        doc.close()

    ocr_text = ""
    for b64_img in pages_b64:
        ocr_resp = create_chat_completion(
            model="gpt-5.2",
            messages=[
                {
                    "role": "system",
                    "content": "Extract clean textbook text for table-of-contents analysis.",
                },
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:image/png;base64,{b64_img}"},
                        }
                    ],
                },
            ],
        )
        ocr_text += (ocr_resp.choices[0].message.content or "") + "\n"

    if len(ocr_text.strip()) < 20:
        raise HTTPException(status_code=400, detail="OCR failed. Try another file.")

    if not _ocr_looks_like_textbook(ocr_text):
        raise HTTPException(status_code=400, detail=NOT_TEXTBOOK_UPLOAD_DETAIL)

    tree_prompt = FOCS_STYLE_OUTLINE_PROMPT_HEAD + ocr_text[:12000]
    tree_resp = create_chat_completion(
        model="gpt-5.2",
        messages=[{"role": "user", "content": tree_prompt}],
        temperature=0.0,
    )
    raw = tree_resp.choices[0].message.content or ""
    cleaned = re.sub(r"```(json)?|```", "", raw).strip()
    cleaned = cleaned.replace("\\n", "\n")
    try:
        loaded = json.loads(cleaned)
    except Exception as e:
        print("[user_textbooks] JSON parse failed:", e, flush=True)
        raise HTTPException(status_code=422, detail="Model did not return valid JSON outline.")

    if not isinstance(loaded, dict):
        raise HTTPException(status_code=422, detail="Outline must be a JSON object.")

    root_offset = loaded.pop("pdf_page_offset", pdf_page_offset)
    try:
        root_offset = int(root_offset)
    except (TypeError, ValueError):
        root_offset = int(pdf_page_offset)

    book_id = uts.new_book_id()
    uts.save_user_textbook(
        email,
        book_id,
        loaded,
        pdf_bytes,
        label=(label or "").strip() or book_id,
        pdf_page_offset=root_offset,
    )
    return {
        "id": book_id,
        "label": (label or "").strip() or book_id,
        "tree": loaded,
        "pdf_page_offset": root_offset,
    }


class StudentBarUpdate(BaseModel):
    student_id: Optional[str] = None
    learned_sections: List[str]
    textbook_id: Optional[str] = bb.DEFAULT_BOOK_ID


@router.get("/api/student_bar")
async def get_student_bar(
    student_id: Optional[str] = Query(None),
    textbook_id: Optional[str] = Query(bb.DEFAULT_BOOK_ID),
    authorization: Optional[str] = Header(None),
):
    tid = (textbook_id or bb.DEFAULT_BOOK_ID).strip() or bb.DEFAULT_BOOK_ID
    email = verify_token(authorization)
    if email:
        return sbs.load_bar_mongo(email, tid)
    if tid.startswith("user_"):
        tid = bb.DEFAULT_BOOK_ID
    sid = student_id or "default_student"
    return sbs.load_bar(sid, tid)


@router.put("/api/student_bar")
async def put_student_bar(body: StudentBarUpdate, authorization: Optional[str] = Header(None)):
    tid = (body.textbook_id or bb.DEFAULT_BOOK_ID).strip() or bb.DEFAULT_BOOK_ID
    email = verify_token(authorization)
    if email:
        bar = sbs.load_bar_mongo(email, tid)
        bar["learned_sections"] = sbs.sort_learned_section_list(list(set(body.learned_sections)))
        bar["textbook_id"] = tid
        sbs.save_bar_mongo(email, bar, tid)
        return bar
    if tid.startswith("user_"):
        tid = bb.DEFAULT_BOOK_ID
    sid = body.student_id or "default_student"
    bar = sbs.load_bar(sid, tid)
    bar["learned_sections"] = sbs.sort_learned_section_list(list(set(body.learned_sections)))
    bar["textbook_id"] = tid
    sbs.save_bar(sid, bar, tid)
    return bar


# ============================================================
# Course Grade Tracker endpoints (requires auth — server-only, D3)
# ============================================================
# Persistence: grade_store (Mongo-primary + file-fallback), the rich wire course
# stored verbatim. Compute: grades_report.standing_and_ladder (pure). The server is
# authoritative for all grade math — never trust client-computed numbers.

class GradeSaveBody(BaseModel):
    course: Dict[str, Any]


class GradeStandingBody(BaseModel):
    course: Dict[str, Any]
    unknownItemId: Optional[str] = None


@router.get("/api/grades")
async def get_grades(authorization: Optional[str] = Header(None)):
    email = verify_token(authorization)
    if not email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    return {"course": grade_store.load_course(email)}


@router.put("/api/grades")
async def put_grades(body: GradeSaveBody, authorization: Optional[str] = Header(None)):
    email = verify_token(authorization)
    if not email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    try:
        projected = g_serde.course_from_wire(body.course)
    except g_serde.SerdeError as e:
        raise HTTPException(status_code=400, detail=f"Invalid course: {e}")
    warnings = g_math.validate_rubric(projected)  # non-blocking; UI shows these
    stored = grade_store.save_course(email, body.course)
    return {"course": stored, "warnings": warnings}


@router.delete("/api/grades")
async def delete_grades(authorization: Optional[str] = Header(None)):
    email = verify_token(authorization)
    if not email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    return {"deleted": grade_store.delete_course(email)}


@router.post("/api/grades/standing")
async def grades_standing(body: GradeStandingBody, authorization: Optional[str] = Header(None)):
    email = verify_token(authorization)
    if not email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    try:
        return g_report.standing_and_ladder(body.course, body.unknownItemId)
    except g_serde.SerdeError as e:
        raise HTTPException(status_code=400, detail=f"Invalid course: {e}")


@router.post("/api/grades/parse_syllabus")
async def parse_syllabus(
    file: UploadFile = File(...),
    authorization: Optional[str] = Header(None),
):
    """Upload a syllabus PDF -> vision LLM extracts the grading rubric as a Course (unsaved).
    The frontend then confirms/edits it in the rubric editor before saving."""
    email = verify_token(authorization)
    if not email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    pdf_bytes = await file.read()
    if not pdf_bytes:
        raise HTTPException(status_code=400, detail="Empty file.")
    if len(pdf_bytes) > MAX_USER_PDF_BYTES:
        raise HTTPException(status_code=400, detail=f"PDF too large (max {MAX_USER_PDF_MB} MB).")
    try:
        pages = lr.render_user_pdf_first_pages_to_base64(pdf_bytes, max_pages=MAX_USER_PDF_PAGES_RENDER)
    except Exception as e:
        print(f"[Syllabus] render failed: {e}", flush=True)
        raise HTTPException(status_code=400, detail="Could not open or render the PDF.")
    if not pages:
        raise HTTPException(status_code=400, detail="PDF has no pages to read.")

    # Also extract full text — prose-heavy syllabi state the grade breakdown in words,
    # often past the first rendered pages. Best-effort; images still carry the layout.
    syllabus_text = ""
    try:
        with fitz.open(stream=pdf_bytes, filetype="pdf") as _doc:
            syllabus_text = "\n".join(p.get_text() for p in _doc)
    except Exception as e:
        print(f"[Syllabus] text extract failed (using images only): {e}", flush=True)

    resp = create_chat_completion(
        model="gpt-5.2",
        messages=g_syllabus.build_parse_messages(pages, syllabus_text),
        temperature=0.0,
    )
    raw = resp.choices[0].message.content or ""
    try:
        course = g_syllabus.normalize_parsed_course(g_syllabus._loads_lenient(raw))
    except Exception as e:
        print(f"[Syllabus] parse failed: {e}", flush=True)
        raise HTTPException(
            status_code=422,
            detail="Could not read a grading rubric from this syllabus. Try entering it manually.",
        )
    return {"course": course}


# ============================================================
# Chat session endpoints (requires auth)
# ============================================================

@router.get("/api/sessions")
async def list_sessions(authorization: Optional[str] = Header(None)):
    email = verify_token(authorization)
    if not email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    col = database.chat_sessions()
    if col is None:
        return []
    cursor = col.find(
        {"user_email": email},
        {"messages": 0},  # exclude messages for list view
    ).sort("updated_at", -1)
    sessions = []
    for doc in cursor:
        sessions.append({
            "id": str(doc["_id"]),
            "title": doc.get("title", "Untitled"),
            "created_at": doc.get("created_at"),
            "updated_at": doc.get("updated_at"),
        })
    return sessions


@router.get("/api/sessions/{session_id}")
async def get_session(session_id: str, authorization: Optional[str] = Header(None)):
    email = verify_token(authorization)
    if not email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    col = database.chat_sessions()
    if col is None:
        raise HTTPException(status_code=503, detail="Database not available")
    doc = col.find_one({"_id": ObjectId(session_id), "user_email": email})
    if not doc:
        raise HTTPException(status_code=404, detail="Session not found")
    return {
        "id": str(doc["_id"]),
        "title": doc.get("title", "Untitled"),
        "created_at": doc.get("created_at"),
        "updated_at": doc.get("updated_at"),
        "messages": doc.get("messages", []),
    }


@router.delete("/api/sessions/{session_id}")
async def delete_session(session_id: str, authorization: Optional[str] = Header(None)):
    email = verify_token(authorization)
    if not email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    col = database.chat_sessions()
    if col is None:
        raise HTTPException(status_code=503, detail="Database not available")
    result = col.delete_one({"_id": ObjectId(session_id), "user_email": email})
    if result.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Session not found")
    return {"ok": True}


@router.post("/api/grade")
async def grade(prompt: str = Form(...), text: str = Form(""), files: List[UploadFile] | None = None):
    user_content: List[dict[str, Any]] = []

    if text.strip():
        user_content.append({"type": "text", "text": text})

    if files:
        for f in files:
            img_bytes = await f.read()
            b64 = base64.b64encode(img_bytes).decode("utf-8")
            user_content.append(
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:image/png;base64,{b64}"},
                }
            )

    resp = create_chat_completion(
        model="gpt-5.2",
        messages=[
            {"role": "system", "content": prompt},
            {"role": "user", "content": user_content},
        ],
    )

    return {"reply": resp.choices[0].message.content}


def _suffix_from_upload(upload: UploadFile) -> str:
    name = (upload.filename or "").lower()
    if name.endswith(".pdf"):
        return ".pdf"
    if name.endswith(".png"):
        return ".png"
    if name.endswith(".jpg") or name.endswith(".jpeg"):
        return ".jpg"
    return ".bin"


def _is_supported_upload(upload: UploadFile) -> bool:
    name = (upload.filename or "").lower()
    ctype = (upload.content_type or "").lower()
    if name.endswith((".pdf", ".png", ".jpg", ".jpeg")):
        return True
    if ctype.startswith("image/"):
        return True
    return ctype == "application/pdf"


def _clean_upload_display_name(value: str | None, fallback: str) -> str:
    cleaned = re.sub(r"[\x00-\x1f]+", "", value or "").strip().replace("\\", "/")
    safe_parts = [
        part.strip()
        for part in cleaned.split("/")
        if part.strip() not in {"", ".", ".."}
    ]
    display_name = "/".join(safe_parts)
    return (display_name or fallback)[:300]


@router.post("/api/autograder/grade")
async def autograder_grade(
    question_file: UploadFile = File(...),
    answer_file: UploadFile | None = File(None),
    paper_id: str = Form("web-paper"),
    grading_criteria: str = Form(""),
):
    if not _is_supported_upload(question_file):
        raise HTTPException(status_code=400, detail="question_file must be pdf/jpg/jpeg/png")
    if answer_file is not None and not _is_supported_upload(answer_file):
        raise HTTPException(status_code=400, detail="answer_file must be pdf/jpg/jpeg/png")

    q_tmp_path: Optional[str] = None
    a_tmp_path: Optional[str] = None
    generated_temp_dir: Optional[str] = None
    try:
        q_bytes = await question_file.read()
        a_bytes = await answer_file.read() if answer_file is not None else b""
        if not q_bytes:
            raise HTTPException(status_code=400, detail="question_file is empty")
        if answer_file is not None and not a_bytes:
            answer_file = None

        q_tmp = tempfile.NamedTemporaryFile(prefix="autograder_question_", suffix=_suffix_from_upload(question_file), delete=False)
        q_tmp.write(q_bytes)
        q_tmp.close()
        q_tmp_path = q_tmp.name

        if answer_file is not None:
            a_tmp = tempfile.NamedTemporaryFile(prefix="autograder_answer_", suffix=_suffix_from_upload(answer_file), delete=False)
            a_tmp.write(a_bytes)
            a_tmp.close()
            a_tmp_path = a_tmp.name

        resp = await grade_paper_once(
            AutoGraderGradeRequest(
                paper_id=paper_id.strip() or "web-paper",
                question_source=q_tmp_path,
                answer_source=a_tmp_path,
                grading_criteria=grading_criteria.strip() or None,
            )
        )
        payload = resp.model_dump()
        generated_temp_dir = payload.get("temp_dir") if isinstance(payload.get("temp_dir"), str) else None

        scores = payload.get("scores", {})
        all_absolute = bool(scores) and all((item or {}).get("mode") == "absolute" for item in scores.values())
        if all_absolute:
            total_score = 0.0
            total_max_score = 0.0
            for item in scores.values():
                total_score += float(item.get("score") or 0.0)
                total_max_score += float(item.get("max_score") or 0.0)
            payload["all_absolute"] = True
            payload["total_score"] = total_score
            payload["total_max_score"] = total_max_score
        else:
            payload["all_absolute"] = False
            payload["total_score"] = None
            payload["total_max_score"] = None

        # API 输出不暴露临时目录，且请求结束即清理该目录。
        payload["temp_dir"] = None

        return payload
    finally:
        if q_tmp_path and os.path.exists(q_tmp_path):
            try:
                os.remove(q_tmp_path)
            except OSError:
                pass
        if a_tmp_path and os.path.exists(a_tmp_path):
            try:
                os.remove(a_tmp_path)
            except OSError:
                pass
        if generated_temp_dir and os.path.isdir(generated_temp_dir):
            try:
                shutil.rmtree(generated_temp_dir, ignore_errors=True)
            except OSError:
                pass


@router.post("/api/autograder/grade-batch")
async def autograder_grade_batch(
    question_file: UploadFile = File(...),
    answer_files: List[UploadFile] = File(...),
    answer_display_names: List[str] = Form([]),
    batch_id: str = Form("web-batch"),
    grading_criteria: str = Form(""),
):
    if not _is_supported_upload(question_file):
        raise HTTPException(status_code=400, detail="question_file must be pdf/jpg/jpeg/png")
    if not answer_files:
        raise HTTPException(status_code=400, detail="At least one answer file is required")
    try:
        max_batch_files = max(1, int(os.getenv("AUTOGRADER_MAX_BATCH_FILES", "200")))
    except ValueError:
        max_batch_files = 200
    if len(answer_files) > max_batch_files:
        raise HTTPException(
            status_code=400,
            detail=f"A batch can contain at most {max_batch_files} answer files",
        )
    for answer_file in answer_files:
        if not _is_supported_upload(answer_file):
            raise HTTPException(
                status_code=400,
                detail=f"{answer_file.filename or 'answer_file'} must be pdf/jpg/jpeg/png",
            )

    q_tmp_path: Optional[str] = None
    answer_tmp_paths: List[str] = []
    generated_temp_dirs: List[str] = []
    try:
        q_bytes = await question_file.read()
        if not q_bytes:
            raise HTTPException(status_code=400, detail="question_file is empty")
        q_tmp = tempfile.NamedTemporaryFile(
            prefix="autograder_batch_question_",
            suffix=_suffix_from_upload(question_file),
            delete=False,
        )
        q_tmp.write(q_bytes)
        q_tmp.close()
        q_tmp_path = q_tmp.name

        normalized_batch_id = re.sub(r"[^a-zA-Z0-9_-]+", "-", batch_id.strip()) or "web-batch"
        paper_requests: List[AutoGraderBatchPaperRequest] = []
        for index, answer_file in enumerate(answer_files, start=1):
            answer_bytes = await answer_file.read()
            if not answer_bytes:
                raise HTTPException(
                    status_code=400,
                    detail=f"{answer_file.filename or f'answer_file_{index}'} is empty",
                )
            answer_tmp = tempfile.NamedTemporaryFile(
                prefix=f"autograder_batch_answer_{index}_",
                suffix=_suffix_from_upload(answer_file),
                delete=False,
            )
            answer_tmp.write(answer_bytes)
            answer_tmp.close()
            answer_tmp_paths.append(answer_tmp.name)
            fallback_name = answer_file.filename or f"Answer {index}"
            requested_display_name = (
                answer_display_names[index - 1]
                if index <= len(answer_display_names)
                else None
            )
            display_name = _clean_upload_display_name(
                requested_display_name,
                fallback_name,
            )
            paper_requests.append(
                AutoGraderBatchPaperRequest(
                    paper_id=f"{normalized_batch_id}-{index}",
                    answer_source=answer_tmp.name,
                    display_name=display_name,
                )
            )

        response = await grade_papers_once(
            AutoGraderBatchGradeRequest(
                question_source=q_tmp_path,
                papers=paper_requests,
                grading_criteria=grading_criteria.strip() or None,
            )
        )
        payload = response.model_dump()
        for paper in payload.get("papers", []):
            temp_dir = paper.get("temp_dir")
            if isinstance(temp_dir, str):
                generated_temp_dirs.append(temp_dir)
            paper["temp_dir"] = None
        return payload
    finally:
        if q_tmp_path and os.path.exists(q_tmp_path):
            try:
                os.remove(q_tmp_path)
            except OSError:
                pass
        for path in answer_tmp_paths:
            if os.path.exists(path):
                try:
                    os.remove(path)
                except OSError:
                    pass
        for temp_dir in generated_temp_dirs:
            if os.path.isdir(temp_dir):
                try:
                    shutil.rmtree(temp_dir, ignore_errors=True)
                except OSError:
                    pass


@router.post("/api/upload_textbook")
async def upload_textbook(subject: str = Form(""), file: UploadFile = File(...)):
    import re as _re

    pdf_bytes = await file.read()

    # 1) parse paragraphs (for later retrieval / matching)
    lr.TEXTBOOK_PARAGRAPHS = lr.extract_paragraphs_from_pdf(pdf_bytes)
    print(f"📚 Parsed paragraphs: {len(lr.TEXTBOOK_PARAGRAPHS)}")

    # 2) render first pages to images and OCR via model
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    pages_b64: List[str] = []
    for page in doc[:10]:
        pix = page.get_pixmap(dpi=120)
        img_bytes = pix.tobytes("png")
        b64 = base64.b64encode(img_bytes).decode("utf-8")
        pages_b64.append(b64)

    ocr_text = ""
    for b64_img in pages_b64:
        ocr_resp = create_chat_completion(
            model="gpt-5.2",
            messages=[
                {
                    "role": "system",
                    "content": "Extract clean textbook text for curriculum structure analysis.",
                },
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:image/png;base64,{b64_img}"},
                        }
                    ],
                },
            ],
        )
        ocr_text += ocr_resp.choices[0].message.content + "\n"

    if len(ocr_text.strip()) < 20:
        return {"error": "OCR failed. Try another file."}

    tree_prompt = f"""
    You must return ONLY valid JSON. No markdown code block.

    Structure:
    {{
        "subject": "{subject}",
        "topics": [
            {{
                "topic": "...",
                "chapters": [
                    {{
                        "chapter": "...",
                        "key_points": ["...", "..."]
                    }}
                ]
            }}
        ]
    }}

    Based ONLY on this textbook text:
    {ocr_text[:10000]}
    Please use exactly the tree of topic from textbook if they have one.
    You must treat section labels such as 1A, 1B, 1C, 2A, 2B, 2C as top-level chapter identifiers.
    Even if they appear on the next page, they belong to the main tree structure and should not be nested under previous chapters.

    """

    tree_resp = create_chat_completion(
        model="gpt-5.2",
        messages=[{"role": "user", "content": tree_prompt}],
        temperature=0.0,
    )

    raw = tree_resp.choices[0].message.content
    cleaned = _re.sub(r"```(json)?|```", "", raw).strip()
    cleaned = cleaned.replace("\\n", "\n")

    try:
        tree = json.loads(cleaned)
    except Exception as e:
        print("JSON parse failed:", e)
        tree = {"raw": raw}

    return {"tree": tree, "paragraph_count": len(lr.TEXTBOOK_PARAGRAPHS)}


# ---------------------------------------------------------------------------
# In-app feedback (docs/superpowers/specs/2026-10-01-in-app-feedback-design.md)
# ---------------------------------------------------------------------------

_feedback_limiter = fb.FeedbackRateLimiter()


@router.post("/api/feedback")
def submit_feedback(
    req: fb.FeedbackRequest,
    authorization: Optional[str] = Header(None),
    user_agent: Optional[str] = Header(None),
):
    # A plain def on purpose: FastAPI runs it in its thread pool, so the blocking GitHub and
    # MongoDB calls don't stall the event loop that the async routes share.
    identity = verify_token(authorization)
    if not identity:
        raise HTTPException(status_code=401, detail="Not authenticated")
    if identity.startswith("anon:"):
        raise HTTPException(status_code=403, detail="Guests can't send feedback")
    wait = _feedback_limiter.reserve(identity)
    if wait is not None:
        return JSONResponse(
            status_code=429,
            content={"detail": "Too many feedback submissions", "retry_after_seconds": wait},
            headers={"Retry-After": str(wait)},
        )
    delivered = False
    try:
        delivered = fb.deliver(req, identity, user_agent or "")
    finally:
        if not delivered:  # failures, unexpected errors included, never use up the quota
            _feedback_limiter.release(identity)
    if not delivered:
        raise HTTPException(status_code=503, detail="Feedback is temporarily unavailable")
    return {"ok": True}
