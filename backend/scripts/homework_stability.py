"""Check how steadily the real model splits and tutors an assignment.

Needs OPENAI_API_KEY (backend/.env). Splits the file several times and compares the runs, then
asks the tutor one opening question per problem. Nothing is stored; the report is Markdown.

    python backend/scripts/homework_stability.py hw6.pdf --runs 3 --expect 4 --out report.md
"""

from __future__ import annotations

import argparse
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Dict, List

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import homework as hw  # noqa: E402
from deps import create_chat_completion  # noqa: E402

QUESTION = "How do I start part (a)?"


def split_once(images: List[bytes], texts: List[str]) -> List[Dict[str, Any]]:
    resp = create_chat_completion(
        model=hw.MODEL,
        messages=hw.build_split_messages(images, texts),
        response_format={"type": "json_object"},
        timeout=240.0,
    )
    return hw.normalize_problems(hw.parse_json_with_latex(resp.choices[0].message.content or ""), len(images))


def parts(statement: str) -> List[str]:
    """The sub-part letters that start a line: "(a)", "**(b)**", "- (c)"."""
    return re.findall(r"^[\s*\-]*\(([a-z])\)", statement, flags=re.M)


def similarity(a: str, b: str) -> float:
    """1.0 means the same text, ignoring spacing."""
    strip = lambda s: re.sub(r"\s+", "", s)  # noqa: E731
    return SequenceMatcher(None, strip(a), strip(b), autojunk=False).ratio()


def compare(runs: List[List[Dict[str, Any]]], expect: int | None) -> List[str]:
    """Everything the runs disagree on, or that looks wrong; empty when they are steady."""
    issues: List[str] = []
    first = runs[0]
    for n, run in enumerate(runs, 1):
        if expect is not None and len(run) != expect:
            issues.append(f"run {n}: {len(run)} problems, expected {expect}")
        for p in run:
            if p["statement"].count("$") % 2:
                issues.append(f"run {n}, problem {p['label']}: unbalanced $ (math will not render)")
        if n == 1:
            continue
        labels = [p["label"] for p in run]
        if labels != [p["label"] for p in first]:
            issues.append(f"run {n}: labels {labels} differ from run 1")
            continue
        for a, b in zip(first, run):
            for field in ("pages", "has_figure"):
                if a[field] != b[field]:
                    issues.append(f"run {n}, problem {a['label']}: {field} {b[field]}, run 1 had {a[field]}")
            if parts(a["statement"]) != parts(b["statement"]):
                issues.append(f"run {n}, problem {a['label']}: sub-parts {parts(b['statement'])} vs {parts(a['statement'])}")
            score = similarity(a["statement"], b["statement"])
            if score < 0.9:
                issues.append(f"run {n}, problem {a['label']}: text only {score:.0%} the same as run 1")
    return issues


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("file", type=Path)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--expect", type=int, help="how many problems the file really has")
    ap.add_argument("--locale", default="en")
    ap.add_argument("--out", type=Path, help="write the report here instead of printing it")
    args = ap.parse_args()

    images, texts = hw.render_document(args.file.read_bytes(), args.file.name)
    with ThreadPoolExecutor(3) as pool:
        runs = list(pool.map(lambda _: split_once(images, texts), range(max(1, args.runs))))
        issues = compare(runs, args.expect)

        def tutor(problem: Dict[str, Any]) -> str:
            req = hw.AskRequest(message=QUESTION, locale=args.locale)
            figures = [images[n - 1] for n in problem["pages"][: hw.MAX_FIGURE_PAGES]] if problem["has_figure"] else []
            resp = create_chat_completion(
                model=hw.MODEL, messages=hw.build_tutor_messages(problem, req, figures), timeout=120.0
            )
            return (resp.choices[0].message.content or "").strip()

        replies = list(pool.map(tutor, runs[0]))

    lines = [f"# {args.file.name}: {len(runs)} splits with {hw.MODEL}", ""]
    lines += [f"- {i}" for i in issues] or ["No differences between runs."]
    for p, reply in zip(runs[0], replies):
        lines += ["", f"## Problem {p['label']} (pages {p['pages']}, figure: {p['has_figure']})", "", p["statement"]]
        lines += ["", f"**Asked:** {QUESTION}", "", reply]
    report = "\n".join(lines) + "\n"
    if args.out:
        args.out.write_text(report, encoding="utf-8")
        print(f"{len(issues)} issue(s); report in {args.out}")
    else:
        sys.stdout.reconfigure(encoding="utf-8")
        print(report)
    return 1 if issues else 0


if __name__ == "__main__":
    raise SystemExit(main())
