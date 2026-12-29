import { NextResponse } from "next/server";
import { getExplicitDemoResult } from "@/lib/demo-data";
import {
  runRealFileUploadExtraction,
  runRealUrlExtraction,
} from "@/lib/extract-pipeline";
import {
  extractClientIp,
  getIpRateLimitStatus,
} from "@/lib/store";
import type { ApiErrorPayload, PipelineStage } from "@/lib/types";
import { PipelineError } from "@/lib/url-resolver";
import { isFounderRequest } from "@/lib/founder-auth";
import { takePipelineSlot } from "@/lib/runtime-policy";

const ALLOWED_EXTENSIONS = new Set([".mp3", ".mp4", ".wav", ".m4a", ".webm", ".mov", ".aac", ".ogg", ".flac"]);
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
  const founder=isFounderRequest(request);
  const rateLimit = await getIpRateLimitStatus(ip,founder);
  return NextResponse.json({ rate_limit: rateLimit });
}

export async function POST(request: Request) {
  const ip = extractClientIp(request);
  const founder=isFounderRequest(request);
  const contentType = request.headers.get("content-type") || "";

  let releaseUpload:(()=>void)|null=null;
  try {
    // Branch A: Direct MP3/MP4/WAV/M4A/MOV file upload (real Groq Whisper only)
    if (contentType.includes("multipart/form-data")) {
      const length = Number(request.headers.get("content-length"));
      if (!Number.isFinite(length) || length <= 0 || length > MAX_UPLOAD_BYTES+1024*1024) return errorResponse("validation","Multipart uploads require a known size no larger than 50 MB.",413);
      releaseUpload=takePipelineSlot();
      if(!releaseUpload)return errorResponse("audio_extraction","Extractor busy. Retry when the current job finishes.",503);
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

      const { result } = await runRealFileUploadExtraction(file, ip, true,founder);
      const updatedLimit = await getIpRateLimitStatus(ip,founder);

      return NextResponse.json({
        ...result,
        rate_limit: updatedLimit,
      });
    }

    // Branch B: JSON body — either explicit `demoId` OR real user-pasted `url`
    const jsonLength=Number(request.headers.get("content-length"));if(!Number.isFinite(jsonLength)||jsonLength<=0||jsonLength>16384)return errorResponse("validation","JSON request too large or has no known size.",413);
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
      const rateLimit = await getIpRateLimitStatus(ip,founder);
      return NextResponse.json({
        ...demo,
        rate_limit: rateLimit,
      });
    }

    const rawUrl = typeof body?.url === "string" ? body.url.trim() : "";
    if (!rawUrl) {
      return errorResponse(
        "validation",
        "Paste a supported public video URL or HTTPS media file.",
        400
      );
    }

    // Pipeline reserves uncached runs and increments only after success.
    const { result, wasCached } = await runRealUrlExtraction(rawUrl, ip,founder);
    const currentLimit = await getIpRateLimitStatus(ip,founder);
    const updatedLimit = wasCached ? { ...currentLimit, cached_bypass: true } : currentLimit;

    return NextResponse.json({
      ...result,
      rate_limit: updatedLimit,
    });
  } catch (err) {
    const currentLimit = await getIpRateLimitStatus(ip,founder);
    if (err instanceof PipelineError) {
      return errorResponse(
        err.stage,
        err.message,
        err.statusCode,
        err.details,
        currentLimit
      );
    }
    console.error("[scriptx:/api/extract] unexpected extraction failure");
    return errorResponse("audio_extraction", "Unexpected extraction failure.", 500, undefined, currentLimit);
  } finally { releaseUpload?.(); }

}
