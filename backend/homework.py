"""Homework workspace: upload an assignment, split it into problems, work through them one by one.

Each problem keeps three things together so the student never has to scroll back for them:
the statement, the student's own approach notes, and the conversations about it. A problem has
one "main" thread plus any number of side threads, each opened to ask about one detail.
"""

from __future__ import annotations

import base64
import json
import os
import re
from typing import Any, Callable, Dict, List, Literal, Optional

import fitz  # PyMuPDF
from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Response, UploadFile
from pydantic import BaseModel, Field

import homework_store as store
from auth import verify_token
from deps import create_chat_completion

router = APIRouter(prefix="/api/homework")

MODEL = os.getenv("HOMEWORK_MODEL", "gpt-5.2")

MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_PAGES = 20
PAGE_WIDTH_PX = 1300
MAX_PROBLEMS = 60
MAX_THREADS = 40
MAX_HISTORY = 24
MAX_MAIN_CONTEXT = 8
MAX_FIGURE_PAGES = 2
MAIN_THREAD = "main"

LOCALE_LANG = {"en": "English", "zh": "Simplified Chinese", "es": "Spanish"}

Status = Literal["todo", "in_progress", "done"]

SPLIT_PROMPT = """You are given the pages of a student's assignment (homework, problem set, review sheet
or past exam). Split it into its separate problems, in the order they appear.

Rules:
- One entry per top-level numbered problem. Keep its sub-parts (a), (b), (c)... inside the same
  entry, each on its own line.
- If several problems share an introduction, a definition or data, copy that shared text into
  each problem that needs it, so every entry can be read on its own. Do the same when a problem
  builds on an earlier one ("for the window in Exercise 7"): after its own text, add a line
  "From Exercise 7:" with the definitions and data it needs.
- A problem may continue on the next page; join it into one entry and list both pages.
- Transcribe the statement faithfully as Markdown. Write math as LaTeX: $...$ inline,
  $$ fences on their own lines for displayed formulas. Do not solve, shorten, rephrase or translate anything.
- Keep hints, given values and tables that belong to a problem; write tables as Markdown tables.
- Leave out headers, due dates, submission instructions, grading policy, topic lists, study
  guides, and any handwritten or printed solutions. A table of contents or a table that maps
  problems to lectures is not a problem.
- "label" is how the assignment numbers it, without the word "Problem", e.g. "1" or "2.3". If it
  is not numbered, use its position.
- "pages" lists the page numbers (as given to you, starting at 1) the problem appears on.
- "has_figure" is true if solving it needs a figure, graph, diagram or image on the page.

Return ONLY a JSON object, with backslashes escaped so that it is valid JSON:
{"title": "short name of the assignment",
 "problems": [{"label": "1", "statement": "...", "pages": [1], "has_figure": false}]}
If there are no problems, return {"title": "", "problems": []}."""

TUTOR_PROMPT = """You are a patient one-on-one tutor. The student is working through ONE problem from their
homework or review sheet. The problem and the student's own approach notes stay pinned on their
screen above this conversation, so refer to them directly instead of repeating them.

How you tutor:
- Answer exactly what was asked, at the size it was asked. A small question gets a short answer.
- If they ask about a concept, definition, notation or a step, explain it fully and clearly,
  with a tiny example if it helps.
- If they ask how to do the problem, give the next useful idea or step and let them try it. Do
  not hand over the whole solution unless they clearly ask for the full solution.
- If they ask you to check their work, go through it step by step: say what is right, point to
  the first place that goes wrong and why. Say plainly when it is complete and correct.
- Work the problem out yourself before judging their work or giving a result. If the statement
  looks garbled or is missing something, say so.
- Use Markdown, and LaTeX for all math: $...$ inline, $$ fences on their own lines for display.
- Reply in {language}, unless the student writes in another language; then use theirs."""

SIDE_THREAD_NOTE = """This is a SIDE conversation about one detail. Settle that detail and stay on it; the main
conversation about the problem continues separately."""


class HomeworkPatch(BaseModel):
    title: Optional[str] = Field(None, max_length=200)
    active_problem: Optional[str] = Field(None, max_length=64)


class HomeworkOrder(BaseModel):
    ids: List[str] = Field(max_length=1000)


class ProblemCreate(BaseModel):
    statement: str = Field(max_length=20000)
    label: str = Field("", max_length=40)


class ProblemPatch(BaseModel):
    label: Optional[str] = Field(None, max_length=40)
    statement: Optional[str] = Field(None, max_length=20000)
    approach: Optional[str] = Field(None, max_length=40000)
    status: Optional[Status] = None


class AskRequest(BaseModel):
    message: str = Field(max_length=8000)
    # A side thread's id is chosen by the client; the first question in it creates it.
    thread_id: str = Field(MAIN_THREAD, pattern=r"^[A-Za-z0-9_-]{1,40}$")
    quote: str = Field("", max_length=4000)  # the passage a new side thread is about
    locale: str = "en"


# --------------------------------------------------------------------------- #
# Who is asking
# --------------------------------------------------------------------------- #
def request_owners(
    authorization: Optional[str] = Header(None), x_student_id: Optional[str] = Header(None)
) -> List[str]:
    """Identities this request may read as; the first one owns anything it creates.

    Signed-in students also keep access to what they uploaded in this browser before signing in.
    The browser id gets a prefix so it can never pass for someone's email.
    """
    owners: List[str] = []
    user = verify_token(authorization)
    if user:
        owners.append(user)
    sid = (x_student_id or "").strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{8,80}", sid):
        owners.append(f"student:{sid}")
    if not owners:
        raise HTTPException(status_code=401, detail="Sign in, or send a student id.")
    return owners


Owners = Depends(request_owners)


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail="Homework not found.")


def _load(hid: str, owners: List[str]) -> Dict[str, Any]:
    doc = store.get(hid, owners)
    if doc is None:
        raise _not_found()
    return doc


def _mutate(hid: str, owners: List[str], change: Callable[[Dict[str, Any]], None]) -> Dict[str, Any]:
    try:
        doc = store.mutate(hid, owners, change)
    except store.WriteConflict as exc:
        raise HTTPException(status_code=409, detail="This homework is being changed elsewhere. Try again.") from exc
    if doc is None:
        raise _not_found()
    return doc


def _problem(doc: Dict[str, Any], pid: str) -> Dict[str, Any]:
    for p in doc["problems"]:
        if p["id"] == pid:
            return p
    raise HTTPException(status_code=404, detail="Problem not found.")


def _thread(problem: Dict[str, Any], tid: str) -> Optional[Dict[str, Any]]:
    return next((t for t in problem["threads"] if t["id"] == tid), None)


def _public(doc: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in doc.items() if k not in ("owner", "rev")}


def _summary(doc: Dict[str, Any]) -> Dict[str, Any]:
    problems = doc.get("problems") or []
    return {
        "id": doc["id"],
        "title": doc.get("title") or "",
        "created_at": doc.get("created_at"),
        "updated_at": doc.get("updated_at"),
        "total": len(problems),
        "done": sum(1 for p in problems if p.get("status") == "done"),
    }


# --------------------------------------------------------------------------- #
# Reading the assignment
# --------------------------------------------------------------------------- #
def render_document(data: bytes, filename: str) -> tuple[List[bytes], List[str]]:
    """Page JPEGs and page text of an uploaded PDF or photo. Raises HTTPException if unusable."""
    ext = os.path.splitext(filename or "")[1].lower().lstrip(".")
    filetype = ext if ext in ("png", "jpg", "jpeg") else "pdf"
    try:
        doc = fitz.open(stream=data, filetype=filetype)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Could not open this file. Upload a PDF, PNG or JPG.") from exc
    with doc:
        if doc.needs_pass:
            raise HTTPException(status_code=400, detail="This PDF is password-protected.")
        if doc.page_count == 0:
            raise HTTPException(status_code=400, detail="This file has no pages.")
        if doc.page_count > MAX_PAGES:
            raise HTTPException(
                status_code=400,
                detail=f"This PDF has {doc.page_count} pages; the limit is {MAX_PAGES}. Upload only the assignment pages.",
            )
        images: List[bytes] = []
        texts: List[str] = []
        for page in doc:
            zoom = PAGE_WIDTH_PX / max(page.rect.width, 1)
            pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
            images.append(pix.tobytes("jpeg", jpg_quality=80))
            texts.append(page.get_text() if filetype == "pdf" else "")
        return images, texts


def _image_part(jpeg: bytes) -> Dict[str, Any]:
    url = "data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii")
    return {"type": "image_url", "image_url": {"url": url}}


def build_split_messages(images: List[bytes], texts: List[str]) -> List[Dict[str, Any]]:
    content: List[Dict[str, Any]] = []
    for n, (image, text) in enumerate(zip(images, texts), 1):
        # The text layer often loses fractions and exponents, so it only supports the image.
        extra = f"\nExtracted text (math may be garbled; trust the image):\n{text.strip()[:6000]}" if text.strip() else ""
        content.append({"type": "text", "text": f"--- Page {n} ---{extra}"})
        content.append(_image_part(image))
    return [{"role": "system", "content": SPLIT_PROMPT}, {"role": "user", "content": content}]


def parse_json_with_latex(raw: str) -> Dict[str, Any]:
    r"""Parse model JSON whose strings hold LaTeX, where backslashes are often under-escaped.

    "\sum" is invalid JSON, so it is doubled before parsing. "\frac", "\beta", "\theta" and "\rho"
    are valid escapes that silently become control characters; _restore_latex puts those back.
    """
    start, end = raw.find("{"), raw.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("no JSON object in model output")
    text = raw[start : end + 1]
    # Consume valid escapes as pairs, so the second half of "\\" is never mistaken for a new one.
    text = re.sub(
        r'\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})|\\', lambda m: m.group(0) if len(m.group(0)) > 1 else "\\\\", text
    )
    data = json.loads(text, strict=False)
    if not isinstance(data, dict):
        raise ValueError("model output is not a JSON object")
    return data


def _restore_latex(s: str) -> str:
    s = s.replace("\f", "\\f").replace("\b", "\\b")
    s = re.sub(r"\t(?=[a-z])", lambda _: "\\t", s)
    return re.sub(r"\r(?=[a-z])", lambda _: "\\r", s)


def new_problem(label: str, statement: str, pages: List[int], has_figure: bool) -> Dict[str, Any]:
    return {
        "id": store.new_id()[:12],
        "label": label,
        "statement": statement,
        "pages": pages,
        "has_figure": has_figure,
        "status": "todo",
        "approach": "",
        "threads": [{"id": MAIN_THREAD, "quote": "", "messages": []}],
    }


def normalize_problems(data: Dict[str, Any], page_count: int) -> List[Dict[str, Any]]:
    raw = data.get("problems")
    out: List[Dict[str, Any]] = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        statement = _restore_latex(str(item.get("statement") or "")).strip()
        if not statement:
            continue
        pages = item.get("pages") if isinstance(item.get("pages"), list) else []
        valid = sorted({p for p in pages if isinstance(p, int) and 1 <= p <= page_count})
        label = re.sub(r"\s+", " ", str(item.get("label") or "")).strip()[:40] or str(len(out) + 1)
        out.append(new_problem(label, statement[:20000], valid, bool(item.get("has_figure"))))
        if len(out) >= MAX_PROBLEMS:
            break
    return out


# --------------------------------------------------------------------------- #
# Tutoring one problem
# --------------------------------------------------------------------------- #
def _chat_turns(messages: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [{"role": "assistant" if m["role"] == "tutor" else "user", "content": m["text"]} for m in messages]


def build_tutor_messages(
    problem: Dict[str, Any], req: AskRequest, figure_pages: List[bytes]
) -> List[Dict[str, Any]]:
    language = LOCALE_LANG.get((req.locale or "en").split("-")[0].lower(), "English")
    system = TUTOR_PROMPT.format(language=language)
    thread = _thread(problem, req.thread_id)
    side = req.thread_id != MAIN_THREAD
    if side:
        system += "\n\n" + SIDE_THREAD_NOTE

    context = [f"PROBLEM {problem['label']}:\n{problem['statement']}"]
    approach = problem.get("approach", "").strip()
    context.append(f"THE STUDENT'S APPROACH NOTES:\n{approach or '(nothing written yet)'}")
    if side:
        main = _thread(problem, MAIN_THREAD)
        recent = (main["messages"] if main else [])[-MAX_MAIN_CONTEXT:]
        if recent:
            lines = "\n\n".join(f"{m['role'].upper()}: {m['text']}" for m in recent)
            context.append(f"RECENT MAIN CONVERSATION (for background):\n{lines}")
        quote = (thread["quote"] if thread else req.quote).strip()
        if quote:
            context.append(f"THE STUDENT IS ASKING ABOUT THIS PASSAGE:\n{quote}")

    text = "\n\n".join(context)
    content: Any = text
    if figure_pages:
        content = [{"type": "text", "text": text + "\n\nThe page(s) with the problem's figure:"}]
        content += [_image_part(p) for p in figure_pages]
    history = thread["messages"][-MAX_HISTORY:] if thread else []
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": content},
        *_chat_turns(history),
        {"role": "user", "content": req.message.strip()},
    ]


# --------------------------------------------------------------------------- #
# Routes
# --------------------------------------------------------------------------- #
@router.get("")
def list_homework(owners: List[str] = Owners):
    return [_summary(d) for d in store.list_for(owners)]


@router.put("/order")
def order_homework(body: HomeworkOrder, owners: List[str] = Owners):
    store.reorder(body.ids, owners)
    return {"ok": True}


@router.post("")
def create_homework(file: UploadFile = File(...), title: str = Form(""), owners: List[str] = Owners):
    data = file.file.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail=f"File too large (max {MAX_FILE_BYTES // (1024 * 1024)} MB).")
    filename = os.path.basename(file.filename or "homework.pdf")
    images, texts = render_document(data, filename)

    resp = create_chat_completion(
        model=MODEL,
        messages=build_split_messages(images, texts),
        response_format={"type": "json_object"},
        timeout=240.0,
    )
    try:
        parsed = parse_json_with_latex(resp.choices[0].message.content or "")
    except ValueError as exc:  # includes JSONDecodeError
        raise HTTPException(status_code=502, detail="Could not read the problems from this file. Try again.") from exc
    problems = normalize_problems(parsed, len(images))
    if not problems:
        raise HTTPException(status_code=422, detail="No problems were found in this file.")

    name = title.strip() or str(parsed.get("title") or "").strip() or os.path.splitext(filename)[0]
    doc = store.create(
        {
            "id": store.new_id(),
            "owner": owners[0],
            "title": name[:200],
            "filename": filename[:200],
            "page_count": len(images),
            "active_problem": problems[0]["id"],
            "problems": problems,
        },
        images,
    )
    return _public(doc)


@router.get("/{hid}")
def get_homework(hid: str, owners: List[str] = Owners):
    return _public(_load(hid, owners))


@router.patch("/{hid}")
def patch_homework(hid: str, body: HomeworkPatch, owners: List[str] = Owners):
    def change(doc: Dict[str, Any]) -> None:
        if body.title is not None and body.title.strip():
            doc["title"] = body.title.strip()
        if body.active_problem is not None:
            _problem(doc, body.active_problem)
            doc["active_problem"] = body.active_problem

    return _summary(_mutate(hid, owners, change))


@router.delete("/{hid}")
def delete_homework(hid: str, owners: List[str] = Owners):
    if not store.delete(hid, owners):
        raise _not_found()
    return {"ok": True}


@router.get("/{hid}/pages/{page}")
def get_page(hid: str, page: int, owners: List[str] = Owners):
    _load(hid, owners)
    jpeg = store.page_image(hid, page)
    if jpeg is None:
        raise HTTPException(status_code=404, detail="Page not found.")
    return Response(jpeg, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})


@router.post("/{hid}/problems")
def add_problem(hid: str, body: ProblemCreate, owners: List[str] = Owners):
    if not body.statement.strip():
        raise HTTPException(status_code=400, detail="The problem is empty.")
    problem = new_problem(body.label.strip(), body.statement.strip(), [], False)

    def change(doc: Dict[str, Any]) -> None:
        if len(doc["problems"]) >= MAX_PROBLEMS:
            raise HTTPException(status_code=400, detail=f"A homework can hold at most {MAX_PROBLEMS} problems.")
        problem["label"] = problem["label"] or str(len(doc["problems"]) + 1)
        doc["problems"].append(problem)

    _mutate(hid, owners, change)
    return problem


@router.patch("/{hid}/problems/{pid}")
def patch_problem(hid: str, pid: str, body: ProblemPatch, owners: List[str] = Owners):
    def change(doc: Dict[str, Any]) -> None:
        problem = _problem(doc, pid)
        if body.label is not None and body.label.strip():
            problem["label"] = body.label.strip()
        if body.statement is not None and body.statement.strip():
            problem["statement"] = body.statement.strip()
        if body.approach is not None:
            problem["approach"] = body.approach
        if body.status is not None:
            problem["status"] = body.status

    doc = _mutate(hid, owners, change)
    return {k: v for k, v in _problem(doc, pid).items() if k != "threads"}


@router.delete("/{hid}/problems/{pid}")
def delete_problem(hid: str, pid: str, owners: List[str] = Owners):
    def change(doc: Dict[str, Any]) -> None:
        _problem(doc, pid)
        if len(doc["problems"]) == 1:
            raise HTTPException(status_code=400, detail="A homework needs at least one problem.")
        doc["problems"] = [p for p in doc["problems"] if p["id"] != pid]
        if doc.get("active_problem") == pid:
            doc["active_problem"] = doc["problems"][0]["id"]

    _mutate(hid, owners, change)
    return {"ok": True}


@router.post("/{hid}/problems/{pid}/ask")
def ask(hid: str, pid: str, body: AskRequest, owners: List[str] = Owners):
    question = body.message.strip()
    if not question:
        raise HTTPException(status_code=400, detail="Type a question first.")
    problem = _problem(_load(hid, owners), pid)
    if _thread(problem, body.thread_id) is None and len(problem["threads"]) >= MAX_THREADS:
        raise HTTPException(status_code=400, detail="Too many side questions on this problem. Delete one first.")

    figures: List[bytes] = []
    if problem.get("has_figure"):
        pages = [store.page_image(hid, n) for n in problem["pages"][:MAX_FIGURE_PAGES]]
        figures = [p for p in pages if p]
    resp = create_chat_completion(
        model=MODEL, messages=build_tutor_messages(problem, body, figures), timeout=120.0
    )
    reply = (resp.choices[0].message.content or "").strip()
    if not reply:
        raise HTTPException(status_code=502, detail="The tutor returned an empty reply. Try again.")

    at = store.now_iso()
    added = [{"role": "student", "text": question, "at": at}, {"role": "tutor", "text": reply, "at": at}]

    def change(doc: Dict[str, Any]) -> None:
        current = _problem(doc, pid)
        thread = _thread(current, body.thread_id)
        if thread is None:
            thread = {"id": body.thread_id, "quote": body.quote.strip(), "messages": []}
            current["threads"].append(thread)
        thread["messages"].extend(added)
        if current["status"] == "todo":
            current["status"] = "in_progress"

    doc = _mutate(hid, owners, change)
    return {"messages": added, "status": _problem(doc, pid)["status"]}


@router.delete("/{hid}/problems/{pid}/threads/{tid}")
def delete_thread(hid: str, pid: str, tid: str, owners: List[str] = Owners):
    if tid == MAIN_THREAD:
        raise HTTPException(status_code=400, detail="The main conversation cannot be deleted.")

    def change(doc: Dict[str, Any]) -> None:
        problem = _problem(doc, pid)
        problem["threads"] = [t for t in problem["threads"] if t["id"] != tid]

    _mutate(hid, owners, change)
    return {"ok": True}
