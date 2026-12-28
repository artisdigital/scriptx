import { cleanEnv } from "./env";
import { transcribeAudioWithGroq } from "./groq-transcribe";
import {
  analyzeTranscriptWithLLM,
  generateRemixesWithLLM,
} from "./llm-client";
import { extractAudioAndMetadataWithYtDlp } from "./media-extractor";
import {
  getCachedTranscriptByHash,
  newId,
  saveTranscriptToCache,
  sha256Hex,
} from "./store";
import type {
  Platform,
  RemixScript,
  ScriptXResult,
  TranscriptSegment,
  WordTimestamp,
} from "./types";
import {
  buildStrictCacheHash,
  PipelineError,
  resolveVideoUrl,
} from "./url-resolver";
import { extractCanonicalIdentity } from "./url-utils";

interface WorkerResponse {
  metadata: {
    platform: Platform;
    video_id?: string | null;
    source_url: string | null;
    canonical_url: string | null;
    normalized_url_hash: string;
    title: string;
    author_handle: string | null;
    duration_seconds: number;
    thumbnail_url?: string | null;
  };
  language: string;
  full_text: string;
  words: WordTimestamp[];
  segments: TranscriptSegment[];
  mode: "live";
}

function workerHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const secret = cleanEnv("WORKER_SHARED_SECRET");
  if (secret) {
    headers["X-Worker-Secret"] = secret;
  }
  return headers;
}

function attachSectionsToSegments(
  segments: TranscriptSegment[],
  sections: ScriptXResult["analysis"]["sections"]
): TranscriptSegment[] {
  return segments.map((seg) => {
    const match = sections.find(
      (sec) => seg.start >= sec.start - 0.15 && seg.start < sec.end + 0.15
    );
    return { ...seg, section: match?.label };
  });
}

async function callRemoteWorkerForUrl(
  workerUrl: string,
  rawUrl: string
): Promise<WorkerResponse> {
  const workerBase = workerUrl.replace(/\/+$/, "");
  let res: Response;
  try {
    res = await fetch(`${workerBase}/extract`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...workerHeaders(),
      },
      body: JSON.stringify({ url: rawUrl, transcribe: true }),
      cache: "no-store",
    });
  } catch (err) {
    throw new PipelineError(
      "audio_extraction",
      "Could not reach the configured FastAPI audio worker.",
      502,
      err instanceof Error ? err.message : String(err)
    );
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let detail = text;
    try {
      const parsed = JSON.parse(text) as { detail?: string; error?: string };
      detail = parsed.detail || parsed.error || text;
    } catch {
      // keep raw text
    }
    throw new PipelineError(
      "audio_extraction",
      `Audio worker failed (HTTP ${res.status}).`,
      res.status >= 400 && res.status < 600 ? res.status : 502,
      detail.slice(0, 500)
    );
  }

  return (await res.json()) as WorkerResponse;
}

/**
 * Strict, real-only URL extraction pipeline:
 * 1. Follow all HTTP redirects server-side & normalize TikTok/IG/YT/FB canonical video ID.
 * 2. Check strict `SHA-256(platform:video_id)` cache (returns $0 hit if cached).
 * 3. Extract real audio & metadata via local yt-dlp+ffmpeg+curl_cffi (or WORKER_URL).
 * 4. Transcribe via Groq Whisper (whisper-large-v3-turbo) or OpenAI Whisper (whisper-1) with word & segment timestamps.
 * 5. Analyze real transcript for Viral X-Ray + optional initial remixes.
 * NEVER falls back to mock or demo data.
 */
export async function runRealUrlExtraction(rawUrl: string): Promise<{
  result: ScriptXResult;
  wasCached: boolean;
}> {
  // 1. Resolve short links & redirects server-side
  const resolved = await resolveVideoUrl(rawUrl);

  // 2. Strict `platform:canonical_video_id` cache check
  if (resolved.normalizedUrlHash) {
    const cached = await getCachedTranscriptByHash(resolved.normalizedUrlHash);
    if (cached) {
      return { result: cached, wasCached: true };
    }
  }

  // 3. Extract real audio + metadata + Whisper word-level transcription
  let title: string;
  let authorHandle: string;
  let durationSeconds: number;
  let thumbnailUrl: string | null = null;
  let language: string;
  let fullText: string;
  let words: WordTimestamp[];
  let segments: TranscriptSegment[];
  let finalVideoId: string | null = resolved.videoId;
  let finalCanonicalUrl = resolved.canonicalUrl;

  const configuredWorkerUrl = cleanEnv("WORKER_URL");
  if (configuredWorkerUrl && /^https?:\/\//i.test(configuredWorkerUrl)) {
    const workerData = await callRemoteWorkerForUrl(
      configuredWorkerUrl,
      resolved.canonicalUrl
    );
    title = workerData.metadata.title;
    authorHandle = workerData.metadata.author_handle || "@creator";
    durationSeconds = workerData.metadata.duration_seconds;
    thumbnailUrl = workerData.metadata.thumbnail_url ?? null;
    language = workerData.language || "en";
    fullText = workerData.full_text;
    words = workerData.words;
    segments = workerData.segments;
    finalVideoId = workerData.metadata.video_id || finalVideoId;
    if (workerData.metadata.canonical_url) {
      finalCanonicalUrl = workerData.metadata.canonical_url;
    }
  } else {
    const media = await extractAudioAndMetadataWithYtDlp({
      targetUrl: resolved.canonicalUrl,
      platform: resolved.platform,
    });

    // If initial short-link redirect didn't expose ID, recover exact canonical ID from yt-dlp
    if (!finalVideoId && media.videoId) {
      finalVideoId = media.videoId;
    }
    if (media.webpageUrl) {
      try {
        const postIdentity = extractCanonicalIdentity(media.webpageUrl);
        if (postIdentity.videoId) {
          finalVideoId = postIdentity.videoId;
          finalCanonicalUrl = postIdentity.canonicalUrl;
        }
      } catch {
        // keep resolved canonicalUrl
      }
    }

    // Re-check cache if we only discovered the canonical video ID from yt-dlp
    if (!resolved.normalizedUrlHash && finalVideoId) {
      const { normalizedUrlHash } = buildStrictCacheHash(resolved.platform, finalVideoId);
      const lateCached = await getCachedTranscriptByHash(normalizedUrlHash);
      if (lateCached) {
        return { result: lateCached, wasCached: true };
      }
    }

    const transcription = await transcribeAudioWithGroq({
      audioBuffer: media.audioBuffer,
      filename: media.audioFilename,
      mimeType: media.audioMimeType,
    });

    title = media.title;
    authorHandle = media.authorHandle;
    durationSeconds =
      media.durationSeconds > 0 ? media.durationSeconds : transcription.durationSeconds;
    thumbnailUrl = media.thumbnailUrl;
    language = transcription.language;
    fullText = transcription.fullText;
    words = transcription.words;
    segments = transcription.segments;
  }

  // 4. Analyze real transcript for Viral X-Ray
  const { analysis } = await analyzeTranscriptWithLLM({
    fullText,
    segments,
    durationSeconds,
  });

  // 5. Generate initial remixes only when LLM key is available (never static placeholders)
  let remixScripts: RemixScript[] = [];
  try {
    const remixed = await generateRemixesWithLLM({
      sourceTitle: title,
      sourceTranscript: fullText,
      sourceHookType: analysis.hook.type,
      topic: title,
      tone: "High-Energy Direct",
    });
    remixScripts = remixed.remix_scripts;
  } catch {
    // Non-fatal on initial extraction; Remix tab lets user trigger explicitly
    remixScripts = [];
  }

  const enrichedSegments = attachSectionsToSegments(segments, analysis.sections);

  const strictCache = finalVideoId
    ? buildStrictCacheHash(resolved.platform, finalVideoId)
    : null;

  const result: ScriptXResult = {
    id: newId(),
    normalized_url_hash: strictCache?.normalizedUrlHash || "",
    cache_key: strictCache?.cacheKey,
    video_id: finalVideoId,
    source_url: rawUrl,
    canonical_url: finalCanonicalUrl,
    platform: resolved.platform,
    title,
    author_handle: authorHandle,
    thumbnail_url: thumbnailUrl,
    duration_seconds: durationSeconds,
    language,
    full_text: fullText,
    words,
    segments: enrichedSegments,
    analysis,
    remix_scripts: remixScripts,
    cached: false,
    cache_hit_count: 0,
    mode: "live",
    created_at: new Date().toISOString(),
  };

  if (strictCache?.normalizedUrlHash) {
    await saveTranscriptToCache(result);
  }

  return { result, wasCached: false };
}

export async function runRealFileUploadExtraction(file: File): Promise<{
  result: ScriptXResult;
  wasCached: boolean;
}> {
  const bytes = Buffer.from(await file.arrayBuffer());
  const fileHash = sha256Hex(Buffer.concat([Buffer.from("upload:"), bytes]));

  const cached = await getCachedTranscriptByHash(fileHash);
  if (cached) {
    return { result: cached, wasCached: true };
  }

  const cleanTitle =
    file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() ||
    "Uploaded Media Clip";

  const transcription = await transcribeAudioWithGroq({
    audioBuffer: bytes,
    filename: file.name || "upload.mp3",
    mimeType: file.type || "application/octet-stream",
  });

  const { analysis } = await analyzeTranscriptWithLLM({
    fullText: transcription.fullText,
    segments: transcription.segments,
    durationSeconds: transcription.durationSeconds,
  });

  let remixScripts: RemixScript[] = [];
  try {
    const remixed = await generateRemixesWithLLM({
      sourceTitle: cleanTitle,
      sourceTranscript: transcription.fullText,
      sourceHookType: analysis.hook.type,
      topic: cleanTitle,
    });
    remixScripts = remixed.remix_scripts;
  } catch {
    remixScripts = [];
  }

  const enrichedSegments = attachSectionsToSegments(
    transcription.segments,
    analysis.sections
  );

  const result: ScriptXResult = {
    id: newId(),
    normalized_url_hash: fileHash,
    cache_key: `upload:${fileHash.slice(0, 16)}`,
    video_id: fileHash.slice(0, 16),
    source_url: null,
    canonical_url: null,
    platform: "upload",
    title: cleanTitle,
    author_handle: "@local_upload",
    duration_seconds: transcription.durationSeconds,
    language: transcription.language,
    full_text: transcription.fullText,
    words: transcription.words,
    segments: enrichedSegments,
    analysis,
    remix_scripts: remixScripts,
    cached: false,
    cache_hit_count: 0,
    mode: "live",
    created_at: new Date().toISOString(),
  };

  await saveTranscriptToCache(result);
  return { result, wasCached: false };
}
