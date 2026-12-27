import type { TranscriptSegment, WordTimestamp } from "./types";
import { PipelineError } from "./url-resolver";

const GROQ_TRANSCRIPTIONS_URL =
  "https://api.groq.com/openai/v1/audio/transcriptions";
const GROQ_WHISPER_MODEL = "whisper-large-v3-turbo";

export interface GroqTranscriptionResult {
  language: string;
  fullText: string;
  durationSeconds: number;
  words: WordTimestamp[];
  segments: TranscriptSegment[];
}

export async function transcribeAudioWithGroq(params: {
  audioBuffer: Buffer;
  filename: string;
  mimeType?: string;
  language?: string;
}): Promise<GroqTranscriptionResult> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw new PipelineError(
      "transcription",
      "GROQ_API_KEY is not configured on the server.",
      503,
      "Set the GROQ_API_KEY environment variable (in .env, Docker -e GROQ_API_KEY=..., or your host dashboard) to enable Groq Whisper (whisper-large-v3-turbo) speech-to-text transcription."
    );
  }

  const form = new FormData();
  const blob = new Blob([new Uint8Array(params.audioBuffer)], {
    type: params.mimeType || "audio/mpeg",
  });
  form.append("file", blob, params.filename || "audio.mp3");
  form.append("model", GROQ_WHISPER_MODEL);
  form.append("response_format", "verbose_json");
  form.append("temperature", "0");
  form.append("timestamp_granularities[]", "word");
  form.append("timestamp_granularities[]", "segment");
  if (params.language) {
    form.append("language", params.language);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);

  let response: Response;
  try {
    response = await fetch(GROQ_TRANSCRIPTIONS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: form,
      signal: controller.signal,
      cache: "no-store",
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new PipelineError(
      "transcription",
      "Failed to connect to Groq Speech-to-Text API.",
      502,
      msg
    );
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const errBody = await response.text().catch(() => "");
    console.error(`[scriptx:groq-whisper] HTTP ${response.status}:`, errBody.slice(0, 500));
    throw new PipelineError(
      "transcription",
      `Groq Whisper API returned HTTP ${response.status}.`,
      response.status === 401 ? 401 : 502,
      errBody.slice(0, 400)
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

  let segments: TranscriptSegment[] = (payload.segments || [])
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

  // Fallback segment builder strictly from real Whisper words if segments array was empty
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
    language: String(payload.language || params.language || "en"),
    fullText: fullText || segments.map((s) => s.text).join(" "),
    durationSeconds: Number(derivedDuration.toFixed(2)),
    words,
    segments,
  };
}
