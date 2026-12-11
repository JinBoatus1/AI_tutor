# Builtin books

Each builtin course lives in `backend/data/books/<id>/`:

| file | committed | contents |
|---|---|---|
| `meta.json` | yes | id, labels, `pdf_page_offset`, practice anchor; for privately stored books a `pdf_source` |
| `outline.json` | yes | chapter and section titles with printed page ranges (the FOCS shape) |
| `book.pdf` | FOCS only | Lathi's PDF is copyrighted and this repository is public, so it is fetched instead |
| `.build/` | never | build reports |

## Privately stored PDFs

`meta.json` → `pdf_source` pins the exact file: repo, path, commit and SHA-256. To fetch it, use a
fine-grained GitHub token with **Contents: Read-only** on that one repository:

    cd backend
    BOOKS_FETCH_TOKEN="$(cat ~/.config/ai-tutor/books_token)" .venv/bin/python scripts/fetch_private_books.py

Without the token, the script skips the book. The app still starts, and that book shows no pages.

### Render

- Environment: set `BOOKS_FETCH_TOKEN` to that token.
- Build Command (Root Directory `backend`):
  `pip install -r requirements.txt && python scripts/fetch_private_books.py --required`
- If Root Directory is empty (repo root), use
  `pip install -r backend/requirements.txt && python backend/scripts/fetch_private_books.py --required`.

`--required` fails the build when the token is missing or the download does not match its SHA-256.
A failed build never goes live, so a deploy can never ship without its book.

## Lathi (*Linear Systems and Signals*, 3rd ed.)

The PDF has a text layer, so nothing is split, OCR'd or sent to a model. From `backend/`:

    .venv/bin/python -m book_pipeline.lathi outline   # bookmarks + printed CONTENTS -> .build/outline.json, outline_review.md
    # a human checks outline_review.md against the printed CONTENTS (PDF pages 7-16), then:
    cp data/books/lathi/.build/outline.json data/books/lathi/outline.json
    .venv/bin/python -m book_pipeline.lathi verify    # page convention + every section start, through the runtime

### To publish a new PDF

1. Commit it to the private repository.
2. Update `pdf_source.ref`, `sha256` and `bytes` in `lathi/meta.json`.

## IEOR E4709 (Capponi lecture notes)

No textbook: the course is the 27 lecture PDFs plus the course intro in
`Capponi_tutor_demo/IEOR4709_Lecture_Notes/`, merged into one `book.pdf` (`pdf_page_offset` 0). The outline is
the 27 lectures with no sections, so opening a lecture shows all its pages; the intro is part of
lecture 1. From `backend/`:

    python -m book_pipeline.ieor4709    # writes data/books/ieor4709/book.pdf and outline.json
    cd ../frontend && npm run sync-focs  # copies the outline into src/data/ieor4709Tree.json

## ELEN E4810 (Jajamovich DSP slides)

No textbook: the course is the after-class slide decks (`lecture_NN_afterTheClass.pdf`, the
material covered in class) merged into one `book.pdf` (`pdf_page_offset` 0). The decks are not
committed; download them from the course Drive into one folder. The outline is one entry per
lecture, named after the top-level bookmarks of its deck. From `backend/`:

    python -m book_pipeline.elen4810 <slides dir>   # writes data/books/elen4810/book.pdf and outline.json
    cd ../frontend && npm run sync-focs              # copies the outline into src/data/elen4810Tree.json
