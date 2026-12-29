from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, Field, HttpUrl

Platform = Literal["tiktok", "instagram", "youtube", "facebook", "upload"]


class ExtractUrlRequest(BaseModel):
    url: HttpUrl
    language: str | None = Field(default=None, description="Optional ISO-639-1 hint")
    transcribe: bool = Field(
        default=True,
        description="When true, runs Groq whisper-large-v3-turbo immediately on extracted audio.",
    )


class WordTimestamp(BaseModel):
    word: str
    start: float
    end: float


class TranscriptSegment(BaseModel):
    id: int
    start: float
    end: float
    text: str


class MediaMetadata(BaseModel):
    platform: Platform
    source_url: str | None = None
    canonical_url: str | None = None
    normalized_url_hash: str
    video_id: str | None = None
    title: str
    author_handle: str | None = None
    duration_seconds: float
    thumbnail_url: str | None = None
    audio_stream_url: str | None = None


class ExtractionResponse(BaseModel):
    metadata: MediaMetadata
    language: str = "en"
    full_text: str
    words: list[WordTimestamp]
    segments: list[TranscriptSegment]
    mode: Literal["live", "mock"]
