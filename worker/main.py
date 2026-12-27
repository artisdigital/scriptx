from __future__ import annotations

import hashlib
import os
import shutil
import tempfile
from pathlib import Path

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from extractor import canonicalize_url, extract_audio_with_ytdlp
from models import ExtractUrlRequest, ExtractionResponse, MediaMetadata
from transcriber import transcribe_audio_with_groq

load_dotenv()

ALLOWED_EXTENSIONS = {".mp3", ".mp4", ".wav", ".m4a", ".webm", ".mov"}
MAX_UPLOAD_BYTES = int(os.getenv("MAX_UPLOAD_MB", "50")) * 1024 * 1024

app = FastAPI(
    title="ScriptX Audio & Transcription Worker",
    version="2.0.0",
    description="Decoupled yt-dlp + curl_cffi + ffmpeg short-form audio extractor and Groq Whisper worker.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


def verify_worker_secret(x_worker_secret: str | None = Header(default=None)) -> None:
    expected = os.getenv("WORKER_SHARED_SECRET", "").strip()
    if expected and x_worker_secret != expected:
        raise HTTPException(status_code=401, detail="Invalid worker secret.")


@app.get("/health")
async def health() -> dict[str, object]:
    try:
        import yt_dlp
        yt_dlp_version = yt_dlp.version.__version__
    except Exception:
        yt_dlp_version = None

    try:
        import curl_cffi  # noqa: F401
        curl_cffi_available = True
    except Exception:
        curl_cffi_available = False

    return {
        "status": "ok" if (yt_dlp_version and os.getenv("GROQ_API_KEY", "").strip()) else "degraded",
        "yt_dlp_version": yt_dlp_version,
        "ffmpeg_available": shutil.which("ffmpeg") is not None,
        "curl_cffi_available": curl_cffi_available,
        "groq_key_configured": bool(os.getenv("GROQ_API_KEY", "").strip()),
    }


@app.post("/extract", response_model=ExtractionResponse, dependencies=[Depends(verify_worker_secret)])
async def extract_from_url(payload: ExtractUrlRequest) -> ExtractionResponse:
    raw_url = str(payload.url)
    try:
        canonicalize_url(raw_url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    temp_dir: Path | None = None
    try:
        metadata, audio_path, temp_dir = extract_audio_with_ytdlp(raw_url)
        if not payload.transcribe:
            return ExtractionResponse(
                metadata=metadata,
                language=payload.language or "en",
                full_text="",
                words=[],
                segments=[],
                mode="live",
            )
        lang, full_text, words, segments = await transcribe_audio_with_groq(
            audio_path, language=payload.language
        )
        return ExtractionResponse(
            metadata=metadata,
            language=lang,
            full_text=full_text,
            words=words,
            segments=segments,
            mode="live",
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Audio extraction/transcription failed: {exc}") from exc
    finally:
        if temp_dir and temp_dir.exists():
            shutil.rmtree(temp_dir, ignore_errors=True)


@app.post("/upload", response_model=ExtractionResponse, dependencies=[Depends(verify_worker_secret)])
async def extract_from_upload(
    file: UploadFile = File(...),
    language: str | None = Form(default=None),
) -> ExtractionResponse:
    filename = file.filename or "upload.mp4"
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type '{ext}'. Allowed: {', '.join(sorted(ALLOWED_EXTENSIONS))}",
        )

    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"File exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)}MB limit.",
        )

    file_hash = hashlib.sha256(b"upload:" + content).hexdigest()
    metadata = MediaMetadata(
        platform="upload",
        source_url=None,
        canonical_url=None,
        normalized_url_hash=file_hash,
        title=Path(filename).stem.replace("_", " ").replace("-", " ").strip() or "Uploaded Clip",
        author_handle="@local_upload",
        duration_seconds=0.0,
    )

    temp_dir = Path(tempfile.mkdtemp(prefix="scriptx_upload_"))
    try:
        temp_file = temp_dir / f"source{ext}"
        temp_file.write_bytes(content)
        lang, full_text, words, segments = await transcribe_audio_with_groq(
            temp_file, language=language
        )
        duration = words[-1].end if words else (segments[-1].end if segments else 0.0)
        metadata.duration_seconds = duration
        return ExtractionResponse(
            metadata=metadata,
            language=lang,
            full_text=full_text,
            words=words,
            segments=segments,
            mode="live",
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Upload transcription failed: {exc}") from exc
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)
