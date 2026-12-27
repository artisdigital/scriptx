from __future__ import annotations

import os
from pathlib import Path
from typing import Tuple

import httpx

from models import TranscriptSegment, WordTimestamp

GROQ_TRANSCRIPTIONS_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
GROQ_WHISPER_MODEL = "whisper-large-v3-turbo"


async def transcribe_audio_with_groq(
    audio_path: Path,
    language: str | None = None,
) -> Tuple[str, str, list[WordTimestamp], list[TranscriptSegment]]:
    """
    Send extracted or uploaded audio to Groq's whisper-large-v3-turbo endpoint
    with word-level and segment-level timestamps enabled. Never falls back to mock data.
    """
    api_key = os.getenv("GROQ_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("GROQ_API_KEY is not configured on the worker.")

    form_fields: list[tuple[str, str]] = [
        ("model", GROQ_WHISPER_MODEL),
        ("response_format", "verbose_json"),
        ("temperature", "0"),
        ("timestamp_granularities[]", "word"),
        ("timestamp_granularities[]", "segment"),
    ]
    if language:
        form_fields.append(("language", language))

    async with httpx.AsyncClient(timeout=90.0) as client:
        with audio_path.open("rb") as audio_file:
            files = {"file": (audio_path.name, audio_file, "application/octet-stream")}
            response = await client.post(
                GROQ_TRANSCRIPTIONS_URL,
                headers={"Authorization": f"Bearer {api_key}"},
                data=form_fields,
                files=files,
            )

    if response.status_code >= 400:
        raise RuntimeError(
            f"Groq Whisper API error ({response.status_code}): {response.text[:300]}"
        )

    payload = response.json()
    detected_language = str(payload.get("language") or language or "en")
    full_text = str(payload.get("text") or "").strip()

    words = [
        WordTimestamp(
            word=str(item.get("word", "")).strip(),
            start=round(float(item.get("start", 0.0)), 2),
            end=round(float(item.get("end", 0.0)), 2),
        )
        for item in payload.get("words", [])
        if str(item.get("word", "")).strip()
    ]

    segments = [
        TranscriptSegment(
            id=int(item.get("id", idx)),
            start=round(float(item.get("start", 0.0)), 2),
            end=round(float(item.get("end", 0.0)), 2),
            text=str(item.get("text", "")).strip(),
        )
        for idx, item in enumerate(payload.get("segments", []))
        if str(item.get("text", "")).strip()
    ]

    if not full_text and not segments and not words:
        raise RuntimeError("No speech was detected in the audio track.")

    return detected_language, full_text, words, segments
