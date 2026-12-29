from __future__ import annotations

import base64
import hashlib
import os
import re
import shutil
import tempfile
import time
import subprocess
import signal
import sys
import json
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
    if len(raw_url)>2048: raise ValueError("URL is too long")
    parsed = urlparse(raw_url.strip())
    if parsed.username or parsed.password or parsed.port not in (None,80 if parsed.scheme=="http" else 443):
        raise ValueError("URL credentials or non-default port are not allowed")
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("URL must start with http:// or https://")
    host = (parsed.hostname or "").lower().removeprefix("www.")
    for platform, domains in PLATFORM_HOSTS.items():
        if platform == "upload":
            continue
        if any(host == d for d in domains):
            return platform
    raise ValueError(
        "Unsupported URL host. Supported platforms: TikTok, Instagram Reels, YouTube Shorts, and Facebook."
    )


def resolve_redirects(raw_url: str) -> str:
    """Follow HTTP 301/302/307/308 redirects safely across allowlisted video hosts."""
    current = raw_url.strip()
    initial = detect_platform(current)
    visited = set()
    deadline = time.monotonic() + 20.0

    with httpx.Client(
        follow_redirects=False,
        timeout=12.0,
        headers={
            "User-Agent": BROWSER_USER_AGENT,
            "Accept-Language": "en-US,en;q=0.9",
        },
    ) as client:
        for _ in range(10):
            if current in visited or time.monotonic() >= deadline: raise ValueError("Redirect loop or timeout")
            visited.add(current)
            with client.stream("GET",current) as resp:
                status=resp.status_code
                loc=resp.headers.get("location")
            if status in {301, 302, 303, 307, 308}:
                if not loc:
                    break
                next_url = str(httpx.URL(current).join(loc))
                if detect_platform(next_url)!=initial: raise ValueError("Cross-platform redirect refused")
                if next_url == current: raise ValueError("Redirect loop")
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
        elif "v" in qs and qs["v"] and re.fullmatch(r"[A-Za-z0-9_-]{11}",qs["v"][0]):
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

    if platform=="youtube" and video_id and not re.fullmatch(r"[A-Za-z0-9_-]{11}",video_id):
        raise ValueError("Invalid YouTube video identity")
    url_hash = (
        hashlib.sha256(f"{platform}:{video_id}".encode("utf-8")).hexdigest()
        if video_id
        else None
    )
    return canonical, video_id, url_hash, platform


MAX_SOURCE_BYTES=50*1024*1024
MAX_AUDIO_BYTES=24*1024*1024
MAX_DURATION=900
MAX_JOB_BYTES=90*1024*1024

def _run_bounded(args:list[str],dir:Path,timeout:float)->None:
    process=subprocess.Popen(args,cwd=dir,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=(os.name!="nt"))
    try:
        deadline=time.monotonic()+timeout
        while process.poll() is None:
            if time.monotonic()>=deadline or sum(x.stat().st_size for x in dir.iterdir() if x.is_file())>MAX_JOB_BYTES:
                raise RuntimeError("Media job exceeded time or disk limit.")
            time.sleep(.15)
        if process.returncode!=0:raise RuntimeError("Media command did not complete.")
    finally:
        if process.poll() is None:
            if os.name=="nt":
                subprocess.run(["taskkill","/PID",str(process.pid),"/T","/F"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=False)
            else:
                try:os.killpg(process.pid,signal.SIGKILL)
                except ProcessLookupError:pass
            process.wait()

def probe_audio(audio:Path)->float:
    ffprobe=shutil.which("ffprobe")
    if not ffprobe:raise RuntimeError("ffprobe is not installed.")
    out=subprocess.run([ffprobe,"-v","error","-show_entries","format=duration:stream=codec_type","-of","json",str(audio)],capture_output=True,timeout=10,check=True)
    obj=json.loads(out.stdout)
    duration=float(obj.get("format",{}).get("duration",0))
    if not any(t.get("codec_type")=="audio" for t in obj.get("streams",[])) or not 0<duration<=MAX_DURATION+.1:raise ValueError("Missing audio or unsupported duration.")
    return duration

def normalize_audio_file(src:Path,dir:Path)->tuple[Path,float]:
    ffmpeg=shutil.which("ffmpeg")
    if not ffmpeg:raise RuntimeError("ffmpeg is not installed.")
    duration=probe_audio(src)
    final=dir/"audio.mp3"
    _run_bounded([ffmpeg,"-nostdin","-v","error","-n","-i",str(src),"-map","0:a:0","-vn","-ac","1","-ar","16000","-b:a","48k",str(final)],dir,60)
    if not 0<final.stat().st_size<=MAX_AUDIO_BYTES:raise ValueError("Normalized audio exceeds safe size.")
    return final,duration

def extract_audio_with_ytdlp(raw_url:str)->Tuple[MediaMetadata,Path,Path]:
    canonical,video_id,_,platform=canonicalize_url(raw_url)
    ffmpeg=shutil.which("ffmpeg")
    if not ffmpeg or not shutil.which("ffprobe"):raise RuntimeError("ffmpeg and ffprobe are required.")
    temp_dir=Path(tempfile.mkdtemp(prefix="scriptx_audio_"))
    try:
        args=[sys.executable,"-m","yt_dlp","--ignore-config","--no-cache-dir","--no-playlist","--no-warnings","--no-progress","--no-continue","--js-runtimes","node","--socket-timeout","15","--retries","1","--fragment-retries","1","--concurrent-fragments","1","--max-filesize","50M","--match-filters","!is_live & duration <=? 900","--write-info-json","-f","bestaudio/best","-o",str(temp_dir/"audio.%(ext)s"),"--ffmpeg-location",ffmpeg,"-x","--audio-format","mp3","--audio-quality","48K","--postprocessor-args","ExtractAudio+ffmpeg_o:-ac 1 -ar 16000 -b:a 48k"]
        proxy=os.getenv("PROXY_URL","").strip()
        if proxy:args.extend(["--proxy",proxy])
        cookies=os.getenv("COOKIES_B64","").strip()
        if cookies:
            if len(cookies)>2*1024*1024:raise ValueError("Configured cookie data exceeds its safe limit.")
            file=temp_dir/"cookies.txt"
            fd=os.open(file,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
            with os.fdopen(fd,"wb") as cookie_file:cookie_file.write(base64.b64decode(cookies,validate=True))
            args.extend(["--cookies",str(file)])
        args.extend(["--",canonical])
        _run_bounded(args,temp_dir,100)
        audio=temp_dir/"audio.mp3"
        if not audio.is_file() or not 0<audio.stat().st_size<=MAX_AUDIO_BYTES:raise ValueError("Audio empty or exceeds safe size.")
        duration=probe_audio(audio)
        info_file=temp_dir/"audio.info.json"
        if info_file.stat().st_size>1024*1024:raise ValueError("Metadata exceeds safe size.")
        info=json.loads(info_file.read_text(encoding="utf-8"))
        resolved_vid=str(info.get("id") or "")
        if video_id and resolved_vid!=video_id:raise ValueError("Extractor video identity mismatch.")
        webpage=str(info.get("webpage_url") or canonical)
        if detect_platform(webpage)!=platform:raise ValueError("Extractor returned unsupported origin.")
        if not resolved_vid:raise ValueError("Extractor returned no video identity.")
        url_hash=hashlib.sha256(f"{platform}:{resolved_vid}".encode()).hexdigest()
        uploader=info.get("uploader_id") or info.get("uploader") or info.get("channel")
        metadata=MediaMetadata(platform=platform,source_url=raw_url,canonical_url=webpage,normalized_url_hash=url_hash,video_id=resolved_vid,title=str(info.get("title") or "Video")[:180],author_handle=("@" + str(uploader).lstrip("@")) if uploader else None,duration_seconds=duration,thumbnail_url=info.get("thumbnail"))
        return metadata,audio,temp_dir
    except BaseException:
        shutil.rmtree(temp_dir,ignore_errors=True)
        raise
