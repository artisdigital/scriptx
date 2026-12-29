"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  FileAudio,
  Layers,
  Link2,
  Loader2,
  UploadCloud,
} from "lucide-react";
import type { ApiErrorPayload, RateLimitInfo, ScriptXResult } from "@/lib/types";
import { ResultsWorkspace } from "./ResultsWorkspace";

export interface SamplePreset {
  demoId: string;
  label: string;
  url: string;
}

interface ScriptXStudioProps {
  headline?: string;
  subheadline?: string;
  placeholder?: string;
  samples?: SamplePreset[];
  defaultPlatformHint?: string;
}

const DEFAULT_SAMPLES: SamplePreset[] = [
  {
    demoId: "tiktok-viral-hook",
    label: "TikTok Viral Hook",
    url: "https://www.tiktok.com/@maya.growthlab/video/741902837192014",
  },
  {
    demoId: "instagram-reels-teardown",
    label: "Instagram Reels Teardown",
    url: "https://www.instagram.com/reel/C8xK2p9vLmQ/",
  },
  {
    demoId: "youtube-shorts-audit",
    label: "YouTube Shorts Audit",
    url: "https://www.youtube.com/shorts/dQw9RetentionX",
  },
];

export function ScriptXStudio({
  headline = "Analyze public video and audio.",
  subheadline = "Paste a TikTok, Instagram Reels, YouTube Shorts, or Facebook link—or drop an MP3/MP4 clip—for word-level transcripts, 0–3s hook scoring, pacing telemetry, and instant script remixes.",
  placeholder = "Paste a supported public video or HTTPS media file URL...",
  samples = DEFAULT_SAMPLES,
}: ScriptXStudioProps) {
  const [urlInput, setUrlInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingStage, setLoadingStage] = useState("Resolving URL redirects...");
  const [error, setError] = useState<ApiErrorPayload | null>(null);
  const [result, setResult] = useState<ScriptXResult | null>(null);
  const [rateLimit, setRateLimit] = useState<RateLimitInfo>({
    limit: 3,
    used: 0,
    remaining: 3,
  });
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/extract");
        if (res.ok) {
          const data = (await res.json()) as { rate_limit?: RateLimitInfo };
          if (data.rate_limit) setRateLimit(data.rate_limit);
        }
      } catch {
        // keep defaults
      }
    })();
  }, []);

  const runExtractionRequest = async (
    payload: { url: string } | { demoId: string },
    stageLabel: string
  ) => {
    setLoading(true);
    setError(null);
    setLoadingStage(stageLabel);

    const stageTimer =
      "url" in payload
        ? setTimeout(
            () =>
              setLoadingStage(
                "Extracting audio stream & transcribing word timestamps..."
              ),
            1200
          )
        : null;

    try {
      const res = await fetch("/api/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const rawText = await res.text();
      let data: (ScriptXResult & Partial<ApiErrorPayload>) | null = null;
      try {
        data = JSON.parse(rawText);
      } catch {
        data = null;
      }

      if (data?.rate_limit) {
        setRateLimit(data.rate_limit);
      }

      if (!res.ok || !data || data.error) {
        setError({
          error: data?.error || `Extraction failed (HTTP ${res.status}).`,
          stage: data?.stage || "audio_extraction",
          details: data?.details,
        });
        return;
      }

      setResult(data);
    } catch (err) {
      setError({
        error:
          err instanceof Error ? err.message : "Could not reach the extraction API.",
        stage: "audio_extraction",
      });
    } finally {
      if (stageTimer) clearTimeout(stageTimer);
      setLoading(false);
    }
  };

  const handleFileUpload = async (file: File) => {
    setLoading(true);
    setError(null);
    setLoadingStage(`Uploading ${file.name} & transcribing word timestamps...`);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch("/api/extract", {
        method: "POST",
        body: formData,
      });

      const rawText = await res.text();
      let data: (ScriptXResult & Partial<ApiErrorPayload>) | null = null;
      try {
        data = JSON.parse(rawText);
      } catch {
        data = null;
      }

      if (data?.rate_limit) {
        setRateLimit(data.rate_limit);
      }

      if (!res.ok || !data || data.error) {
        setError({
          error: data?.error || `Upload failed (HTTP ${res.status}).`,
          stage: data?.stage || "transcription",
          details: data?.details,
        });
        return;
      }

      setResult(data);
    } catch (err) {
      setError({
        error: err instanceof Error ? err.message : "File upload failed.",
        stage: "transcription",
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setError({
        error: "Paste a TikTok, Instagram Reels, YouTube Shorts, or Facebook URL to begin.",
        stage: "validation",
      });
      return;
    }
    void runExtractionRequest(
      { url: trimmed },
      "Resolving redirects & checking canonical cache..."
    );
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleFileUpload(file);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-10 sm:pt-14 pb-16">
      {/* Hero Header */}
      <div className="max-w-3xl mx-auto text-center space-y-4">
        <h1 className="text-3xl sm:text-5xl font-semibold tracking-[-0.03em] text-white leading-[1.08]">
          {headline}
        </h1>
        <p className="text-sm sm:text-base text-zinc-400 leading-relaxed max-w-2xl mx-auto">
          {subheadline}
        </p>
      </div>

      {/* Zero-Login Instant Tool Surface */}
      <div className="max-w-3xl mx-auto mt-8 space-y-4">
        <form
          onSubmit={handleSubmit}
          className="rounded-2xl bg-[#0B1015] border border-white/[0.1] p-2 shadow-[0_20px_60px_-25px_rgba(0,0,0,0.85)] focus-within:border-emerald-500/50 transition-colors"
        >
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <div className="relative flex-1 flex items-center">
              <Link2 className="w-4 h-4 text-zinc-500 absolute left-3.5 pointer-events-none" />
              <input
                id="hero-url-input"
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder={placeholder}
                aria-label="Short-form video URL"
                className="w-full bg-transparent pl-10 pr-3 py-3 text-sm sm:text-base text-white placeholder:text-zinc-500 focus:outline-none"
              />
            </div>
            <button
              id="extract-submit-btn"
              type="submit"
              disabled={loading}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-[#04130D] font-semibold text-sm px-5 py-3 transition-colors shrink-0 cursor-pointer"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Analyzing</span>
                </>
              ) : (
                <>
                  <span>Extract Script</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </div>
        </form>

        {/* Free Run Quota + Explicit Instant Demo Buttons */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-1">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-zinc-500 mr-1">Try instant demo:</span>
            {samples.map((sample) => (
              <button
                key={sample.demoId}
                type="button"
                disabled={loading}
                onClick={() => {
                  setUrlInput(sample.url);
                  void runExtractionRequest(
                    { demoId: sample.demoId },
                    `Loading "${sample.label}" interactive demo...`
                  );
                }}
                className="px-2.5 py-1 rounded-md bg-[#0E141A] border border-white/[0.08] text-zinc-300 hover:text-emerald-300 hover:border-emerald-500/35 transition-colors cursor-pointer"
              >
                {sample.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 text-xs font-mono text-zinc-400 shrink-0">
            <span className="w-2 h-2 rounded-full bg-emerald-400" />
            <span>
              {rateLimit.remaining}/{rateLimit.limit} free runs left today
            </span>
          </div>
        </div>

        {/* Drag-and-Drop Direct MP3 / MP4 / WAV Upload Zone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          id="file-upload-dropzone"
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          className={`rounded-xl border border-dashed px-4 py-3.5 flex flex-col sm:flex-row items-center justify-between gap-3 transition-colors cursor-pointer ${
            dragActive
              ? "border-emerald-400 bg-emerald-500/10"
              : "border-white/[0.1] bg-[#090D11]/80 hover:border-white/[0.2]"
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".mp3,.mp4,.wav,.m4a,.mov,.webm,.aac,.ogg,.flac"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleFileUpload(file);
              e.target.value = "";
            }}
          />
          <div className="flex items-center gap-3">
            <span className="w-9 h-9 rounded-lg bg-white/[0.04] border border-white/[0.08] flex items-center justify-center text-emerald-400 shrink-0">
              <UploadCloud className="w-4 h-4" />
            </span>
            <div className="text-left">
              <p className="text-xs font-medium text-zinc-200">
                Drop an MP3, MP4, or WAV file here, or click to browse
              </p>
              <p className="text-[11px] text-zinc-500">
                Up to 50 MB • Word-level timestamps &amp; viral structure X-Ray
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs shrink-0">
            <span className="inline-flex items-center gap-1 text-zinc-400 font-mono text-[11px]">
              <FileAudio className="w-3.5 h-3.5 text-zinc-500" />
              MP3 • MP4 • WAV
            </span>
            <Link
              href="/batch"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 font-medium"
            >
              <Layers className="w-3.5 h-3.5" />
              Batch 25 URLs →
            </Link>
          </div>
        </div>

        {/* Status / Structured Error Feedback */}
        {loading && (
          <div className="rounded-xl bg-[#0D1419] border border-emerald-500/25 px-4 py-3 flex items-center gap-3 text-xs text-emerald-200">
            <Loader2 className="w-4 h-4 text-emerald-400 animate-spin shrink-0" />
            <span>{loadingStage}</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl bg-rose-950/35 border border-rose-500/35 px-4 py-3.5 space-y-1.5 text-xs text-rose-100"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-rose-200">
                    {error.error}
                  </span>
                  <span className="font-mono text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30">
                    stage: {error.stage}
                  </span>
                </div>
                {error.details && (
                  <p className="text-[11px] font-mono text-rose-300/85 break-words leading-relaxed">
                    {error.details}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Results Workspace OR Concise Value Strip before first run */}
      {result ? (
        <ResultsWorkspace result={result} onResultChange={setResult} />
      ) : (
        <div className="max-w-5xl mx-auto mt-14 grid grid-cols-1 md:grid-cols-3 gap-4">
          {[
            {
              title: "Word-Level Precision",
              desc: "Every spoken word carries exact start and end timecodes. Export clean SRT, VTT, TXT, or Markdown in one click.",
            },
            {
              title: "Viral X-Ray Telemetry",
              desc: "Automatic 0–3s hook classification, pacing WPM scoring, and Hook → Setup → Payoff → CTA timeline mapping.",
            },
            {
              title: "Zero-Cost Duplicate Cache",
              desc: "Re-running any previously analyzed video ID—even via shortened share links—serves instantly from cache without burning runs.",
            },
          ].map((item) => (
            <div
              key={item.title}
              className="rounded-2xl bg-[#0A0F14] border border-white/[0.07] p-5 space-y-2"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                {item.title}
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">{item.desc}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
