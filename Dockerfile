# syntax=docker/dockerfile:1
# Full-stack ScriptX container: Node.js 24 (Debian Bookworm) + Python 3 venv + ffmpeg + yt-dlp[default,curl-cffi]
# Ready for Render Free Tier, local Docker (`docker compose up --build`), and any Docker host.

FROM node:24-bookworm-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build

FROM node:24-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080
ENV HOSTNAME=0.0.0.0
ENV NEXT_TELEMETRY_DISABLED=1
ENV PATH="/usr/local/bin:/opt/ytdlp-venv/bin:${PATH}"

# Install Python 3, venv, ffmpeg, curl, and yt-dlp[default,curl-cffi] in a world-readable venv
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 \
      python3-venv \
      ffmpeg \
      curl \
      ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/ytdlp-venv \
    && /opt/ytdlp-venv/bin/pip install --no-cache-dir --upgrade pip "yt-dlp[default,curl-cffi]==2026.12.12" \
    && ln -sf /opt/ytdlp-venv/bin/yt-dlp /usr/local/bin/yt-dlp \
    && chmod -R a+rX /opt/ytdlp-venv

# Create non-root runtime user
RUN groupadd --system --gid 1001 nodejs \
    && useradd --system --uid 1001 --gid nodejs --create-home nextjs

# Copy standalone Next.js build + static assets + startup script
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/scripts ./scripts

USER nextjs

# Fail fast at build time if the runtime user cannot run yt-dlp, ffmpeg, or import curl_cffi
RUN yt-dlp --version \
    && ffmpeg -version \
    && ffprobe -version \
    && node --version && node -e "if (Number(process.versions.node.split('.')[0]) < 22) process.exit(1)" \
    && /opt/ytdlp-venv/bin/python -c "import curl_cffi; print('curl_cffi ok')"

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" || exit 1

CMD ["node", "scripts/start.mjs"]
