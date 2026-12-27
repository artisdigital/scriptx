import { NextResponse } from "next/server";
import { getRuntimeDiagnostics } from "@/lib/media-extractor";

export const dynamic = "force-dynamic";

export async function GET() {
  const diag = await getRuntimeDiagnostics();
  const readyForLiveExtraction =
    (Boolean(diag.yt_dlp_version) || diag.worker_url_configured) &&
    diag.groq_key_configured;

  return NextResponse.json({
    status: readyForLiveExtraction ? "ready" : "degraded",
    ...diag,
    timestamp: new Date().toISOString(),
  });
}
