# syntax=docker/dockerfile:1
# Full-stack ScriptX container: Next.js 15 + Python 3 + ffmpeg + yt-dlp[default,curl-cffi]
# Ready for local Docker (`docker compose up --build`) and free-tier Docker hosts
# (Render, Hugging Face Spaces, Fly.io, Railway) using standard environment variables.

FROM node:22-bookworm-slim AS builder
WORKDIR /app

COPY package.json bun.lock* package-lock.json* ./
RUN npm ci || npm install

COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080
ENV HOSTNAME=0.0.0.0
ENV NEXT_TELEMETRY_DISABLED=1

# Install Python 3, ffmpeg, curl (for healthcheck), and latest yt-dlp with curl_cffi
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 \
      python3-pip \
      ffmpeg \
      curl \
      ca-certificates \
    && python3 -m pip install --no-cache-dir --break-system-packages -U "yt-dlp[default,curl-cffi]" \
    && rm -rf /var/lib/apt/lists/*

# Copy standalone Next.js build + static assets + startup script
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/scripts ./scripts

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" || exit 1

CMD ["node", "scripts/start.mjs"]
