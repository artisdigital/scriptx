from __future__ import annotations

import hashlib
import asyncio
import secrets
import os
import shutil
import tempfile
from pathlib import Path

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from starlette.concurrency import run_in_threadpool

from extractor import detect_platform, extract_audio_with_ytdlp, normalize_audio_file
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

_worker_slot=asyncio.Lock()
# This server-to-server worker intentionally does not expose permissive browser CORS.


def verify_worker_secret(x_worker_secret: str | None = Header(default=None)) -> None:
    expected = os.getenv("WORKER_SHARED_SECRET", "").strip()
    if not expected:
        raise HTTPException(status_code=503,detail="Worker shared secret is not configured.")
    if not x_worker_secret or not secrets.compare_digest(x_worker_secret,expected):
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
        detect_platform(raw_url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    temp_dir: Path | None = None
    if payload.transcribe and os.getenv("SCRIPTX_ENABLE_GROQ","").strip()!="true":
        raise HTTPException(status_code=503,detail="Approved live transcription is disabled.")
    if _worker_slot.locked():raise HTTPException(status_code=503,detail="Worker busy; retry later.")
    await _worker_slot.acquire()
    try:
        metadata, audio_path, temp_dir = await run_in_threadpool(extract_audio_with_ytdlp,raw_url)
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
        raise HTTPException(status_code=502, detail="Audio extraction or transcription failed.") from None
    finally:
        if temp_dir and temp_dir.exists():
            shutil.rmtree(temp_dir, ignore_errors=True)
        _worker_slot.release()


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

    if os.getenv("SCRIPTX_ENABLE_GROQ","").strip()!="true":
        raise HTTPException(status_code=503,detail="Approved live transcription is disabled.")
    if _worker_slot.locked():raise HTTPException(status_code=503,detail="Worker busy; retry later.")
    await _worker_slot.acquire()
    temp_dir=Path(tempfile.mkdtemp(prefix="scriptx_upload_"))
    try:
        temp_file=temp_dir/f"source{ext}"
        size=0;digest=hashlib.sha256(b"upload:")
        with temp_file.open("xb") as target:
            while chunk:=await file.read(1024*1024):
                size+=len(chunk)
                if size>MAX_UPLOAD_BYTES:raise HTTPException(status_code=413,detail="Upload too large.")
                digest.update(chunk);target.write(chunk)
        if size==0:raise HTTPException(status_code=400,detail="Uploaded file is empty.")
        audio,duration=await run_in_threadpool(normalize_audio_file,temp_file,temp_dir)
        lang,full_text,words,segments=await transcribe_audio_with_groq(audio,language=language)
        metadata=MediaMetadata(platform="upload",source_url=None,canonical_url=None,normalized_url_hash=digest.hexdigest(),title=Path(filename).stem.replace("_"," ").replace("-"," ").strip() or "Uploaded Clip",author_handle="@local_upload",duration_seconds=duration)
        return ExtractionResponse(metadata=metadata,language=lang,full_text=full_text,words=words,segments=segments,mode="live")
    except HTTPException:raise
    except Exception:raise HTTPException(status_code=502,detail="Upload audio extraction or transcription failed.") from None
    finally:
        await file.close()
        shutil.rmtree(temp_dir,ignore_errors=True)
        _worker_slot.release()
