"""Textbook / FOCS data helpers and PDF utilities."""

import base64
import json
import math
import re
import tempfile
import threading
from contextlib import contextmanager
from dataclasses import dataclass, replace
from typing import Any, Dict, FrozenSet, Iterable, Iterator, List, Optional

import builtin_books as bb
import user_textbook_store as uts

import fitz  # PyMuPDF
from PIL import Image

try:
    import pytesseract
except ImportError:
    pytesseract = None

from deps import create_chat_completion, clamp_int_0_100

# Kept as module attributes because other modules still read them; they now
# describe the default builtin book rather than a special-cased FOCS.
DEFAULT_BOOK_ID = bb.DEFAULT_BOOK_ID

_topic_list: List[Dict[str, Any]] = []  # [{name, start, end}, ...]

_tls = threading.local()


@dataclass
class ActiveTextbook:
    book_id: str
    raw: Dict[str, Any]
    pdf_bytes: Optional[bytes]
    pdf_page_offset: int


def get_effective_raw() -> Dict[str, Any]:
    ctx = getattr(_tls, "book", None)
    if ctx is not None:
        return ctx.raw
    return bb.load_outline(DEFAULT_BOOK_ID) or {}


def effective_pdf_page_offset() -> int:
    ctx = getattr(_tls, "book", None)
    if ctx is not None:
        return int(ctx.pdf_page_offset)
    meta = bb.load_meta(DEFAULT_BOOK_ID) or {}
    return int(meta.get("pdf_page_offset", 0))


def get_effective_pdf_bytes() -> Optional[bytes]:
    ctx = getattr(_tls, "book", None)
    # A builtin book never borrows another book's PDF: without its own, it has no pages.
    if ctx is not None and (ctx.pdf_bytes is not None or bb.is_builtin(ctx.book_id)):
        return ctx.pdf_bytes
    return load_focs_pdf()


def effective_memory_book_id() -> str:
    ctx = getattr(_tls, "book", None)
    if ctx is not None:
        return ctx.book_id
    return DEFAULT_BOOK_ID


def set_request_book(ctx: ActiveTextbook) -> None:
    global _topic_list
    _tls.book = ctx
    _topic_list = []


def clear_request_book() -> None:
    global _topic_list
    if hasattr(_tls, "book"):
        delattr(_tls, "book")
    _topic_list = []


@contextmanager
def request_book(
    book_id: Optional[str], user_email: Optional[str], hidden: FrozenSet[str] = frozenset()
) -> Iterator[ActiveTextbook]:
    """`hidden` lectures (course_release) are left out of the outline, so nothing finds their pages."""
    ctx = resolve_textbook_for_request(book_id, user_email)
    if hidden:
        ctx = replace(ctx, raw={k: v for k, v in ctx.raw.items() if k.strip().split(" ", 1)[0] not in hidden})
    set_request_book(ctx)
    try:
        yield ctx
    finally:
        clear_request_book()


def _builtin_ctx(book_id: str) -> Optional["ActiveTextbook"]:
    meta = bb.load_meta(book_id)
    if meta is None:
        return None
    return ActiveTextbook(
        book_id=book_id,
        raw=bb.load_outline(book_id) or {},
        pdf_bytes=bb.load_pdf_bytes(book_id),
        pdf_page_offset=int(meta.get("pdf_page_offset", 0)),
    )


def resolve_textbook_for_request(book_id: Optional[str], user_email: Optional[str]) -> ActiveTextbook:
    bid = (book_id or DEFAULT_BOOK_ID).strip() or DEFAULT_BOOK_ID

    ctx = _builtin_ctx(bid)
    if ctx is not None:
        return ctx

    if (
        bid.startswith("user_")
        and user_email
        and uts.is_valid_user_book_id(bid)
        and uts.user_owns_book(user_email, bid)
    ):
        meta = uts.load_meta(user_email, bid) or {}
        return ActiveTextbook(
            book_id=bid,
            raw=uts.load_outline(user_email, bid) or {},
            pdf_bytes=uts.load_pdf_bytes(user_email, bid),
            pdf_page_offset=int(meta.get("pdf_page_offset", 0)),
        )

    fallback = _builtin_ctx(DEFAULT_BOOK_ID)
    if fallback is not None:
        return fallback
    return ActiveTextbook(book_id=DEFAULT_BOOK_ID, raw={}, pdf_bytes=None, pdf_page_offset=0)


def active_display_name() -> str:
    """Human name of the active book, for tutor prompts."""
    ctx = getattr(_tls, "book", None)
    bid = ctx.book_id if ctx is not None else DEFAULT_BOOK_ID
    meta = bb.load_meta(bid)
    if meta and meta.get("display_name"):
        return str(meta["display_name"])
    if bid.startswith("user_"):
        return "the textbook the student selected"
    return bid


def load_outline_dict(book_id: Optional[str], user_email: Optional[str]) -> Dict[str, Any]:
    """不修改 TLS；用于 student_bar 等在请求外解析目录。"""
    return resolve_textbook_for_request(book_id or DEFAULT_BOOK_ID, user_email).raw


# 全局缓存：当前教材的段落
TEXTBOOK_PARAGRAPHS: List[Dict[str, Any]] = []


def _sanitize_memory_segment(s: str) -> str:
    """单段路径：仅 [A-Za-z0-9_-]，供 memory address 使用。"""
    if not s or not isinstance(s, str):
        return "unknown"
    s = s.strip()
    s = re.sub(r"[^A-Za-z0-9_\-]", "_", s)
    s = re.sub(r"_+", "_", s).strip("_")
    return s or "unknown"


def get_chapter_heading_key(chapter_num: str) -> Optional[str]:
    """
    在当前教材 outline.json 顶层查找章节标题键，如 chapter_num='5' -> '5 Induction: Proving \"FOR ALL ...\" '。
    仅匹配顶层章（首词等于章节号）。
    """
    if not chapter_num:
        return None
    raw = get_effective_raw()
    if not raw:
        return None
    num = str(chapter_num).strip()
    for k, v in raw.items():
        if k == "_range" or not isinstance(v, dict):
            continue
        first = k.split()[0] if k.split() else ""
        if first == num:
            return k
    return None


def topic_name_to_memory_address(topic_name: str) -> str:
    """
    将当前教材 outline.json 的 topic 名称转为 memory 地址（允许用 / 分层）。

    - 小节（首词形如 5.1、5.1.1）：存到「章」目录下，例如
      5_Induction_.../5_1_Ordinary_Induction，这样同一章下 5.1、5.2 共用父目录。
    - 章级（首词为纯数字，如整章 topic）：单层目录，例如 5_Induction_...。
    - 其它：整段 sanitize 成单段（兼容旧行为）。
    """
    if not topic_name or not isinstance(topic_name, str):
        return "unknown"
    s = topic_name.strip()
    parts = s.split()
    if not parts:
        return "unknown"
    token = parts[0]

    # 小节：5.1 / 5.1.1 / B.1 → 父目录为顶层章标题，子目录为本节
    if re.match(r"^(?:\d+|[A-Z])\.\d+(?:\.\d+)*$", token):
        chapter_num = token.split(".")[0]
        ch_key = get_chapter_heading_key(chapter_num)
        if ch_key:
            parent = _sanitize_memory_segment(ch_key)
            child = _sanitize_memory_segment(s)
            return f"{parent}/{child}"
        return _sanitize_memory_segment(s)

    # 章级：首词仅为章节号（数字或单个大写字母，如 B）→ 单层
    if re.match(r"^(?:\d+|[A-Z])$", token):
        ch_key = get_chapter_heading_key(token)
        if ch_key:
            return _sanitize_memory_segment(ch_key)
        return _sanitize_memory_segment(s)

    return _sanitize_memory_segment(s)


def get_focs_chapter_tree(chapter_filter: Optional[str] = None) -> str:
    """
    从当前教材的 outline.json 生成教材章节树（缩进 + 页码）。
    chapter_filter: 若为 "5"，只返回第 5 章及其 sections，不返回全书；None 则返回全书。
    """
    raw = get_effective_raw()
    if not raw:
        return ""

    def fmt_range(d: Dict[str, Any]) -> str:
        start = d.get("start") or (d.get("_range", {}) or {}).get("start")
        end = d.get("end") or (d.get("_range", {}) or {}).get("end")
        if start is not None and end is not None:
            if start == end:
                return f" (p. {start})"
            return f" (pp. {start}-{end})"
        return ""

    def walk(obj: Dict[str, Any], indent: int) -> List[str]:
        lines: List[str] = []
        prefix = "  " * indent
        for k, v in obj.items():
            if k == "_range" or not isinstance(v, dict):
                continue
            rng = fmt_range(v)
            lines.append(f"{prefix}{k}{rng}")
            sub = walk(v, indent + 1)
            lines.extend(sub)
        return lines

    if chapter_filter is not None and str(chapter_filter).strip():
        num = str(chapter_filter).strip()
        for k, v in raw.items():
            if k == "_range" or not isinstance(v, dict):
                continue
            first_word = k.split()[0] if k.split() else ""
            if first_word == num or k.startswith(num + " "):
                lines = [k + fmt_range(v)] + walk(v, 1)
                return "\n".join(lines)
        return ""

    lines = walk(raw, 0)
    return "\n".join(lines) if lines else ""


def _get_range_from_node(v: Dict[str, Any]) -> Optional[tuple]:
    start = v.get("start") or (v.get("_range") or {}).get("start")
    end = v.get("end") or (v.get("_range") or {}).get("end")
    if start is not None and end is not None:
        try:
            return (int(start), int(end))
        except (TypeError, ValueError):
            pass
    return None


def get_chapter_start_end_name(chapter_filter: str) -> Optional[tuple]:
    """
    根据章节号取该章在 FOCS 中的起始/结束页（教材页码）及章节名。
    返回 (start_book, end_book, name) 或 None。
    """
    if not chapter_filter:
        return None
    raw = get_effective_raw()
    if not raw:
        return None
    num = str(chapter_filter).strip()
    for k, v in raw.items():
        if k == "_range" or not isinstance(v, dict):
            continue
        first_word = k.split()[0] if k.split() else ""
        if first_word != num and not k.startswith(num + " "):
            continue
        r = _get_range_from_node(v)
        if r:
            return (r[0], r[1], k)
        break
    return None


def get_section_start_end_name(section_filter: str) -> Optional[tuple]:
    """
    根据小节号（如 5.1、5.1.1）在 FOCS 整棵树中查找，返回 (start_book, end_book, name)。
    支持 chapter（5）和 subsection（5.1、5.1.1）。
    """
    if not section_filter:
        return None
    raw = get_effective_raw()
    if not raw:
        return None
    prefix = str(section_filter).strip()

    def walk(obj: Dict[str, Any]) -> Optional[tuple]:
        for k, v in obj.items():
            if k == "_range" or not isinstance(v, dict):
                continue
            first_word = k.split()[0] if k.split() else ""
            if first_word == prefix:
                r = _get_range_from_node(v)
                if r:
                    return (r[0], r[1], k)
            found = walk(v)
            if found:
                return found
        return None

    return walk(raw)


def extract_chapter_from_message(message: str) -> Optional[str]:
    """从用户消息中解析出章节号，例如 'chapter 5' / '第5章' / '5' -> '5'。"""
    if not message or not isinstance(message, str):
        return None
    s = message.strip()
    m = re.search(r"(?:chapter|ch\.?)\s*(\d+)", s, re.IGNORECASE)
    if m:
        return m.group(1)
    m = re.search(r"第\s*(\d+)\s*章", s)
    if m:
        return m.group(1)
    if re.match(r"^\d+\s*$", s):
        return s.strip()
    m = re.search(r"\b(\d+)\s*章", s)
    if m:
        return m.group(1)
    return None


def extract_section_from_message(message: str) -> Optional[str]:
    """
    从用户消息中解析出章节或小节号，如 '5.1' / 'section 5.1' / '5.1.1' -> '5.1' 或 '5.1.1'；
    'chapter 5' / '5' -> '5'。优先匹配 subsection（含小数点），否则用 chapter。
    """
    if not message or not isinstance(message, str):
        return None
    s = message.strip()
    m = re.search(r"(?:section|subsection)?\s*(\d+\.\d+(?:\.\d+)*)", s, re.IGNORECASE)
    # A lettered section (Lathi's "B.4") counts only if the active book has it, so books
    # without lettered chapters read every message exactly as before.
    # (?!\d), not \b: a CJK character counts as a word character, so "B.4是什么" has no \b after the 4.
    for lm in re.finditer(r"(?<![A-Za-z0-9])([A-Za-z])\.(\d+(?:\.\d+)*)(?!\d)", s):
        if m and m.start(1) < lm.start():
            break
        label = f"{lm.group(1).upper()}.{lm.group(2)}"
        if get_section_start_end_name(label):
            return label
    if m:
        return m.group(1).strip()
    m = re.search(r"\b(\d+\.\d+(?:\.\d+)*)\b", s)
    if m:
        return m.group(1)
    return extract_chapter_from_message(message)


def load_focs_topic_list() -> List[Dict[str, Any]]:
    """从当前教材目录解析出所有有页码的 topic。"""
    global _topic_list
    if _topic_list:
        return _topic_list
    raw = get_effective_raw()
    if not raw:
        return []

    def extract_topics(obj: Dict[str, Any]) -> List[Dict[str, Any]]:
        items: List[Dict[str, Any]] = []
        for k, v in obj.items():
            if k == "_range":
                continue
            if isinstance(v, dict):
                start = v.get("start") or (v.get("_range", {}).get("start"))
                end = v.get("end") or (v.get("_range", {}).get("end"))
                if start is not None and end is not None:
                    try:
                        s, e = int(start), int(end)
                        items.append({"name": k, "start": s, "end": e})
                    except (TypeError, ValueError):
                        pass
                items.extend(extract_topics(v))
        return items

    _topic_list = extract_topics(raw)
    return _topic_list


def load_focs_pdf() -> Optional[bytes]:
    """Default builtin book's PDF. Name kept for existing callers."""
    return bb.load_pdf_bytes(DEFAULT_BOOK_ID)


_TOPIC_LIST_BUDGET = 12000


def _topic_names_for_matcher(topics: List[Dict[str, Any]]) -> List[str]:
    """按目录顺序取 topic 名，列表总长不超过 _TOPIC_LIST_BUDGET 字符。

    限长度而不是限个数：以前固定取前 120 个，FOCS 共 208 个，第 18 章以后永远匹配不到。
    两本内置教材都能整本放进去（FOCS 约 5.8k 字符）；超长的上传教材在这里截断。
    """
    names: List[str] = []
    used = 0
    for t in topics:
        cost = len(t["name"]) + 3  # "- " + 名字 + 换行
        if used + cost > _TOPIC_LIST_BUDGET:
            break
        names.append(t["name"])
        used += cost
    return names


def match_topic_with_llm(question: str) -> Optional[Dict[str, Any]]:
    """用 LLM 根据学生问题匹配当前教材 outline.json 中最相关的 topic。若问题与课程完全无关则返回 None。"""
    topics = load_focs_topic_list()
    if not topics:
        return None
    names = _topic_names_for_matcher(topics)
    prompt = (
        f"You are matching a student question to a textbook topic, remember to choose the topic by how to solve the question instead of the words\n\n"
        f"Student question: {question}\n\n"
        f"If the question is COMPLETELY unrelated to this course (e.g. greetings like 'hi', random chat, "
        f"questions about other subjects), reply with exactly: UNRELATED\n\n"
        f"choose the most relevant topic from this list. Reply with ONLY one exact topic name, no quotes:\n"
        + "\n".join(f"- {n}" for n in names)
    )
    resp = create_chat_completion(
        model="gpt-5.2",
        messages=[{"role": "user", "content": prompt}],
        temperature=0.0,
    )
    chosen = (resp.choices[0].message.content or "").strip().strip('"\'')
    if chosen.upper() == "UNRELATED":
        return None
    for t in topics:
        if t["name"] == chosen:
            return t
    # 模糊匹配
    for t in topics:
        if chosen in t["name"] or t["name"] in chosen:
            return t
    return None


def render_pdf_page_to_base64(pdf_bytes: bytes, page_num_1based: int, dpi: int = 120) -> Optional[str]:
    """将 PDF 指定页（1-based）渲染为 PNG，返回 base64 字符串。用于在对话中展示「携带重要公式」的参考页。"""
    try:
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
        if page_num_1based < 1 or page_num_1based > len(doc):
            return None
        page = doc[page_num_1based - 1]
        pix = page.get_pixmap(dpi=dpi)
        img_bytes = pix.tobytes("png")
        return base64.b64encode(img_bytes).decode("utf-8")
    except Exception:
        return None


def render_pdf_page_range_to_base64(
    pdf_bytes: bytes, start_page_1based: int, end_page_1based: int, dpi: int = 120
) -> List[str]:
    """将 PDF 指定页码范围（1-based，含首尾）逐页渲染为 PNG，返回 base64 字符串列表。"""
    out: List[str] = []
    try:
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
        start = max(1, min(start_page_1based, len(doc)))
        end = max(start, min(end_page_1based, len(doc)))
        for i in range(start - 1, end):
            page = doc[i]
            pix = page.get_pixmap(dpi=dpi)
            img_bytes = pix.tobytes("png")
            out.append(base64.b64encode(img_bytes).decode("utf-8"))
        doc.close()
    except Exception:
        pass
    return out


def render_user_pdf_first_pages_to_base64(
    pdf_bytes: bytes, *, max_pages: int = 8, dpi: int = 120
) -> List[str]:
    """用户上传的 PDF：将前 max_pages 页渲染为 PNG base64，供多模态对话使用。"""
    out: List[str] = []
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        n = min(len(doc), max(1, int(max_pages)))
        for i in range(n):
            page = doc[i]
            pix = page.get_pixmap(dpi=dpi)
            img_bytes = pix.tobytes("png")
            out.append(base64.b64encode(img_bytes).decode("utf-8"))
    finally:
        doc.close()
    return out


def _fallback_indices_formula_only(
    blocks: List[Dict[str, Any]], max_n: int = 3
) -> List[int]:
    """仅按硬公式/框内关键词选块；排除 Pop Quiz、quiz、riddle。"""
    if not blocks:
        return []
    exclude_keywords = ["pop quiz", "quiz 5.", "riddle"]  # 不选测验/谜语
    formula_keywords = [
        "proof template", "proof.", "definition", "theorem", "proposition",
        "lemma", "1.", "2.", "3.", "4.", "5.", "→", "⇒", "="
    ]
    scored: List[tuple] = []
    for i, b in enumerate(blocks):
        t = (b.get("text") or "").lower()
        if any(ex in t for ex in exclude_keywords):
            continue
        score = 0
        for kw in formula_keywords:
            if kw in t:
                score += 1
                break
        if score > 0:
            scored.append((i, score))
    scored.sort(key=lambda x: -x[1])
    return [idx for idx, _ in scored[:max_n]]


def get_three_relevant_snippet_images(
    pdf_bytes: bytes,
    page_num_1based: int,
    question: str,
    dpi: int = 120,
    padding_pt: float = 14.0,
) -> Optional[List[str]]:

    try:
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
        if page_num_1based < 1 or page_num_1based > len(doc):
            return None
        page = doc[page_num_1based - 1]
        page_rect = page.rect

        raw_blocks = page.get_text("blocks", sort=True)
        # 按段落合并：垂直间距小于阈值的块视为同一段，合并 bbox 与文本，避免切块过小
        PARAGRAPH_GAP_PT = 14.0
        MERGED_TEXT_CAP = 1200
        segments: List[Dict[str, Any]] = []
        for b in raw_blocks:
            x0, y0, x1, y1 = b[0], b[1], b[2], b[3]
            text = (b[4] or "").strip()
            if len(text) < 3:
                continue
            if not segments:
                segments.append({"bbox": (x0, y0, x1, y1), "text": text})
                continue
            last = segments[-1]
            lx0, ly0, lx1, ly1 = last["bbox"]
            if y0 - ly1 <= PARAGRAPH_GAP_PT:
                # 同一段：合并 bbox，拼接文本
                last["bbox"] = (min(lx0, x0), min(ly0, y0), max(lx1, x1), max(ly1, y1))
                last["text"] = (last["text"] + "\n" + text).strip()
            else:
                segments.append({"bbox": (x0, y0, x1, y1), "text": text})
        blocks = [
            {"bbox": s["bbox"], "text": (s["text"][:MERGED_TEXT_CAP])}
            for s in segments
        ]

        if not blocks:
            return None

        snippet_list = "\n\n".join(
            f"[{i}] {blocks[i]['text']}" for i in range(len(blocks))
        )
        prompt = (
            "Select textbook blocks that are formula or definition content ONLY: "
            "theorem/definition/proposition/lemma statements, proof templates or proof steps, math equations, key formulas.\n"
            "Do NOT select: page or section headers, topic titles, long prose with no formulas, or quiz/riddle.\n\n"
            f"Student question: {question}\n\n"
            "Numbered blocks below. Return 0 to 3 indices (0-based) of blocks that match. Reply with ONLY a JSON array, e.g. [0, 2] or [1] or [].\n\n"
            f"{snippet_list}\n\n"
            "Reply with ONLY a JSON array, e.g. [0, 2] or [1] or []."
        )
        resp = create_chat_completion(
            model="gpt-5.2",
            messages=[
                {
                    "role": "system",
                    "content": (
                        "Choose blocks that are formula or definition content (theorems, definitions, proof steps, equations). "
                        "Do not choose page/section headers, topic titles, or prose without formulas."
                    ),
                },
                {"role": "user", "content": prompt},
            ],
            temperature=0.0,
        )
        raw_out = (resp.choices[0].message.content or "").strip()
        raw_out = raw_out.replace("`", "").strip()
        if raw_out.lower().startswith("json"):
            raw_out = raw_out[4:].strip()
        indices: List[int] = []
        try:
            parsed = json.loads(raw_out)
            if isinstance(parsed, list):
                for i in parsed:
                    try:
                        idx = int(i)
                        if 0 <= idx < len(blocks):
                            indices.append(idx)
                    except (ValueError, TypeError):
                        pass
                indices = list(dict.fromkeys(indices))[:3]
        except Exception:
            pass

        # 剔除 Pop Quiz / quiz / riddle 类块，只留公式和定义
        exclude_keywords = ["pop quiz", "quiz 5.", "riddle"]
        indices = [
            idx for idx in indices
            if idx < len(blocks) and not any(
                ex in (blocks[idx].get("text") or "").lower() for ex in exclude_keywords
            )
        ][:3]

        if not indices:
            indices = _fallback_indices_formula_only(blocks, max_n=3)

        out_b64: List[str] = []
        for idx in indices:
            if idx >= len(blocks):
                continue
            x0, y0, x1, y1 = blocks[idx]["bbox"]
            w = max(x1 - x0, 1)
            h = max(y1 - y0, 1)
            # 固定边距 + 按块大小比例外扩，避免裁断整块（框线、标题等）
            pad_x = max(padding_pt, w * 0.15)
            pad_y = max(padding_pt, h * 0.12)
            r = fitz.Rect(
                max(0, x0 - pad_x),
                max(0, y0 - pad_y),
                min(page_rect.width, x1 + pad_x),
                min(page_rect.height, y1 + pad_y),
            )
            pix = page.get_pixmap(dpi=dpi, clip=r)
            img_bytes = pix.tobytes("png")
            out_b64.append(base64.b64encode(img_bytes).decode("utf-8"))

        doc.close()
        return out_b64  # 0～3 个，不足 3 不补齐；空列表表示本页无公式/定义可展示
    except Exception as e:
        print(f"[Learning] get_three_relevant_snippet_images failed: {e}")
        return None


def extract_pdf_pages_text(pdf_bytes: bytes, start_page: int, end_page: int, max_chars: int = 15000) -> str:
    """提取 PDF 指定页码范围（1-based）的整页文本。"""
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    text = ""
    for i in range(start_page - 1, min(end_page, len(doc))):
        page = doc[i]
        text += page.get_text() + "\n\n"
        if len(text) > max_chars:
            break
    doc.close()
    return text.strip()


# A longer section is only scanned this many pages (around the viewed page when there
# is one), so a huge range in an uploaded book cannot stall a chat.
_EXCERPT_SCAN_PAGES = 60
# A cut piece shorter than this is not worth its label.
_EXCERPT_MIN_CUT = 200

_EXCERPT_STOPWORDS = frozenset(
    "the and for are was were what which when where who whom why how this that these those "
    "with from into onto about does did done can could should would will shall may might must "
    "has have had not but you your our their its than then there here also just only now "
    "all any some more most very much many each other same such out over again still really "
    "say says said see look get got find use used using know need help understand like want "
    "work works way make made let think write written "
    "please explain tell show give mean means meaning page pages section book".split()
)


def _question_terms(question: str) -> set:
    words = re.findall(r"[a-z][a-z0-9\-]{2,}", (question or "").lower())
    return {w for w in words if w not in _EXCERPT_STOPWORDS}


def _cut_page(text: str, space: int, keep: str, terms: Iterable[str]) -> str:
    """At most `space` chars of a page that does not fit, with … where it was cut.

    keep="end" keeps the end (a page before the one being read), "match" keeps the stretch
    around the first word that matched the question, anything else keeps the start.
    """
    if space <= 0:
        return ""
    if len(text) <= space:
        return text
    space = max(0, space - 2)  # room for the … marks
    if keep == "end":
        return "…" + text[len(text) - space :]
    start = 0
    if keep == "match":
        low = text.lower()
        hits = [low.find(t) for t in terms if t in low]
        if hits:
            start = max(0, min(min(hits) - space // 2, len(text) - space))
    piece = text[start : start + space]
    return ("…" if start > 0 else "") + piece + ("…" if start + space < len(text) else "")


def select_section_text(
    pdf_bytes: bytes,
    start_book: int,
    end_book: int,
    *,
    offset: int,
    question: str = "",
    focus_book: Optional[int] = None,
    budget: int = 12000,
) -> str:
    """Textbook text for a section (printed pages start_book..end_book), at most `budget` chars.

    A section that fits comes back exactly as extract_pdf_pages_text gives it. Cutting a
    longer one at the budget would keep only its first few pages, so it is excerpted instead,
    each page labelled with its printed number, in page order: the page the student is
    viewing (`focus_book`, a printed page number) and its neighbours, then the pages that best
    match the question, then pages outward from the viewed one. Without a viewed page inside
    the section, the excerpt starts at the section's first page. The first page that does
    not fit is cut to the room left: the end of a page before the viewed one, the start of
    one after it, the stretch around the matching word of a matching page.
    """
    # A section that fits is sent exactly as before, read the same way as before.
    whole = extract_pdf_pages_text(pdf_bytes, start_book + offset, end_book + offset)
    if len(whole) <= budget:
        return whole

    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        first = max(start_book, 1 - offset)
        last = min(end_book, len(doc) - offset)
        if last < first:
            return ""
        focus = focus_book if focus_book is not None and first <= focus_book <= last else None
        lo, hi = first, last
        if hi - lo + 1 > _EXCERPT_SCAN_PAGES:
            anchor = focus if focus is not None else first
            lo = max(first, anchor - _EXCERPT_SCAN_PAGES // 2)
            hi = min(last, lo + _EXCERPT_SCAN_PAGES - 1)
            lo = max(first, hi - _EXCERPT_SCAN_PAGES + 1)
        # Pages without text (figures, scans) get no label.
        texts: Dict[int, str] = {}
        for b in range(lo, hi + 1):
            t = doc[b + offset - 1].get_text().strip()
            if t:
                texts[b] = t
    finally:
        doc.close()
    if not texts:
        # Only the scanned window lacks text; send what was sent before.
        return whole[:budget]

    anchor = focus if focus is not None else lo
    lowered = {b: t.lower() for b, t in texts.items()}
    weights: Dict[str, float] = {}
    for term in _question_terms(question):
        df = sum(1 for t in lowered.values() if term in t)
        # A word on most pages says nothing about which page is meant.
        if 0 < df <= len(texts) / 2:
            weights[term] = math.log((len(texts) + 1) / (df + 1)) + 1.0

    def score(b: int) -> float:
        return sum(w for term, w in weights.items() if term in lowered[b])

    # Pages in the order they are wanted, each with the part to keep if it must be cut.
    if focus is not None:
        plan = [(focus, "start"), (focus + 1, "start"), (focus - 1, "end")]
    else:
        plan = [(lo, "start")]
    planned = {b for b, _ in plan}
    others = [b for b in texts if b not in planned]
    matching = sorted((b for b in others if score(b) > 0), key=lambda b: (-score(b), abs(b - anchor), b))
    nearby = sorted((b for b in others if score(b) == 0), key=lambda b: (abs(b - anchor), b))
    plan += [(b, "match") for b in matching]
    plan += [(b, "end" if b < anchor else "start") for b in nearby]

    span = f"book pp. {start_book}-{end_book}"
    if focus is not None:
        header = (
            f"(Excerpt: this section, {span}, is too long to include in full. "
            f"The student is viewing book p. {focus}. "
            "Below are that page, its neighbours, and the pages that best match the question.)\n\n"
        )
    else:
        header = (
            f"(Excerpt: this section, {span}, is too long to include in full. "
            "Below are its opening pages and the pages that best match the question.)\n\n"
        )
    gap = "[…]\n\n"
    room = budget - len(header)
    chosen: Dict[int, str] = {}
    for b, keep in plan:
        if b not in texts or b in chosen:
            continue
        label = f"[book p. {b}]\n"
        cost = len(label) + len(texts[b]) + 2 + len(gap)
        if cost <= room:
            chosen[b] = f"{label}{texts[b]}\n\n"
            room -= cost
            continue
        # The first page that does not fit is cut to the room left, which fills the budget.
        space = room - len(label) - 2 - len(gap)
        if space >= _EXCERPT_MIN_CUT or not chosen:
            chosen[b] = f"{label}{_cut_page(texts[b], space, keep, weights)}\n\n"
        break

    parts = [header]
    prev = None
    for b in sorted(chosen):
        if prev is not None and b != prev + 1:
            parts.append(gap)
        parts.append(chosen[b])
        prev = b
    return "".join(parts).strip()[:budget]


# ================================
# PDF SAFE TEXT EXTRACTION (OCR fallback)
# ================================
def extract_pdf_text_safe(file_bytes: bytes, max_chars: int = 500000) -> str:
    text = ""

    with tempfile.NamedTemporaryFile(delete=False, suffix=".pdf") as tmp:
        tmp.write(file_bytes)
        tmp_path = tmp.name

    try:
        doc = fitz.open(tmp_path)
    except Exception:
        return ""

    for page in doc:
        try:
            page_text = page.get_text()
        except Exception:
            page_text = ""

        # fallback OCR (only if pytesseract is installed)
        if len(page_text.strip()) < 20 and pytesseract is not None:
            pix = page.get_pixmap(dpi=120)
            img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            page_text = pytesseract.image_to_string(img)

        text += page_text + "\n"

        if len(text) > max_chars:
            break

    return text


def extract_paragraphs_from_pdf(pdf_bytes: bytes, min_len: int = 40) -> List[Dict[str, Any]]:
    """把整本 PDF 按页 → 段落解析，返回一个列表。"""
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    paragraphs: List[Dict[str, Any]] = []
    pid = 0

    for page_index in range(len(doc)):
        page = doc[page_index]
        raw = page.get_text()  # 这里 Axler 是文字版，够用了

        lines = [ln.strip() for ln in raw.splitlines()]
        buf: List[str] = []

        def flush_buf():
            nonlocal pid
            if not buf:
                return
            text = " ".join(buf).strip()
            buf.clear()
            if len(text) >= min_len:
                paragraphs.append(
                    {
                        "id": pid,
                        "page": page_index + 1,  # 页码从 1 开始
                        "text": text,
                    }
                )
                pid += 1

        for ln in lines:
            if not ln:
                flush_buf()
            else:
                buf.append(ln)
        flush_buf()

    return paragraphs

