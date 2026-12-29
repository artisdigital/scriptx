export type Platform = "tiktok" | "instagram" | "youtube" | "facebook" | "x" | "reddit" | "vimeo" | "rumble" | "twitch" | "direct" | "upload";

export type SectionLabel = "Hook" | "Setup" | "Payoff" | "CTA";

export type PipelineStage =
  | "validation"
  | "rate_limit"
  | "url_resolution"
  | "audio_extraction"
  | "transcription"
  | "analysis"
  | "remix"
  | "batch";

export interface ApiErrorPayload {
  error: string;
  stage: PipelineStage;
  details?: string;
  rate_limit?: RateLimitInfo;
}

export interface WordTimestamp {
  word: string;
  start: number;
  end: number;
}

export interface TranscriptQualitySummary {
  version: "quality-v1";
  model: string;
  duration_seconds: number;
  active_seconds: number;
  peak_db: number;
  silence_intervals: number;
  segment_count: number;
  word_count: number;
  word_timing?: import("./transcript-quality").WordTimingDiagnostics;
  confidence: Record<string,{min:number;mean:number;max:number} | null>;
}

export interface TranscriptSegment {
  id: number;
  start: number;
  end: number;
  text: string;
  section?: SectionLabel;
  quality_version?: "quality-v1";
  quality_summary?: TranscriptQualitySummary;
}

export interface HookAnalysis {
  text: string;
  type: string;
  score: number;
  durationSeconds: number;
  reason: string;
}

export interface ViralSection {
  label: SectionLabel;
  start: number;
  end: number;
  summary: string;
  text: string;
  retentionNote: string;
}

export interface ViralAnalysis {
  hook: HookAnalysis;
  pacing_wpm: number;
  pacing_verdict: string;
  viral_score: number;
  sections: ViralSection[];
  retention_triggers: string[];
}

export interface RemixScript {
  id: string;
  angle: string;
  hook_type: string;
  hook: string;
  body: string;
  cta: string;
  full_script: string;
  estimated_seconds: number;
  target_wpm: number;
}

export interface RateLimitInfo {
  limit: number;
  used: number;
  remaining: number;
  cached_bypass?: boolean;
  unlimited?: boolean;
  founder?: boolean;
}

export interface ScriptXResult {
  id: string;
  normalized_url_hash: string;
  cache_key?: string;
  video_id?: string | null;
  source_url: string | null;
  canonical_url: string | null;
  platform: Platform;
  title: string;
  author_handle: string;
  thumbnail_url?: string | null;
  duration_seconds: number;
  language: string;
  transcription_model?: string;
  transcription_quality?: TranscriptQualitySummary;
  long_chunks?: Array<{start:number;end:number;status:"verified"|"inaudible";quality?:TranscriptQualitySummary}>;
  full_text: string;
  words: WordTimestamp[];
  segments: TranscriptSegment[];
  analysis: ViralAnalysis;
  remix_scripts: RemixScript[];
  cached: boolean;
  cache_hit_count: number;
  mode: "live" | "demo";
  demo_id?: string;
  rate_limit?: RateLimitInfo;
  created_at: string;
}

export interface HookVaultItem {
  id: string;
  transcript_id: string | null;
  platform: Platform;
  source_url: string | null;
  hook_text: string;
  hook_type: string;
  hook_score: number;
  pacing_wpm: number;
  niche_tags: string[];
  created_at: string;
}

export type BatchItemStatus = "queued" | "processing" | "completed" | "failed";

export interface BatchItem {
  id: string;
  position: number;
  source_url: string;
  canonical_url?: string;
  platform: Platform | "unknown";
  status: BatchItemStatus;
  was_cached: boolean;
  error_stage?: PipelineStage;
  error_message?: string;
  error_details?: string;
  result?: ScriptXResult;
}

export interface BatchJob {
  id: string;
  access_token?: string;
  status: "queued" | "processing" | "completed" | "partial" | "failed";
  total_urls: number;
  completed_urls: number;
  failed_urls: number;
  cached_hits: number;
  items: BatchItem[];
  created_at: string;
  completed_at?: string;
}
