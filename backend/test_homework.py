"""Tests for the homework workspace. The model is faked; storage uses a temp folder or fake Mongo.

Run from backend/: pytest test_homework.py
"""

import copy
import json
from types import SimpleNamespace

import fitz
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import database
import homework as hw
import homework_store as store

ME = {"X-Student-Id": "student_aaaa1111"}
OTHER = {"X-Student-Id": "student_bbbb2222"}

SPLIT = {
    "title": "Problem Set 3",
    "problems": [
        {"label": "1", "statement": "Compute $\\frac{1}{2}$.", "pages": [1], "has_figure": False},
        {"label": "2", "statement": "Read the graph.", "pages": [2, 99], "has_figure": True},
        {"label": "3", "statement": "   ", "pages": [2]},
    ],
}


class FakeCollection:
    """The few pymongo calls homework_store makes."""

    def __init__(self):
        self.docs = {}

    def insert_one(self, d):
        self.docs[d["_id"]] = copy.deepcopy(d)

    def insert_many(self, ds):
        for d in ds:
            self.insert_one(d)

    @staticmethod
    def _match(d, q):
        return all(d.get(k) in v["$in"] if isinstance(v, dict) else d.get(k) == v for k, v in q.items())

    def find(self, q, projection=None):
        out = [copy.deepcopy(d) for d in self.docs.values() if self._match(d, q)]
        for d in out:
            if projection and projection.get("_id") == 0:
                d.pop("_id")
        return out

    def find_one(self, q, projection=None):
        return next(iter(self.find(q, projection)), None)

    def replace_one(self, q, d):
        hit = self.find_one(q)
        if hit:
            self.docs[hit["_id"]] = {"_id": hit["_id"], **copy.deepcopy(d)}
        return SimpleNamespace(matched_count=1 if hit else 0)

    def update_one(self, q, change):
        hit = self.find_one(q)
        if hit:
            doc = self.docs[hit["_id"]]
            doc.update(change["$set"])
            for k, by in change["$inc"].items():
                doc[k] = doc.get(k, 0) + by

    def delete_one(self, q):
        self.delete_many(q)

    def delete_many(self, q):
        self.docs = {k: d for k, d in self.docs.items() if not self._match(d, q)}


@pytest.fixture(params=["files", "mongo"])
def env(request, monkeypatch, tmp_path):
    monkeypatch.setattr(store, "HOMEWORK_DIR", str(tmp_path / "hw"))
    docs, pages = (FakeCollection(), FakeCollection()) if request.param == "mongo" else (None, None)
    monkeypatch.setattr(database, "homework", lambda: docs)
    monkeypatch.setattr(database, "homework_pages", lambda: pages)
    monkeypatch.setattr(hw, "verify_token", lambda a: "me@x.edu" if a == "Bearer ok" else None)
    state = SimpleNamespace(calls=[], reply=json.dumps(SPLIT), during=None)

    def fake(**kwargs):
        state.calls.append(kwargs)
        if state.during:
            state.during()
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=state.reply))])

    monkeypatch.setattr(hw, "create_chat_completion", fake)
    app = FastAPI()
    app.include_router(hw.router)
    state.client = TestClient(app)
    return state


def make_pdf(pages=2):
    doc = fitz.open()
    for n in range(pages):
        doc.new_page().insert_text((72, 72), f"Problem {n + 1}")
    return doc.tobytes()


def upload(env, headers=ME, data=None, name="ps3.pdf"):
    files = {"file": (name, make_pdf() if data is None else data, "application/pdf")}
    return env.client.post("/api/homework", files=files, headers=headers)


def ask(env, h, message, headers=ME, problem=0, **extra):
    url = f"/api/homework/{h['id']}/problems/{h['problems'][problem]['id']}/ask"
    return env.client.post(url, json={"message": message, **extra}, headers=headers)


def fetch(env, h):
    return env.client.get(f"/api/homework/{h['id']}", headers=ME).json()


def test_upload_splits_into_problems_and_serves_pages(env):
    r = upload(env)
    assert r.status_code == 200, r.text
    h = r.json()
    assert h["title"] == "Problem Set 3" and h["page_count"] == 2
    assert [p["label"] for p in h["problems"]] == ["1", "2"]  # the blank one is dropped
    assert h["problems"][1]["pages"] == [2]  # page 99 does not exist
    assert h["active_problem"] == h["problems"][0]["id"]
    assert "owner" not in h and "rev" not in h
    sent = env.calls[0]["messages"][1]["content"]
    assert "Problem 1" in sent[0]["text"] and sent[1]["type"] == "image_url"
    page = env.client.get(f"/api/homework/{h['id']}/pages/2", headers=ME)
    assert page.headers["content-type"] == "image/jpeg" and page.content[:2] == b"\xff\xd8"
    assert env.client.get(f"/api/homework/{h['id']}/pages/3", headers=ME).status_code == 404


def test_upload_accepts_a_photo(env):
    png = fitz.open(stream=make_pdf(1), filetype="pdf")[0].get_pixmap().tobytes("png")
    r = upload(env, data=png, name="hw.png")
    assert r.status_code == 200 and r.json()["page_count"] == 1


def test_upload_rejects_bad_files_before_calling_the_model(env):
    assert upload(env, data=b"not a pdf").status_code == 400
    r = upload(env, data=make_pdf(hw.MAX_PAGES + 1))
    assert r.status_code == 400 and str(hw.MAX_PAGES) in r.json()["detail"]
    assert env.calls == []


def test_upload_reports_no_problems_and_bad_model_output(env):
    env.reply = '{"title": "", "problems": []}'
    assert upload(env).status_code == 422
    env.reply = "sorry"
    assert upload(env).status_code == 502
    assert env.client.get("/api/homework", headers=ME).json() == []


def test_homework_is_private_to_its_owner(env):
    h = upload(env).json()
    base = f"/api/homework/{h['id']}"
    pid = h["problems"][0]["id"]
    for method, path, body in [
        ("GET", "", None),
        ("DELETE", "", None),
        ("GET", "/pages/1", None),
        ("PATCH", "", {"title": "x"}),
        ("POST", "/problems", {"statement": "x"}),
        ("PATCH", f"/problems/{pid}", {"approach": "x"}),
        ("DELETE", f"/problems/{pid}", None),
        ("POST", f"/problems/{pid}/ask", {"message": "hi"}),
        ("DELETE", f"/problems/{pid}/threads/x", None),
    ]:
        assert env.client.request(method, base + path, json=body, headers=OTHER).status_code == 404, (method, path)
    assert env.client.get("/api/homework", headers=OTHER).json() == []
    assert env.client.get("/api/homework").status_code == 401


def test_order_is_kept_and_new_homework_goes_first(env):
    a, b, c = (upload(env).json()["id"] for _ in range(3))
    theirs = upload(env, headers=OTHER).json()["id"]

    def listed():
        return [h["id"] for h in env.client.get("/api/homework", headers=ME).json()]

    assert listed() == [c, b, a]
    before = env.client.get("/api/homework", headers=ME).json()
    r = env.client.put("/api/homework/order", json={"ids": [b, theirs, "../x", a, c]}, headers=ME)
    assert r.status_code == 200 and listed() == [b, a, c]
    after = env.client.get("/api/homework", headers=ME).json()
    assert {h["id"]: h["updated_at"] for h in after} == {h["id"]: h["updated_at"] for h in before}
    assert "position" not in env.client.get(f"/api/homework/{theirs}", headers=OTHER).json()
    env.client.patch(f"/api/homework/{c}", json={"title": "worked on"}, headers=ME)
    assert listed() == [b, a, c]  # working on one does not move it any more
    d = upload(env).json()["id"]
    assert listed() == [d, b, a, c]


def test_reordering_while_the_tutor_answers_keeps_both(env):
    a, b = upload(env).json(), upload(env).json()
    env.reply = "An answer"
    env.during = lambda: env.client.put("/api/homework/order", json={"ids": [a["id"], b["id"]]}, headers=ME)
    assert ask(env, a, "hi").status_code == 200
    assert [h["id"] for h in env.client.get("/api/homework", headers=ME).json()] == [a["id"], b["id"]]
    assert len(fetch(env, a)["problems"][0]["threads"][0]["messages"]) == 2


def test_an_email_sent_as_browser_id_does_not_open_that_account(env, monkeypatch):
    monkeypatch.setattr(hw, "verify_token", lambda a: "anonuser1" if a == "Bearer ok" else None)
    mine = upload(env, headers={"Authorization": "Bearer ok"}).json()
    assert env.client.get(f"/api/homework/{mine['id']}", headers={"X-Student-Id": "anonuser1"}).status_code == 404


def test_signing_in_keeps_earlier_guest_homework(env):
    h = upload(env).json()
    both = {**ME, "Authorization": "Bearer ok"}
    assert [x["id"] for x in env.client.get("/api/homework", headers=both).json()] == [h["id"]]


def test_main_and_side_threads_stay_separate_and_persist(env):
    h = upload(env).json()
    env.reply = "Use substitution."
    r = ask(env, h, "How do I start?")
    assert r.json()["status"] == "in_progress"
    assert [m["role"] for m in r.json()["messages"]] == ["student", "tutor"]

    env.reply = "It swaps a variable."
    ask(env, h, "What is that?", thread_id="side1", quote="substitution", locale="zh")
    sent = env.calls[-1]["messages"]
    assert "SIDE conversation" in sent[0]["content"] and "Simplified Chinese" in sent[0]["content"]
    assert "Use substitution." in sent[1]["content"]  # main conversation as background
    assert "ABOUT THIS PASSAGE:\nsubstitution" in sent[1]["content"]
    assert len(sent) == 3

    # The quote is remembered for later questions, and the main thread never sees the side one.
    ask(env, h, "Example?", thread_id="side1")
    assert "ABOUT THIS PASSAGE:\nsubstitution" in env.calls[-1]["messages"][1]["content"]
    ask(env, h, "Next?")
    assert "swaps a variable" not in json.dumps(env.calls[-1]["messages"])

    threads = fetch(env, h)["problems"][0]["threads"]
    assert [(t["id"], len(t["messages"])) for t in threads] == [("main", 4), ("side1", 4)]
    base = f"/api/homework/{h['id']}/problems/{h['problems'][0]['id']}/threads"
    assert env.client.delete(f"{base}/main", headers=ME).status_code == 400
    assert env.client.delete(f"{base}/side1", headers=ME).status_code == 200
    assert len(fetch(env, h)["problems"][0]["threads"]) == 1


def test_edits_made_while_the_tutor_is_replying_survive(env):
    h = upload(env).json()
    url = f"/api/homework/{h['id']}/problems/{h['problems'][0]['id']}"
    env.reply = "ok"
    env.during = lambda: env.client.patch(url, json={"approach": "my plan", "status": "done"}, headers=ME)
    assert ask(env, h, "check").json()["status"] == "done"
    p = fetch(env, h)["problems"][0]
    assert p["approach"] == "my plan" and len(p["threads"][0]["messages"]) == 2


def test_a_conflicting_mongo_write_is_retried_not_lost(env):
    col = database.homework()
    if col is None:
        pytest.skip("the file store holds a lock instead")
    h = upload(env).json()
    seen = []

    def change(doc):
        if not seen:  # someone else writes between our read and our write
            col.docs[h["id"]]["rev"] += 1
            col.docs[h["id"]]["title"] = "Renamed"
        seen.append(1)
        doc["problems"][0]["approach"] = "kept"

    doc = store.mutate(h["id"], ["student:student_aaaa1111"], change)
    assert len(seen) == 2 and (doc["title"], doc["problems"][0]["approach"]) == ("Renamed", "kept")


def test_approach_and_figure_reach_the_tutor(env):
    h = upload(env).json()
    url = f"/api/homework/{h['id']}/problems/{h['problems'][1]['id']}"
    env.client.patch(url, json={"approach": "slope is 2"}, headers=ME)
    ask(env, h, "Right?", problem=1)
    content = env.calls[-1]["messages"][1]["content"]
    assert "slope is 2" in content[0]["text"] and content[1]["type"] == "image_url"


def test_edit_add_remove_problems_and_progress(env):
    h = upload(env).json()
    base = f"/api/homework/{h['id']}"
    first, second = (p["id"] for p in h["problems"])
    r = env.client.patch(f"{base}/problems/{first}", json={"statement": "Fixed", "status": "done"}, headers=ME)
    assert r.json()["statement"] == "Fixed"
    assert env.client.patch(f"{base}/problems/{first}", json={"status": "nope"}, headers=ME).status_code == 422
    added = env.client.post(f"{base}/problems", json={"statement": "Extra"}, headers=ME).json()
    assert added["label"] == "3"
    env.client.patch(base, json={"title": "HW 3", "active_problem": added["id"]}, headers=ME)
    row = env.client.get("/api/homework", headers=ME).json()[0]
    assert (row["title"], row["done"], row["total"]) == ("HW 3", 1, 3)

    assert env.client.delete(f"{base}/problems/{added['id']}", headers=ME).status_code == 200
    assert fetch(env, h)["active_problem"] == first
    env.client.delete(f"{base}/problems/{second}", headers=ME)
    assert env.client.delete(f"{base}/problems/{first}", headers=ME).status_code == 400

    assert env.client.delete(base, headers=ME).status_code == 200
    assert env.client.get(base, headers=ME).status_code == 404
    assert store.page_image(h["id"], 1) is None


def test_under_escaped_latex_survives():
    raw = r'{"problems": [{"statement": "\frac{1}{2} \\beta \theta \sum \rho \text{a}\nnext"}]}'
    p = hw.normalize_problems(hw.parse_json_with_latex(raw), 1)[0]
    assert p["statement"] == "\\frac{1}{2} \\beta \\theta \\sum \\rho \\text{a}\nnext"
    assert p["label"] == "1"


def test_stability_script_flags_disagreeing_runs():
    from scripts.homework_stability import compare

    def run(*statements, pages=(1,)):
        return [hw.new_problem(str(i), s, list(pages), False) for i, s in enumerate(statements, 1)]

    good = run("Find $X[k]$.\n\n(a) Even part.\n\n(b) Odd part.", "Second")
    assert compare([good, run("Find $X[k]$.\n(a) Even part.\n(b) Odd part.", "Second")], 2) == []
    assert any("expected 3" in i for i in compare([good], 3))
    assert any("labels" in i for i in compare([good, run("Find")], None))
    assert any("sub-parts" in i for i in compare([good, run("Find $X[k]$.\n\n(a) Even part. Odd part.", "Second")], 2))
    assert any("unbalanced" in i for i in compare([run("Find $X[k].")], 1))
