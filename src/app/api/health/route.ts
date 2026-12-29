import { NextResponse } from "next/server";
import { existsSync } from "node:fs";
import path from "node:path";
import { cleanEnv } from "@/lib/env";
import { isProviderEnabled, isProviderUsable } from "@/lib/runtime-policy";
import type { RuntimeDiagnostics } from "@/lib/media-extractor";

export const dynamic = "force-dynamic";
const PROBE_INTERVAL_MS = 5 * 60_000;
let lastProbeStarted = 0;
let lastProbeCompleted: string | null = null;
let probeInFlight = false;
let checked: RuntimeDiagnostics | null = null;

// Health probes are liveness checks. Never run child processes on their path.
function findBinary(configured: string | undefined, name: string, fixed: string[]) {
  const suffix = process.platform === "win32" ? ".exe" : "";
  const candidates = [...(configured ? [configured] : []), ...fixed,
    ...(process.env.PATH || "").split(path.delimiter).filter(Boolean)
      .map((dir) => path.join(dir, name + suffix))];
  return candidates.find((candidate) => path.isAbsolute(candidate) && existsSync(candidate)) || null;
}

function configurationSnapshot() {
  const groq = Boolean(cleanEnv("GROQ_API_KEY"));
  const openai = Boolean(cleanEnv("OPENAI_API_KEY"));
  const yt = findBinary(cleanEnv("YT_DLP_PATH"), "yt-dlp", ["/usr/local/bin/yt-dlp", "/opt/ytdlp-venv/bin/yt-dlp"]);
  const ffmpeg = findBinary(cleanEnv("FFMPEG_PATH"), "ffmpeg", ["/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg"]);
  const ffprobe = findBinary(cleanEnv("FFPROBE_PATH"), "ffprobe", ["/usr/bin/ffprobe", "/usr/local/bin/ffprobe"]);
  return {
    yt_dlp_path: yt, yt_dlp_version: null,
    ffmpeg_path: ffmpeg, ffmpeg_available: Boolean(ffmpeg), ffprobe_path: ffprobe,
    supabase_configured: Boolean(cleanEnv("NEXT_PUBLIC_SUPABASE_URL") && cleanEnv("SUPABASE_SERVICE_ROLE_KEY")),
    curl_cffi_available: null,
    groq_key_configured: groq, openai_key_configured: openai,
    llm_key_configured: groq || openai,
    transcription_provider: isProviderUsable("groq") ? "groq" : isProviderUsable("openai") ? "openai" : null,
    worker_url_configured: Boolean(cleanEnv("WORKER_URL")),
    proxy_configured: Boolean(cleanEnv("PROXY_URL")),
    cookies_configured: Boolean(cleanEnv("COOKIES_B64")),
  };
}
let configuration = configurationSnapshot();

function requestDiagnosticProbe() {
  const now = Date.now();
  if (probeInFlight || now - lastProbeStarted < PROBE_INTERVAL_MS) return;
  lastProbeStarted = now;
  probeInFlight = true;
  // Explicit diagnostic requests are rate-limited, single-flight and detached.
  void import("@/lib/media-extractor")
    .then(({ getRuntimeDiagnostics }) => getRuntimeDiagnostics())
    .then((result) => { checked = result; lastProbeCompleted = new Date().toISOString(); })
    .catch(() => { /* Liveness must be independent of diagnostic failure. */ })
    .finally(() => { probeInFlight = false; });
}

export function GET(request: Request) {
  if (new URL(request.url).searchParams.get("probe") === "1") requestDiagnosticProbe();
  const diag = checked || configuration;
  const workerEnabled = diag.worker_url_configured && Boolean(cleanEnv("WORKER_SHARED_SECRET")) && cleanEnv("SCRIPTX_ENABLE_REMOTE_WORKER") === "true";
  const hasExtractor = Boolean(diag.yt_dlp_path && diag.ffmpeg_available && diag.ffprobe_path) || workerEnabled;
  const hasTranscriptionKey = Boolean(diag.transcription_provider);
  return NextResponse.json({
    status: hasExtractor && hasTranscriptionKey ? "ready" : "degraded",
    liveness: "ok",
    runtime_probe_checked: Boolean(checked),
    runtime_probe_in_progress: probeInFlight,
    runtime_probe_completed_at: lastProbeCompleted,
    ...diag,
    ffprobe_available: Boolean(diag.ffprobe_path),
    cache_backend: diag.supabase_configured ? "supabase-configured" : "ephemeral-memory",
    live_provider_enabled: hasTranscriptionKey,
    groq_enabled: isProviderEnabled("groq"),
    openai_enabled: isProviderEnabled("openai"),
    artificial_daily_limit_unlimited: (cleanEnv("SCRIPTX_DAILY_FREE_LIMIT")??cleanEnv("FREE_DAILY_LIMIT"))==="0",
    long_jobs_enabled: cleanEnv("SCRIPTX_ENABLE_LONG_JOBS")==="true"&&isProviderUsable("groq")&&!isProviderUsable("openai"),
    long_jobs_max_duration_seconds:1200,
    long_jobs_max_source_bytes:50*1024*1024,
    long_jobs_persistence:"ephemeral",
    timestamp: new Date().toISOString(),
  }, { headers: { "Cache-Control": "no-store" } });
}
