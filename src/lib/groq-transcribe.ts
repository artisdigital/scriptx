import { cleanEnv } from "./env";
import { isProviderUsable, MAX_TRANSCRIPTION_BYTES } from "./runtime-policy";
import type { TranscriptSegment, WordTimestamp } from "./types";
import { PipelineError } from "./url-resolver";

const GROQ_TRANSCRIPTIONS_URL =
  "https://api.groq.com/openai/v1/audio/transcriptions";
const GROQ_WHISPER_MODEL = "whisper-large-v3-turbo";

const OPENAI_TRANSCRIPTIONS_URL =
  "https://api.openai.com/v1/audio/transcriptions";
const OPENAI_WHISPER_MODEL = "whisper-1";

export interface WhisperTranscriptionResult {
  provider: "groq" | "openai";
  language: string;
  fullText: string;
  durationSeconds: number;
  words: WordTimestamp[];
  segments: TranscriptSegment[];
}

function getTranscriptionProvider(): {
  provider: "groq" | "openai";
  url: string;
  model: string;
  apiKey: string;
} | null {
  const groqKey = cleanEnv("GROQ_API_KEY");
  if (groqKey && isProviderUsable("groq")) {
    return {
      provider: "groq",
      url: GROQ_TRANSCRIPTIONS_URL,
      model: GROQ_WHISPER_MODEL,
      apiKey: groqKey,
    };
  }
  const openaiKey = cleanEnv("OPENAI_API_KEY");
  if (openaiKey && isProviderUsable("openai")) {
    return {
      provider: "openai",
      url: OPENAI_TRANSCRIPTIONS_URL,
      model: OPENAI_WHISPER_MODEL,
      apiKey: openaiKey,
    };
  }
  return null;
}

/**
 * Transcribes audio via Groq (`whisper-large-v3-turbo`) when GROQ_API_KEY is set,
 * automatically falling back to OpenAI Whisper (`whisper-1`) when OPENAI_API_KEY is set.
 * Ignores blank or placeholder values ("none", "null", "undefined").
 */
export async function transcribeAudioWithGroq(params: {
  audioBuffer: Buffer;
  filename: string;
  mimeType?: string;
  language?: string;
}): Promise<WhisperTranscriptionResult> {
  if (params.audioBuffer.length === 0 || params.audioBuffer.length > MAX_TRANSCRIPTION_BYTES) {
    throw new PipelineError("transcription", "Normalized audio is empty or exceeds 24 MB.", 413);
  }
  const target = getTranscriptionProvider();
  if (!target) {
    throw new PipelineError(
      "transcription",
      "Live transcription is disabled or its provider key is missing.",
      503,
      "Owner must verify provider entitlement and enable SCRIPTX_ENABLE_GROQ or SCRIPTX_ENABLE_OPENAI explicitly. No paid fallback is automatic."
    );
  }

  const form = new FormData();
  const blob = new Blob([new Uint8Array(params.audioBuffer)], {
    type: params.mimeType || "audio/mpeg",
  });
  form.append("file", blob, params.filename || "audio.mp3");
  form.append("model", target.model);
  form.append("response_format", "verbose_json");
  form.append("temperature", "0");
  form.append("timestamp_granularities[]", "word");
  form.append("timestamp_granularities[]", "segment");
  if (params.language) {
    form.append("language", params.language);
  }

  const signal = AbortSignal.timeout(90_000);

  let response: Response;
  try {
    response = await fetch(target.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${target.apiKey}`,
      },
      body: form,
      signal,
      cache: "no-store",
    });
  } catch (err) {
    throw new PipelineError("transcription", signal.aborted ? "Transcription timed out." : "Could not reach the configured transcription provider.", signal.aborted ? 504 : 502);
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    console.error(`[scriptx:transcription] provider HTTP ${response.status}`);
    throw new PipelineError(
      "transcription",
      `${target.provider === "groq" ? "Groq" : "OpenAI"} Whisper API returned HTTP ${response.status}.`,
      response.status === 401 ? 401 : response.status === 429 ? 429 : 502
    );
  }

  const payload = (await response.json()) as {
    language?: string;
    duration?: number;
    text?: string;
    words?: Array<{ word?: string; start?: number; end?: number }>;
    segments?: Array<{ id?: number; start?: number; end?: number; text?: string }>;
  };

  const fullText = String(payload.text || "").trim();
  const words: WordTimestamp[] = (payload.words || [])
    .map((w) => ({
      word: String(w.word || "").trim(),
      start: Number(Number(w.start || 0).toFixed(2)),
      end: Number(Number(w.end || 0).toFixed(2)),
    }))
    .filter((w) => w.word.length > 0);

  const segments: TranscriptSegment[] = (payload.segments || [])
    .map((s, idx) => ({
      id: typeof s.id === "number" ? s.id : idx,
      start: Number(Number(s.start || 0).toFixed(2)),
      end: Number(Number(s.end || 0).toFixed(2)),
      text: String(s.text || "").trim(),
    }))
    .filter((s) => s.text.length > 0);

  if (!fullText && segments.length === 0 && words.length === 0) {
    throw new PipelineError(
      "transcription",
      "No spoken words were detected in this video's audio track.",
      422,
      "The clip may contain only background music or silence."
    );
  }

  if (segments.length === 0 && words.length > 0) {
    const chunkSize = 12;
    for (let i = 0; i < words.length; i += chunkSize) {
      const chunk = words.slice(i, i + chunkSize);
      segments.push({
        id: Math.floor(i / chunkSize),
        start: chunk[0].start,
        end: chunk[chunk.length - 1].end,
        text: chunk.map((w) => w.word).join(" "),
      });
    }
  }

  const derivedDuration =
    Number(payload.duration || 0) ||
    words[words.length - 1]?.end ||
    segments[segments.length - 1]?.end ||
    0;

  return {
    provider: target.provider,
    language: String(payload.language || params.language || "en"),
    fullText: fullText || segments.map((s) => s.text).join(" "),
    durationSeconds: Number(derivedDuration.toFixed(2)),
    words,
    segments,
  };
}
