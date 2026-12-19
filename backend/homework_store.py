"""Homework persistence: one document per uploaded assignment, page images stored beside it.

Same shape as grade_store: MongoDB when connected, files under data/homework/ otherwise.

Every write goes through mutate(), which re-reads the document and applies a small change to it.
A tutor reply takes many seconds, and the student keeps editing their approach (or moves to
another problem) meanwhile, so writing back a copy read before the model call would lose work.
"""

from __future__ import annotations

import json
import os
import re
import threading
import uuid
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Sequence

import database

HOMEWORK_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "homework")

_ID_RE = re.compile(r"^[0-9a-f]{32}$")
_MUTATE_RETRIES = 8
_file_lock = threading.Lock()


class WriteConflict(RuntimeError):
    """The document kept changing under us; the caller should ask the user to retry."""


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id() -> str:
    return uuid.uuid4().hex


def _doc_path(hid: str) -> str:
    return os.path.join(HOMEWORK_DIR, f"{hid}.json")


def _page_path(hid: str, page: int) -> str:
    return os.path.join(HOMEWORK_DIR, f"{hid}_p{int(page)}.jpg")


def _read_file(hid: str) -> Optional[Dict[str, Any]]:
    try:
        with open(_doc_path(hid), encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return None


def _write_file(doc: Dict[str, Any]) -> None:
    os.makedirs(HOMEWORK_DIR, exist_ok=True)
    path = _doc_path(doc["id"])
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def create(doc: Dict[str, Any], pages: Sequence[bytes]) -> Dict[str, Any]:
    """Store a new homework and its page JPEGs (page numbers start at 1)."""
    hid = doc["id"]
    doc = {**doc, "rev": 0, "created_at": now_iso()}
    doc["updated_at"] = doc["created_at"]
    col, page_col = database.homework(), database.homework_pages()
    if col is not None and page_col is not None:
        # One document per page: a whole assignment could pass MongoDB's 16 MB document limit.
        page_col.insert_many(
            [{"_id": f"{hid}:{n}", "homework_id": hid, "jpeg": data} for n, data in enumerate(pages, 1)]
        )
        col.insert_one({"_id": hid, **doc})
        return doc
    os.makedirs(HOMEWORK_DIR, exist_ok=True)
    for n, data in enumerate(pages, 1):
        with open(_page_path(hid, n), "wb") as f:
            f.write(data)
    with _file_lock:
        _write_file(doc)
    return doc


def _get_unlocked(hid: str, owners: Sequence[str]) -> Optional[Dict[str, Any]]:
    if not _ID_RE.match(hid or ""):
        return None
    col = database.homework()
    if col is not None:
        return col.find_one({"_id": hid, "owner": {"$in": list(owners)}}, {"_id": 0})
    doc = _read_file(hid)
    return doc if doc and doc.get("owner") in owners else None


def get(hid: str, owners: Sequence[str]) -> Optional[Dict[str, Any]]:
    if database.homework() is not None:
        return _get_unlocked(hid, owners)
    # Windows refuses to replace a file that is open, so file reads take the writers' lock.
    with _file_lock:
        return _get_unlocked(hid, owners)


def list_for(owners: Sequence[str]) -> List[Dict[str, Any]]:
    """All of these owners' homework: in the student's own order, after any they have not placed yet
    (most recently touched first)."""
    col = database.homework()
    if col is not None:
        # The list only needs titles and progress; leave out the conversations.
        docs = list(col.find({"owner": {"$in": list(owners)}}, {"_id": 0, "problems.threads": 0}))
    else:
        with _file_lock:
            names = os.listdir(HOMEWORK_DIR) if os.path.isdir(HOMEWORK_DIR) else []
            found = [_read_file(n[:-5]) for n in names if n.endswith(".json")]
        docs = [d for d in found if d and d.get("owner") in owners]
    docs.sort(key=lambda d: d.get("updated_at") or "", reverse=True)
    return sorted(docs, key=lambda d: d.get("position", -1))


def reorder(ids: Sequence[str], owners: Sequence[str]) -> None:
    """Remember the order of these homeworks. Ids that aren't these owners' are skipped.

    Moving a card is not working on it, so updated_at stays.
    """
    col = database.homework()
    for position, hid in enumerate(ids):
        if col is not None:
            # The new rev makes a mutate() in progress start over, or it would put the old position back.
            col.update_one(
                {"_id": hid, "owner": {"$in": list(owners)}}, {"$set": {"position": position}, "$inc": {"rev": 1}}
            )
            continue
        with _file_lock:
            doc = _get_unlocked(hid, owners)
            if doc is not None:
                _write_file({**doc, "position": position})


def mutate(
    hid: str, owners: Sequence[str], change: Callable[[Dict[str, Any]], None]
) -> Optional[Dict[str, Any]]:
    """Apply `change` to the current document and save it. None if it isn't there.

    `change` may run more than once (on a write conflict), so it must only touch the document.
    """
    col = database.homework()
    if col is None:
        with _file_lock:
            doc = _get_unlocked(hid, owners)
            if doc is None:
                return None
            change(doc)
            doc["updated_at"] = now_iso()
            _write_file(doc)
            return doc
    for _ in range(_MUTATE_RETRIES):
        doc = _get_unlocked(hid, owners)
        if doc is None:
            return None
        rev = doc.get("rev", 0)
        change(doc)
        doc["rev"] = rev + 1
        doc["updated_at"] = now_iso()
        if col.replace_one({"_id": hid, "rev": rev}, doc).matched_count:
            return doc
    raise WriteConflict(hid)


def delete(hid: str, owners: Sequence[str]) -> bool:
    if get(hid, owners) is None:
        return False
    col, page_col = database.homework(), database.homework_pages()
    if col is not None and page_col is not None:
        col.delete_one({"_id": hid})
        page_col.delete_many({"homework_id": hid})
        return True
    with _file_lock:
        for name in os.listdir(HOMEWORK_DIR):
            if name == f"{hid}.json" or name.startswith(f"{hid}_p"):
                os.remove(os.path.join(HOMEWORK_DIR, name))
    return True


def page_image(hid: str, page: int) -> Optional[bytes]:
    """One page's JPEG. Callers must have checked ownership with get() first."""
    page_col = database.homework_pages()
    if page_col is not None:
        row = page_col.find_one({"_id": f"{hid}:{int(page)}"})
        return bytes(row["jpeg"]) if row else None
    try:
        with open(_page_path(hid, page), "rb") as f:
            return f.read()
    except OSError:
        return None
