# syntax=docker/dockerfile:1
# Standalone Python FastAPI yt-dlp + ffmpeg + curl_cffi + Groq Whisper worker
# Deployable independently on Render free tier, Hugging Face Spaces, Fly.io, or local Docker.

FROM python:3.12-slim-bookworm
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
ENV PORT=8000

RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg \
      nodejs \
      curl \
      ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
RUN pip install --no-cache-dir -U -r requirements.txt

COPY main.py extractor.py transcriber.py models.py ./

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/health" || exit 1

CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000}"]
