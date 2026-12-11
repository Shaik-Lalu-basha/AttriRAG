import os
import re
import sqlite3
from pathlib import Path
from typing import Optional

import httpx
import pdfplumber
from dotenv import load_dotenv
from docx import Document
from fastapi import FastAPI, File, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
UPLOAD_DIR = DATA_DIR / "uploads"
DB_PATH = DATA_DIR / "attrirag.db"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
load_dotenv(ROOT / ".env")

app = FastAPI(title="AttriRAG API", version="1.0")
allowed_origins = [
    origin.strip()
    for origin in os.getenv("CORS_ORIGINS", "*").split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"] if "*" in allowed_origins else allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def db():
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def initialize_database():
    with db() as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS sources (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                mime_type TEXT,
                size_bytes INTEGER,
                page_count INTEGER,
                text TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS conversations (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                conversation_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                citations TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            """
        )


initialize_database()


def extract_text(file_path: Path, mime_type: str) -> tuple[str, Optional[int]]:
    suffix = file_path.suffix.lower()
    if suffix == ".pdf":
        text_parts = []
        page_count = 0
        with pdfplumber.open(file_path) as document:
            page_count = len(document.pages)
            for page in document.pages:
                text_parts.append(page.extract_text() or "")
        return "\n".join(text_parts).strip(), page_count
    if suffix == ".docx":
        document = Document(file_path)
        return "\n".join(
            paragraph.text for paragraph in document.paragraphs if paragraph.text.strip()
        ).strip(), None
    if suffix in {".txt", ".md", ".csv"}:
        return file_path.read_text(encoding="utf-8", errors="replace").strip(), None
    return "", None


def tokenize(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


def split_passages(text: str) -> list[str]:
    normalized = re.sub(r"\s+", " ", text).strip()
    if not normalized:
        return []
    passages = re.split(r"(?<=[.!?])\s+", normalized)
    if len(passages) == 1:
        passages = [normalized[index:index + 900] for index in range(0, len(normalized), 750)]
    return [passage.strip() for passage in passages if len(passage.strip()) >= 20]


def lexical_rank(question: str, text: str) -> list[tuple[float, str]]:
    stopwords = {
        "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has", "in",
        "is", "it", "of", "on", "or", "that", "the", "to", "was", "what", "which",
        "with", "about", "tell", "give", "please",
    }
    question_terms = [term for term in tokenize(question) if term not in stopwords]
    ranked = []
    for passage in split_passages(text):
        passage_terms = set(tokenize(passage))
        exact = 12 if question.lower().strip() in passage.lower() else 0
        overlap = sum(2 for term in question_terms if term in passage_terms)
        coverage = overlap / max(len(question_terms), 1)
        score = exact + overlap + coverage * 5
        if score > 0:
            ranked.append((score, passage))
    return sorted(ranked, reverse=True)[:8]


async def optional_llm_answer(question: str, passages: list[dict]) -> Optional[str]:
    api_key = os.getenv("LLM_API_KEY")
    api_url = os.getenv("LLM_API_URL")
    model = os.getenv("LLM_MODEL", "gpt-4o-mini")
    if not api_key or not api_url:
        return None
    context = "\n\n".join(
        f"[Source: {passage['source']}]\n{passage['text']}" for passage in passages
    )
    prompt = (
        "Answer the question only using the provided document excerpts. "
        "Be complete and precise. If a fact is not supported, say it is not stated. "
        "Organize the answer clearly and preserve important numbers and names.\n\n"
        f"Question: {question}\n\nExcerpts:\n{context}"
    )
    try:
        async with httpx.AsyncClient(timeout=45) as client:
            response = await client.post(
                api_url,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json={"model": model, "messages": [{"role": "user", "content": prompt}]},
            )
            response.raise_for_status()
            data = response.json()
            return data["choices"][0]["message"]["content"]
    except Exception:
        return None


class Question(BaseModel):
    question: str
    conversation_id: Optional[str] = None


@app.get("/api")
def api_root():
    return RedirectResponse(url="/docs")


@app.get("/api/docs")
def api_docs_alias():
    return RedirectResponse(url="/docs")


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "service": "AttriRAG",
        "llm_configured": bool(os.getenv("LLM_API_KEY") and os.getenv("LLM_API_URL")),
        "provider": os.getenv("LLM_PROVIDER", "Local grounded retrieval"),
        "model": os.getenv("LLM_MODEL", "gpt-4o-mini"),
    }


@app.get("/api/sources")
def list_sources():
    with db() as connection:
        rows = connection.execute(
            "SELECT id, name, mime_type, size_bytes, page_count, text, created_at FROM sources ORDER BY created_at DESC"
        ).fetchall()
    return [
        {
            "id": row["id"],
            "name": row["name"],
            "mime_type": row["mime_type"],
            "size_bytes": row["size_bytes"],
            "page_count": row["page_count"],
            "meta": f"{row['name'].rsplit('.', 1)[-1].upper()} · {row['size_bytes']} bytes · {len(row['text']):,} chars",
            "char_count": len(row["text"]),
        }
        for row in rows
    ]


@app.post("/api/upload")
async def upload_sources(files: list[UploadFile] = File(...)):
    uploaded = []
    for upload in files:
        suffix = Path(upload.filename or "").suffix.lower()
        if suffix not in {".pdf", ".docx", ".txt", ".md", ".csv"}:
            continue
        file_path = UPLOAD_DIR / upload.filename
        content = await upload.read()
        file_path.write_bytes(content)
        text, page_count = extract_text(file_path, upload.content_type or "")
        with db() as connection:
            connection.execute(
                """
                INSERT INTO sources (name, mime_type, size_bytes, page_count, text)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(name) DO UPDATE SET
                    mime_type=excluded.mime_type,
                    size_bytes=excluded.size_bytes,
                    page_count=excluded.page_count,
                    text=excluded.text
                """,
                (upload.filename, upload.content_type, len(content), page_count, text),
            )
        uploaded.append({
            "name": upload.filename,
            "page_count": page_count,
            "char_count": len(text),
        })
    return {"uploaded": uploaded, "count": len(uploaded)}


@app.delete("/api/sources/{source_id}")
def delete_source(source_id: int):
    with db() as connection:
        row = connection.execute("SELECT name FROM sources WHERE id=?", (source_id,)).fetchone()
        if not row:
            return {"deleted": False}
        connection.execute("DELETE FROM sources WHERE id=?", (source_id,))
    file_path = UPLOAD_DIR / row["name"]
    if file_path.exists():
        file_path.unlink()
    return {"deleted": True}


@app.post("/api/ask")
async def ask_question(payload: Question):
    question = payload.question.strip()
    if not question:
        return {"answer": "Please enter a question.", "citations": [], "evidence": []}

    with db() as connection:
        rows = connection.execute("SELECT name, text FROM sources").fetchall()

    ranked_passages = []
    for row in rows:
        for score, passage in lexical_rank(question, row["text"]):
            ranked_passages.append({"source": row["name"], "text": passage, "score": score})
    ranked_passages.sort(key=lambda item: item["score"], reverse=True)
    evidence = ranked_passages[:8]

    if not evidence:
        answer = "No matching passage was found in the uploaded document text. Try a specific term, name, date, number, or section heading."
    else:
        llm_answer = await optional_llm_answer(question, evidence)
        if llm_answer:
            answer = llm_answer
        else:
            distinctive = []
            for item in evidence:
                passage = re.sub(r"\s+", " ", item["text"]).strip()
                if passage not in distinctive:
                    distinctive.append(passage)
            answer = "Based on the uploaded document:\n\n" + "\n\n".join(
                f"{index + 1}. {passage}" for index, passage in enumerate(distinctive[:5])
            )

    citations = list(dict.fromkeys(item["source"] for item in evidence))
    return {"answer": answer, "citations": citations, "evidence": evidence}


FRONTEND_DIR = ROOT.parent / "dist"
if FRONTEND_DIR.is_dir():
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
