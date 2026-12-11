"""Build the ELEN E4810 course (Jajamovich, *Digital Signal Processing*) from its lecture
slides. Like IEOR 4709 there is no textbook: the after-class slide decks
(lecture_NN_afterTheClass.pdf, the material covered in class) are merged into one book.pdf.

Run from backend/, pointing at the folder that holds the downloaded decks:

  python -m book_pipeline.elen4810 <slides dir>   writes data/books/elen4810/book.pdf and outline.json

Page numbers in the outline are pages of the merged PDF (pdf_page_offset 0). The outline is one
entry per lecture with no sections, so opening a lecture shows all of its slides. A lecture is
named after the top-level topics in its deck's bookmarks ("2 Discrete-Time Fourier Transform, ...").
"""

from __future__ import annotations

import json
import os
import re
import sys
from typing import Dict, List

import pymupdf

BOOK_ID = "elen4810"
HERE = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(os.path.dirname(HERE), "data", "books", BOOK_ID)

FILE_RE = re.compile(r"^lecture_(\d+)_afterTheClass\.pdf$", re.I)
# Bookmarks carry the textbook's section numbers ("2.1 Discrete-Time Signals", "8.3–8.5 From DFS
# to DFT"); the outline drops them, along with bookmarks that name no topic of their own.
SECTION_NUMBER = re.compile(r"^\d+(\.\d+)*(\s*[–-]\s*\d+(\.\d+)*)?\s+")
NOT_A_TOPIC = re.compile(r"^introduction$|,\s*continued$", re.I)


def lecture_files(src_dir: str) -> List[tuple]:
    found = []
    for name in os.listdir(src_dir):
        m = FILE_RE.match(name)
        if m:
            found.append((int(m.group(1)), name))
    found.sort()
    numbers = [n for n, _ in found]
    if numbers != list(range(1, len(numbers) + 1)):
        raise SystemExit(f"expected lecture_01 .. lecture_{len(numbers):02d} with no gaps, found {numbers}")
    return found


def lecture_title(doc) -> str:
    topics: List[str] = []
    for level, title, _page in doc.get_toc():
        if level != 1:
            continue
        t = SECTION_NUMBER.sub("", title).strip()
        if t and not NOT_A_TOPIC.search(t) and t not in topics:
            topics.append(t)
    return ", ".join(topics)


def build(src_dir: str) -> Dict[str, Dict]:
    merged = pymupdf.open()
    outline: Dict[str, Dict] = {}
    for n, name in lecture_files(src_dir):
        first = merged.page_count + 1
        with pymupdf.open(os.path.join(src_dir, name)) as doc:
            title = lecture_title(doc) or f"Lecture {n}"
            merged.insert_pdf(doc)
        outline[f"{n} {title}"] = {"_range": {"start": first, "end": merged.page_count}}

    os.makedirs(OUT_DIR, exist_ok=True)
    merged.save(os.path.join(OUT_DIR, "book.pdf"), garbage=3, deflate=True)
    merged.close()
    with open(os.path.join(OUT_DIR, "outline.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(outline, f, ensure_ascii=False, indent=2)
        f.write("\n")
    return outline


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("usage: python -m book_pipeline.elen4810 <slides dir>")
    o = build(sys.argv[1])
    for lecture, body in o.items():
        print(lecture, body["_range"])
    sys.exit(0)
