import { NextResponse } from "next/server";
import { getExplicitDemoResult } from "@/lib/demo-data";
import {
  runRealFileUploadExtraction,
  runRealUrlExtraction,
} from "@/lib/extract-pipeline";
import {
  checkIpDailyRunAvailable,
  extractClientIp,
  getIpRateLimitStatus,
  recordSuccessfulIpDailyRun,
} from "@/lib/store";
import type { ApiErrorPayload, PipelineStage } from "@/lib/types";
import { PipelineError } from "@/lib/url-resolver";

const ALLOWED_EXTENSIONS = new Set([".mp3", ".mp4", ".wav", ".m4a", ".webm", ".mov"]);
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

function errorResponse(
  stage: PipelineStage,
  error: string,
  status: number,
  details?: string,
  rateLimit?: ApiErrorPayload["rate_limit"]
) {
  const payload: ApiErrorPayload = {
    error,
    stage,
    ...(details ? { details } : {}),
    ...(rateLimit ? { rate_limit: rateLimit } : {}),
  };
  return NextResponse.json(payload, { status });
}

export async function GET(request: Request) {
  const ip = extractClientIp(request);
  const rateLimit = await getIpRateLimitStatus(ip);
  return NextResponse.json({ rate_limit: rateLimit });
}

export async function POST(request: Request) {
  const ip = extractClientIp(request);
  const contentType = request.headers.get("content-type") || "";

  try {
    // Branch A: Direct MP3/MP4/WAV/M4A/MOV file upload (real Groq Whisper only)
    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        return errorResponse(
          "validation",
          "Please attach an MP3, MP4, or WAV file.",
          400
        );
      }

      const lowerName = file.name.toLowerCase();
      const dotIdx = lowerName.lastIndexOf(".");
      const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : "";
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        return errorResponse(
          "validation",
          `Unsupported format (${ext || "unknown"}). Upload MP3, MP4, WAV, M4A, WEBM, or MOV.`,
          400
        );
      }
      if (file.size === 0 || file.size > MAX_UPLOAD_BYTES) {
        return errorResponse(
          "validation",
          "File must be between 1 byte and 50 MB.",
          413
        );
      }

      const { allowed, rateLimit } = await checkIpDailyRunAvailable(ip);
      if (!allowed) {
        return errorResponse(
          "rate_limit",
          "Daily free limit reached (3/3 runs used today).",
          429,
          "Previously cached files remain free at $0.",
          rateLimit
        );
      }

      const { result, wasCached } = await runRealFileUploadExtraction(file);
      const updatedLimit = wasCached
        ? { ...rateLimit, cached_bypass: true }
        : await recordSuccessfulIpDailyRun(ip);

      return NextResponse.json({
        ...result,
        rate_limit: updatedLimit,
      });
    }

    // Branch B: JSON body — either explicit `demoId` OR real user-pasted `url`
    const body = (await request.json().catch(() => null)) as {
      url?: string;
      demoId?: string;
    } | null;

    // Explicit "Try instant demo" button ONLY — never triggered for real URLs
    if (body?.demoId) {
      const demo = getExplicitDemoResult(String(body.demoId).trim());
      if (!demo) {
        return errorResponse(
          "validation",
          `Unknown demo preset "${body.demoId}".`,
          400
        );
      }
      const rateLimit = await getIpRateLimitStatus(ip);
      return NextResponse.json({
        ...demo,
        rate_limit: rateLimit,
      });
    }

    const rawUrl = body?.url?.trim();
    if (!rawUrl) {
      return errorResponse(
        "validation",
        "Paste a TikTok, Instagram Reels, YouTube Shorts, or Facebook URL.",
        400
      );
    }

    // Check daily free run limit BEFORE running, but DO NOT decrement until success
    const { allowed, rateLimit } = await checkIpDailyRunAvailable(ip);

    // Always allow cached $0 hits even when 0 free runs remain — runRealUrlExtraction
    // checks cache first before hitting yt-dlp/Groq. If uncached & !allowed, reject cleanly.
    const { result, wasCached } = await (async () => {
      if (!allowed) {
        // Resolve & check cache only so cached hits stay free without running uncached jobs
        const { resolveVideoUrl } = await import("@/lib/url-resolver");
        const { getCachedTranscriptByHash } = await import("@/lib/store");
        const resolved = await resolveVideoUrl(rawUrl);
        if (resolved.normalizedUrlHash) {
          const cached = await getCachedTranscriptByHash(resolved.normalizedUrlHash);
          if (cached) {
            return { result: cached, wasCached: true };
          }
        }
        throw new PipelineError(
          "rate_limit",
          "You've used all 3 free runs for today.",
          429,
          "Previously cached videos remain free at $0, or try again tomorrow."
        );
      }
      return runRealUrlExtraction(rawUrl);
    })();

    const updatedLimit = wasCached
      ? { ...rateLimit, cached_bypass: true }
      : await recordSuccessfulIpDailyRun(ip);

    return NextResponse.json({
      ...result,
      rate_limit: updatedLimit,
    });
  } catch (err) {
    const currentLimit = await getIpRateLimitStatus(ip);
    if (err instanceof PipelineError) {
      return errorResponse(
        err.stage,
        err.message,
        err.statusCode,
        err.details,
        currentLimit
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to extract video transcript.";
    console.error("[scriptx:/api/extract] unexpected error:", err);
    return errorResponse("audio_extraction", message, 500, undefined, currentLimit);
  }
}
