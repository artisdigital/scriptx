import { cleanEnv } from "./env";
import { transcribeAudioWithGroq } from "./groq-transcribe";
import {
  analyzeTranscriptWithLLM,
  generateRemixesWithLLM,
} from "./llm-client";
import { extractAudioAndMetadataWithYtDlp, normalizeUploadToAudio, normalizeDirectUrlToAudio } from "./media-extractor";
import { isProviderUsable, takePipelineSlot } from "./runtime-policy";
import {
  getCachedTranscriptByHash,
  newId,
  saveTranscriptToCache,
  sha256Hex,
  reserveIpDailyRun,
  recordSuccessfulIpDailyRun,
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
import { detectPlatform, extractCanonicalIdentity } from "./url-utils";
import { isQualityStampedTranscript } from "./transcript-quality";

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
      signal: AbortSignal.timeout(120_000),
    });
  } catch (err) {
    throw new PipelineError(
      "audio_extraction",
      "Could not reach the configured FastAPI audio worker.",
      502
    );
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new PipelineError(
      "audio_extraction",
      `Audio worker failed (HTTP ${res.status}).`,
      res.status >= 400 && res.status < 600 ? res.status : 502
    );
  }

  const data = (await res.json()) as WorkerResponse;
  if (data.mode !== "live" || !data.metadata || !data.full_text?.trim() || !Array.isArray(data.words) || !Array.isArray(data.segments)) throw new PipelineError("transcription","Worker returned invalid or empty transcript.",502);
  return data;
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
export async function runRealUrlExtraction(rawUrl: string, clientIp: string, founder=false): Promise<{
  result: ScriptXResult;
  wasCached: boolean;
}> {
  if(detectPlatform(rawUrl)==="direct")return runPrivateAudioExtraction(()=>normalizeDirectUrlToAudio(rawUrl),clientIp,"direct","Public media file",false,founder);
  const releasePipeline=takePipelineSlot();
  if(!releasePipeline)throw new PipelineError("audio_extraction","Extractor busy. Retry when the current job finishes.",503);
  let release: (()=>void)|null=null;
  try {
  // 1. Resolve short links & redirects server-side
  const resolved = await resolveVideoUrl(rawUrl);

  // 2. Strict `platform:canonical_video_id` cache check
  if (resolved.normalizedUrlHash) {
    const cached = await getCachedTranscriptByHash(resolved.normalizedUrlHash);
    if (cached) {
      return { result: cached, wasCached: true };
    }
  }

  const configuredWorkerUrl = cleanEnv("WORKER_URL");
  const remoteEnabled = false; // External workers require the same verified egress guard before enablement.
  if (!isProviderUsable("groq") && !isProviderUsable("openai")) throw new PipelineError("transcription","Live transcription is disabled or its approved provider key is missing.",503,"Owner must enable an approved provider explicitly; paid fallback is off.");
  release=await reserveIpDailyRun(clientIp,founder);
  if(!release)throw new PipelineError("rate_limit","Daily free run limit reached; cached public videos remain available.",429);
  // 3. Extract real audio + metadata + Whisper word-level transcription
  let transcriptionModel: string | undefined;
  let transcriptionQuality: ScriptXResult["transcription_quality"];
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

  if (configuredWorkerUrl && remoteEnabled) {
    const workerData = await callRemoteWorkerForUrl(
      configuredWorkerUrl,
      resolved.canonicalUrl
    );
    if(!isQualityStampedTranscript({full_text:workerData.full_text,words:workerData.words,segments:workerData.segments,duration_seconds:workerData.metadata.duration_seconds})) throw new PipelineError("transcription","Configured worker cannot verify transcript audio quality.",503);
    title = workerData.metadata.title;
    authorHandle = workerData.metadata.author_handle || "@creator";
    durationSeconds = workerData.metadata.duration_seconds;
    thumbnailUrl = workerData.metadata.thumbnail_url ?? null;
    language = workerData.language || "en";
    fullText = workerData.full_text;
    words = workerData.words;
    segments = workerData.segments;
    if (workerData.metadata.platform !== resolved.platform || (finalVideoId && workerData.metadata.video_id !== finalVideoId)) throw new PipelineError("audio_extraction","Worker video identity mismatch.",422);
    finalVideoId = workerData.metadata.video_id || finalVideoId;
    if (workerData.metadata.canonical_url) {
      const i=extractCanonicalIdentity(workerData.metadata.canonical_url);
      if(i.platform!==resolved.platform || (i.videoId && finalVideoId && i.videoId!==finalVideoId))throw new PipelineError("audio_extraction","Worker canonical identity mismatch.",422);
      finalCanonicalUrl=i.canonicalUrl;
    }
  } else {
    const media = await extractAudioAndMetadataWithYtDlp({
      targetUrl: resolved.canonicalUrl,
      platform: resolved.platform,
      expectedVideoId: resolved.videoId,
    });

    // If initial short-link redirect didn't expose ID, recover exact canonical ID from yt-dlp
    if (!finalVideoId && media.videoId) {
      finalVideoId = media.videoId;
    }
    if (media.webpageUrl) {
      try {
        const postIdentity = extractCanonicalIdentity(media.webpageUrl);
        if (postIdentity.videoId && postIdentity.platform===resolved.platform && (!finalVideoId || postIdentity.videoId===finalVideoId)) {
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
      audioEvidence: media.audioEvidence,
    });

    title = media.title;
    authorHandle = media.authorHandle;
    durationSeconds =
      media.durationSeconds > 0 ? media.durationSeconds : transcription.durationSeconds;
    thumbnailUrl = media.thumbnailUrl;
    transcriptionModel = transcription.model;
    transcriptionQuality = transcription.quality;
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
    if (cleanEnv("SCRIPTX_AUTO_REMIX") !== "true") throw new Error("Automatic remix is disabled.");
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
    transcription_model: transcriptionModel,
    transcription_quality: transcriptionQuality,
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

  await recordSuccessfulIpDailyRun(clientIp,founder);
  return { result, wasCached: false };
  } finally { release?.(); releasePipeline(); }
}

async function runPrivateAudioExtraction(normalize:()=>ReturnType<typeof normalizeUploadToAudio>, clientIp:string, kind:"upload"|"direct", cleanTitle:string, slotHeld=false,founder=false): Promise<{
  result: ScriptXResult;
  wasCached: boolean;
}> {
  if (!isProviderUsable("groq") && !isProviderUsable("openai")) throw new PipelineError("transcription","Live transcription is disabled or its approved provider key is missing.",503);
  const releasePipeline=slotHeld?()=>{}:takePipelineSlot();
  if(!releasePipeline)throw new PipelineError("audio_extraction","Extractor busy. Retry when the current job finishes.",503);
  let release:(()=>void)|null=null;
  try {
  release=await reserveIpDailyRun(clientIp,founder);
  if(!release)throw new PipelineError("rate_limit","Daily free run limit reached.",429);
  // Private uploads/direct signed files are not cached or persisted in shared records.
  const audio=await normalize();
  const fileHash = kind==="upload" ? sha256Hex(audio.audioBuffer) : "";
  const transcription = await transcribeAudioWithGroq({
    audioBuffer: audio.audioBuffer,
    filename: audio.audioFilename,
    mimeType: audio.audioMimeType,
    audioEvidence: audio.audioEvidence,
  });

  const { analysis } = await analyzeTranscriptWithLLM({
    fullText: transcription.fullText,
    segments: transcription.segments,
    durationSeconds: transcription.durationSeconds,
  });

  let remixScripts: RemixScript[] = [];
  try {
    if (cleanEnv("SCRIPTX_AUTO_REMIX") !== "true") throw new Error("Automatic remix is disabled.");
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
    cache_key: kind==="upload"?`upload:${fileHash.slice(0,16)}`:undefined,
    video_id:kind==="upload"?fileHash.slice(0,16):null,
    source_url: null,
    canonical_url: null,
    platform:kind,
    title: cleanTitle,
    author_handle:kind==="upload"?"@local_upload":"@public_media",
    duration_seconds: transcription.durationSeconds,
    language: transcription.language,
    transcription_model: transcription.model,
    transcription_quality: transcription.quality,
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

  await recordSuccessfulIpDailyRun(clientIp,founder);
  return { result, wasCached: false };
  } finally { release?.(); releasePipeline(); }
}

export async function runRealFileUploadExtraction(file:File,clientIp:string,slotHeld=false,founder=false){
  const title=file.name.replace(/\.[^.]+$/,"").replace(/[_-]+/g," ").trim()||"Uploaded Media Clip";
  return runPrivateAudioExtraction(()=>normalizeUploadToAudio(file),clientIp,"upload",title,slotHeld,founder);
}