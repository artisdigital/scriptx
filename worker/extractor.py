from __future__ import annotations

import base64
import hashlib
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Tuple
from urllib.parse import parse_qs, urlparse

import httpx

from models import MediaMetadata, Platform

BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"
)

PLATFORM_HOSTS: dict[Platform, tuple[str, ...]] = {
    "tiktok": ("tiktok.com", "vm.tiktok.com", "vt.tiktok.com", "m.tiktok.com"),
    "instagram": ("instagram.com", "instagr.am", "m.instagram.com"),
    "youtube": ("youtube.com", "youtu.be", "m.youtube.com"),
    "facebook": ("facebook.com", "fb.watch", "m.facebook.com", "web.facebook.com", "fb.com"),
    "upload": (),
}


def detect_platform(raw_url: str) -> Platform:
    parsed = urlparse(raw_url.strip())
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("URL must start with http:// or https://")
    host = (parsed.hostname or "").lower().removeprefix("www.")
    for platform, domains in PLATFORM_HOSTS.items():
        if platform == "upload":
            continue
        if any(host == d or host.endswith(f".{d}") for d in domains):
            return platform
    raise ValueError(
        "Unsupported URL host. Supported platforms: TikTok, Instagram Reels, YouTube Shorts, and Facebook."
    )


def resolve_redirects(raw_url: str) -> str:
    """Follow HTTP 301/302/307/308 redirects safely across allowlisted video hosts."""
    current = raw_url.strip()
    detect_platform(current)

    with httpx.Client(
        follow_redirects=False,
        timeout=12.0,
        headers={
            "User-Agent": BROWSER_USER_AGENT,
            "Accept-Language": "en-US,en;q=0.9",
        },
    ) as client:
        for _ in range(10):
            resp = client.get(current)
            if resp.status_code in {301, 302, 303, 307, 308}:
                loc = resp.headers.get("location")
                if not loc:
                    break
                next_url = str(httpx.URL(current).join(loc))
                detect_platform(next_url)
                if next_url == current:
                    break
                current = next_url
                continue
            break

    if "tiktok.com" in current and re.search(r"/photo/\d+", current, re.IGNORECASE):
        current = re.sub(r"/photo/(\d+)", r"/video/\1", current, flags=re.IGNORECASE)
    return current


def canonicalize_url(raw_url: str) -> Tuple[str, str | None, str | None, Platform]:
    """
    Resolve redirects and return (canonical_url, video_id, strict_sha256_hash, platform)
    keyed STRICTLY by `platform:video_id`.
    """
    resolved = resolve_redirects(raw_url)
    platform = detect_platform(resolved)
    parsed = urlparse(resolved)
    host = (parsed.hostname or "").lower().removeprefix("www.")
    path = re.sub(r"/+$", "", parsed.path or "")
    qs = parse_qs(parsed.query)

    video_id: str | None = None
    canonical = resolved

    if platform == "tiktok":
        path = re.sub(r"/photo/(\d+)", r"/video/\1", path, flags=re.IGNORECASE)
        m = re.match(r"^/(@[^/]+)/video/(\d+)", path, re.IGNORECASE)
        if m:
            video_id = m.group(2)
            canonical = f"https://www.tiktok.com/{m.group(1)}/video/{video_id}"
        else:
            m2 = re.search(r"/(?:video|v|embed/v2)/(\d+)", path, re.IGNORECASE)
            if m2:
                video_id = m2.group(1)
                canonical = f"https://www.tiktok.com/video/{video_id}"
    elif platform == "instagram":
        m = re.search(r"/(?:reel|reels|p|tv)/([A-Za-z0-9_-]+)", path, re.IGNORECASE)
        if m:
            video_id = m.group(1)
            canonical = f"https://www.instagram.com/reel/{video_id}/"
    elif platform == "youtube":
        if host == "youtu.be" and path.strip("/"):
            video_id = path.strip("/").split("/")[0]
            canonical = f"https://www.youtube.com/watch?v={video_id}"
        elif path.startswith("/shorts/"):
            video_id = path.split("/shorts/", 1)[1].split("/")[0]
            canonical = f"https://www.youtube.com/shorts/{video_id}"
        elif "v" in qs and qs["v"]:
            video_id = qs["v"][0]
            canonical = f"https://www.youtube.com/watch?v={video_id}"
    elif platform == "facebook":
        m = re.search(r"/(?:reel|reels)/(\d+)", path, re.IGNORECASE)
        m2 = re.search(r"/videos/(?:[^/]+/)?(\d+)", path, re.IGNORECASE)
        if m:
            video_id = m.group(1)
            canonical = f"https://www.facebook.com/reel/{video_id}"
        elif m2:
            video_id = m2.group(1)
            canonical = f"https://www.facebook.com/watch/?v={video_id}"
        elif "v" in qs and qs["v"] and qs["v"][0].isdigit():
            video_id = qs["v"][0]
            canonical = f"https://www.facebook.com/watch/?v={video_id}"

    url_hash = (
        hashlib.sha256(f"{platform}:{video_id}".encode("utf-8")).hexdigest()
        if video_id
        else None
    )
    return canonical, video_id, url_hash, platform


def extract_audio_with_ytdlp(raw_url: str) -> Tuple[MediaMetadata, Path, Path]:
    """
    Download mono 16kHz MP3 audio via yt-dlp with Chrome impersonation (`curl_cffi`),
    PROXY_URL, and COOKIES_B64 support. Caller MUST delete temp_dir_path in finally.
    """
    import yt_dlp  # type: ignore

    canonical_url, video_id, url_hash, platform = canonicalize_url(raw_url)
    temp_dir = Path(tempfile.mkdtemp(prefix="scriptx_audio_"))
    output_template = str(temp_dir / "audio.%(ext)s")
    has_ffmpeg = shutil.which("ffmpeg") is not None

    try:
        import curl_cffi  # noqa: F401
        has_impersonate = True
    except ImportError:
        has_impersonate = False

    ydl_opts: dict = {
        "format": "bestaudio/best",
        "outtmpl": output_template,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "socket_timeout": 25,
        "retries": 2,
        "max_filesize": 50 * 1024 * 1024,
    }

    if has_impersonate and platform != "youtube":
        try:
            from yt_dlp.networking.impersonate import ImpersonateTarget
            ydl_opts["impersonate"] = ImpersonateTarget("chrome")
        except Exception:
            pass

    proxy_url = os.getenv("PROXY_URL", "").strip()
    if proxy_url:
        ydl_opts["proxy"] = proxy_url

    cookies_b64 = os.getenv("COOKIES_B64", "").strip()
    cookies_file = os.getenv("YTDLP_COOKIES_FILE", "").strip()
    if cookies_b64:
        cookie_path = temp_dir / "cookies.txt"
        cookie_path.write_text(base64.b64decode(cookies_b64).decode("utf-8"), encoding="utf-8")
        ydl_opts["cookiefile"] = str(cookie_path)
    elif cookies_file and Path(cookies_file).exists():
        ydl_opts["cookiefile"] = cookies_file

    if has_ffmpeg:
        ydl_opts["postprocessors"] = [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": "48",
            }
        ]
        ydl_opts["postprocessor_args"] = {
            "ExtractAudio+ffmpeg_o": ["-ac", "1", "-ar", "16000", "-b:a", "48k"]
        }

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(canonical_url, download=True)
            if not info:
                raise RuntimeError("yt-dlp returned empty metadata for this URL.")

            downloaded = [
                p for p in temp_dir.iterdir()
                if p.is_file() and p.name != "cookies.txt"
            ]
            if not downloaded:
                raise RuntimeError("No audio file was produced by yt-dlp.")

            audio_path = downloaded[0]
            resolved_vid = video_id or (str(info.get("id")) if info.get("id") else None)
            final_hash = (
                hashlib.sha256(f"{platform}:{resolved_vid}".encode("utf-8")).hexdigest()
                if resolved_vid
                else hashlib.sha256(canonical_url.encode("utf-8")).hexdigest()
            )

            uploader = info.get("uploader_id") or info.get("uploader") or info.get("channel")
            if uploader and not str(uploader).startswith("@"):
                uploader = f"@{str(uploader).lstrip('@')}"

            metadata = MediaMetadata(
                platform=platform,
                source_url=raw_url,
                canonical_url=str(info.get("webpage_url") or canonical_url),
                normalized_url_hash=final_hash,
                title=str(info.get("title") or f"{platform.title()} Video")[:180],
                author_handle=uploader,
                duration_seconds=float(info.get("duration") or 0.0),
                thumbnail_url=info.get("thumbnail"),
                audio_stream_url=info.get("url"),
            )
            return metadata, audio_path, temp_dir
    except Exception:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise
