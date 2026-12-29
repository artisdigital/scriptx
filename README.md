# ScriptX — Viral Short-Form Video Transcript & Script Intelligence

ScriptX extracts word-level transcripts from **TikTok, Instagram Reels, YouTube Shorts, Facebook**, and direct **MP3/MP4/WAV** uploads using `yt-dlp` + `ffmpeg` + `curl_cffi` (`--impersonate chrome`) and Groq `whisper-large-v3-turbo`, runs **Viral X-Ray** analysis (0–3s hook classification & score, WPM pacing telemetry, Hook → Setup → Payoff → CTA timeline), and remixes winning scripts for any niche.

All secrets (`GROQ_API_KEY`, optional `OPENAI_API_KEY`, `PROXY_URL`, `COOKIES_B64`) are read from **standard environment variables** — no GCP billing or Secret Manager required.

## Monorepo Structure

```text
.
├── Dockerfile                                  # All-in-one Node 22 + Python 3 + ffmpeg + yt-dlp[default,curl-cffi]
├── docker-compose.yml                          # Local Docker Compose with standard .env vars
├── render.yaml                                 # One-click Render free-tier Docker Web Service blueprint
├── src/
│   ├── app/
│   │   ├── page.tsx                            # Hero / Instant Studio + Split-Screen Workspace
│   │   ├── batch/page.tsx                      # Batch Mode (up to 25 URLs, max-3 concurrency + CSV export)
│   │   ├── tiktok-transcript/page.tsx          # Programmatic SEO page
│   │   ├── instagram-reels-transcript/page.tsx # Programmatic SEO page
│   │   ├── youtube-shorts-transcript/page.tsx  # Programmatic SEO page
│   │   └── api/
│   │       ├── health/route.ts                 # Runtime diagnostics (yt-dlp, ffmpeg, curl_cffi, keys)
│   │       ├── extract/route.ts                # Redirect resolver, strict video-ID cache, real yt-dlp + Groq Whisper
│   │       ├── analyze/route.ts                # Structured JSON Viral X-Ray LLM endpoint
│   │       ├── remix/route.ts                  # 3-script niche remix endpoint
│   │       ├── batch/route.ts                  # 25-URL background queue (max 3 concurrent)
│   │       ├── batch/[jobId]/route.ts          # Live polling + CSV download
│   │       └── vault/route.ts                  # Hook Vault persistence
│   ├── components/                             # Obsidian + Emerald UI components
│   └── lib/                                    # Redirect resolver, media-extractor, groq-transcribe, exporters, store
├── worker/                                     # Optional decoupled Python FastAPI worker
│   ├── Dockerfile                              # Standalone worker container for free-tier hosts
│   ├── main.py
│   ├── extractor.py
│   ├── transcriber.py
│   ├── models.py
│   └── requirements.txt
└── supabase/
    └── migrations/
        └── 0001_init_scriptx.sql               # users, credits, transcripts (URL-hash cache), hook_vault, batch_jobs, ip_rate_limits
```

## Option 1: Run Locally with Docker (Recommended)

1. Copy `.env.example` to `.env` and set your `GROQ_API_KEY`:
   ```bash
   cp .env.example .env
   # Edit .env and set GROQ_API_KEY=gsk_...
   ```
2. Build and start the full container (includes Node 22, Python 3, `ffmpeg`, `yt-dlp`, and `curl_cffi`):
   ```bash
   docker compose up --build
   ```
3. Verify diagnostics at `http://localhost:8080/api/health` and open `http://localhost:8080`.

Or run directly with `docker run`:
```bash
docker build -t scriptx .
docker run --rm -p 8080:8080 -e GROQ_API_KEY="gsk_..." scriptx
```

## Option 2: Deploy Free on Render (`render.yaml`)

1. Push this repository to GitHub.
2. In [Render](https://render.com), click **New → Blueprint** and select your repo (`render.yaml` is auto-detected on the `free` Docker plan).
3. Add `GROQ_API_KEY` (and optionally `PROXY_URL` / `COOKIES_B64` if datacenter IPs hit YouTube/Instagram bot checks) as standard environment variables in the Render dashboard.
4. Once live, verify `GET https://<your-app>.onrender.com/api/health` returns `"status": "ready"`.

## Option 3: Standalone Worker Container (`worker/Dockerfile`)

If you prefer hosting the Next.js frontend separately (e.g., Vercel or free Cloud Run) and running `yt-dlp` + `ffmpeg` in a dedicated free-tier Docker host (Render / Hugging Face Spaces / Fly.io):
```bash
docker build -t scriptx-worker ./worker
docker run --rm -p 8000:8000 -e GROQ_API_KEY="gsk_..." scriptx-worker
```
Then set `WORKER_URL=https://<your-worker-host>` on the Next.js app.

## Environment Variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `GROQ_API_KEY` | Yes (for live transcription) | Groq Whisper (`whisper-large-v3-turbo`) + Llama 3.3 Viral X-Ray & Remix |
| `OPENAI_API_KEY` | Optional | Fallback LLM for Viral X-Ray & Remix (`gpt-4o-mini`) |
| `PROXY_URL` | Optional | Residential/HTTP proxy for `yt-dlp --proxy` on datacenter IPs |
| `COOKIES_B64` | Optional | Base64-encoded Netscape `cookies.txt` for YouTube/Instagram bot-check fallback |
| `NEXT_PUBLIC_SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | Optional | Persistent Supabase cache & Hook Vault (falls back to in-memory store if omitted) |
| `FREE_DAILY_LIMIT` | Optional | Daily free runs per IP (default: `3`; failed runs never consume quota) |

### Individual direct HLS links (bounded support)

Public HTTPS `.m3u8` links are accepted only for complete, unencrypted,
continuous MPEG-TS VOD playlists (one optional master playlist with an
embedded-audio variant). The server selects the lowest advertised bandwidth
variant and downloads each segment through its DNS-pinned HTTPS client; it
never passes external URLs or playlists to FFmpeg. Limits: 15 minutes, 180
segments, 50 MiB combined downloaded playlist/media bytes and 120 seconds
network acquisition. fMP4/init-map, encrypted/DRM, live/event, discontinuous,
byte-range, alternate-audio, nested-master and unknown playlist extensions
are rejected. Use an authorized local media upload for unsupported playlists.
No per-user login/cookies or DRM bypass is provided.

Offline HLS regression: `node tests/hls-vod.cjs <owned-speech.wav>`.
