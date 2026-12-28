import { NextResponse } from "next/server";
import { getRuntimeDiagnostics } from "@/lib/media-extractor";

export const dynamic = "force-dynamic";

export async function GET() {
  const diag = await getRuntimeDiagnostics();
  const hasExtractor = Boolean(diag.yt_dlp_path && diag.yt_dlp_version) || diag.worker_url_configured;
  const hasTranscriptionKey = diag.groq_key_configured || diag.openai_key_configured;
  const readyForLiveExtraction = hasExtractor && hasTranscriptionKey;

  return NextResponse.json({
    status: readyForLiveExtraction ? "ready" : "degraded",
    yt_dlp_path: diag.yt_dlp_path,
    yt_dlp_version: diag.yt_dlp_version,
    ffmpeg_path: diag.ffmpeg_path,
    ffmpeg_available: diag.ffmpeg_available,
    curl_cffi_available: diag.curl_cffi_available,
    groq_key_configured: diag.groq_key_configured,
    openai_key_configured: diag.openai_key_configured,
    llm_key_configured: diag.llm_key_configured,
    transcription_provider: diag.transcription_provider,
    worker_url_configured: diag.worker_url_configured,
    proxy_configured: diag.proxy_configured,
    cookies_configured: diag.cookies_configured,
    timestamp: new Date().toISOString(),
  });
}
