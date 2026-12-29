"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Download,
  Layers,
  Loader2,
  Play,
  Sparkles,
  Trash2,
  Zap,
} from "lucide-react";
import { exportBatchToCSV, triggerFileDownload } from "@/lib/exporters";
import type { BatchJob } from "@/lib/types";
import { getPlatformLabel, parseBatchInput } from "@/lib/url-utils";

const SAMPLE_BATCH_URLS = [
  "https://www.tiktok.com/@maya.growthlab/video/741902837192014",
  "https://www.instagram.com/reel/C8xK2p9vLmQ/?igsh=demo123",
  "https://youtube.com/shorts/dQw9RetentionX",
  "https://www.facebook.com/reel/982341902834",
  "https://www.tiktok.com/@devon.edits/video/742019283746100",
  "https://www.tiktok.com/@maya.growthlab/video/741902837192014?utm_source=copy",
].join("\n");

export function BatchWorkspace() {
  const [rawUrls, setRawUrls] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<BatchJob | null>(null);
  const [jobAccessToken,setJobAccessToken]=useState("");
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);

  const parsedUrls = useMemo(() => parseBatchInput(rawUrls), [rawUrls]);
  const overLimit = parsedUrls.length > 25;

  // Poll active background queue until completed/partial/failed
  useEffect(() => {
    if (!job || (job.status !== "queued" && job.status !== "processing")) {
      return;
    }
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/batch/${job.id}`,{headers:{"X-Batch-Token":jobAccessToken}});
        if (res.ok) {
          const data = (await res.json()) as { job?: BatchJob };
          if (data.job) setJob(data.job);
        }
      } catch {
        // retry on next tick
      }
    }, 450);

    return () => clearInterval(interval);
  }, [job,jobAccessToken]);

  const handleStartBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedUrls.length === 0) {
      setError("Paste at least one supported public platform URL.");
      return;
    }
    if (overLimit) {
      setError("Batch Mode supports up to 25 URLs per run. Trim the list to 25 or fewer.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setExpandedItemId(null);

    try {
      const res = await fetch("/api/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls: parsedUrls }),
      });
      const rawText = await res.text();
      let data: { job?: BatchJob; error?: string; access_token?:string } | null = null;
      try {
        data = JSON.parse(rawText);
      } catch {
        data = null;
      }
      if (!res.ok || !data?.job) {
        throw new Error(data?.error || `Failed to enqueue batch job (HTTP ${res.status}).`);
      }
      setJobAccessToken(data.access_token||"");
      setJob(data.job);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start batch run.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportCsv = () => {
    if (!job) return;
    const csv = exportBatchToCSV(job.items);
    triggerFileDownload(
      `scriptx-batch-${job.id.slice(0, 8)}.csv`,
      csv,
      "text/csv;charset=utf-8"
    );
  };

  const progressPct = job
    ? Math.round(
        ((job.completed_urls + job.failed_urls) / Math.max(job.total_urls, 1)) * 100
      )
    : 0;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-10 sm:pt-14 pb-16 space-y-8">
      {/* Header */}
      <div className="max-w-3xl space-y-3">
        <div className="inline-flex items-center gap-2 text-xs font-mono text-emerald-400">
          <Layers className="w-4 h-4" />
          <span>BATCH INTELLIGENCE QUEUE • UP TO 25 URLS</span>
        </div>
        <h1 className="text-3xl sm:text-4xl font-semibold tracking-[-0.03em] text-white">
          Batch extract up to 25 viral scripts at once.
        </h1>
        <p className="text-sm sm:text-base text-zinc-400 leading-relaxed">
          Paste a competitor list or campaign swipe file. ScriptX normalizes every URL, serves duplicates at $0 from cache, scores every 0–3s hook, and exports a clean CSV ready for Notion or Airtable.
        </p>
      </div>

      {/* Input Card */}
      <form
        onSubmit={handleStartBatch}
        className="rounded-2xl bg-[#0B1015] border border-white/[0.08] p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label
            htmlFor="batch-urls-textarea"
            className="text-xs font-semibold uppercase tracking-wider text-zinc-300"
          >
            Short-Form Video URLs (one per line)
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              id="load-sample-batch-btn"
              onClick={() => {
                setRawUrls(SAMPLE_BATCH_URLS);
                setError(null);
              }}
              className="text-xs font-medium text-emerald-400 hover:text-emerald-300 cursor-pointer"
            >
              Load 6 sample URLs (incl. 1 duplicate)
            </button>
            {rawUrls && (
              <button
                type="button"
                onClick={() => setRawUrls("")}
                className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-300 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear
              </button>
            )}
          </div>
        </div>

        <textarea
          id="batch-urls-textarea"
          rows={7}
          value={rawUrls}
          onChange={(e) => setRawUrls(e.target.value)}
          placeholder={
            "https://www.tiktok.com/@creator/video/...\nhttps://www.instagram.com/reel/...\nhttps://youtube.com/shorts/..."
          }
          className="w-full rounded-xl bg-[#06080A] border border-white/[0.1] p-4 font-mono text-xs sm:text-sm text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500/60 resize-y"
        />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs font-mono">
            <span className={overLimit ? "text-rose-400 font-semibold" : "text-zinc-400"}>
              {parsedUrls.length} / 25 URLs detected
            </span>
            <span className="text-zinc-600">•</span>
            <span className="text-zinc-500">
              Duplicate URLs auto-deduplicated ($0)
            </span>
          </div>

          <button
            type="submit"
            id="run-batch-btn"
            disabled={submitting || parsedUrls.length === 0 || overLimit}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-[#04130D] font-semibold text-sm px-5 py-2.5 transition-colors cursor-pointer"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Queuing Batch...
              </>
            ) : (
              <>
                <Play className="w-4 h-4 fill-current" />
                Process Batch ({parsedUrls.length})
              </>
            )}
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl bg-rose-950/35 border border-rose-500/35 px-4 py-3 flex items-center gap-2 text-xs text-rose-200"
          >
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </form>

      {/* Live Queue Progress & Results Table */}
      {job && (
        <section className="rounded-2xl bg-[#0B1015] border border-white/[0.08] overflow-hidden">
          <div className="px-5 py-4 border-b border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1.5 flex-1">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="font-mono uppercase px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  {job.status}
                </span>
                <span className="font-mono text-zinc-300">
                  {job.completed_urls + job.failed_urls}/{job.total_urls} processed ({progressPct}%)
                </span>
                {job.cached_hits > 0 && (
                  <span className="inline-flex items-center gap-1 font-mono text-emerald-400">
                    <Zap className="w-3.5 h-3.5" />
                    {job.cached_hits} cache hit{job.cached_hits === 1 ? "" : "s"} ($0)
                  </span>
                )}
              </div>

              <div className="h-1.5 w-full max-w-md rounded-full bg-white/[0.07] overflow-hidden">
                <div
                  className="h-full bg-emerald-400 transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>

            <button
              type="button"
              id="export-batch-csv-btn"
              onClick={handleExportCsv}
              disabled={job.completed_urls === 0}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.07] hover:bg-emerald-500 hover:text-[#04130D] disabled:opacity-40 text-white text-xs font-semibold border border-white/[0.1] transition-colors cursor-pointer shrink-0"
            >
              <Download className="w-4 h-4" />
              Export All Hooks &amp; Scripts (CSV)
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/[0.07] text-[11px] uppercase tracking-wider text-zinc-500 bg-[#080C10]">
                  <th className="py-3 px-4 font-medium">#</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium">Platform</th>
                  <th className="py-3 px-4 font-medium">0–3s Hook &amp; URL</th>
                  <th className="py-3 px-4 font-medium text-right">Hook Score</th>
                  <th className="py-3 px-4 font-medium text-right">WPM</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] text-xs">
                {job.items.map((item) => {
                  const isExpanded = expandedItemId === item.id;
                  return (
                    <tr
                      key={item.id}
                      onClick={() =>
                        item.result &&
                        setExpandedItemId(isExpanded ? null : item.id)
                      }
                      className={`transition-colors ${
                        item.result
                          ? "hover:bg-white/[0.03] cursor-pointer"
                          : ""
                      }`}
                    >
                      <td className="py-3.5 px-4 font-mono text-zinc-500 align-top">
                        {item.position}
                      </td>
                      <td className="py-3.5 px-4 align-top whitespace-nowrap">
                        {item.status === "completed" && (
                          <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Done
                            {item.was_cached && (
                              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                                $0
                              </span>
                            )}
                          </span>
                        )}
                        {item.status === "processing" && (
                          <span className="inline-flex items-center gap-1.5 text-amber-300">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            Running
                          </span>
                        )}
                        {item.status === "queued" && (
                          <span className="inline-flex items-center gap-1.5 text-zinc-500">
                            <Clock className="w-3.5 h-3.5" />
                            Queued
                          </span>
                        )}
                        {item.status === "failed" && (
                          <span className="inline-flex items-center gap-1.5 text-rose-400">
                            <AlertCircle className="w-3.5 h-3.5" />
                            Failed
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-zinc-300 align-top whitespace-nowrap">
                        {getPlatformLabel(item.platform)}
                      </td>
                      <td className="py-3.5 px-4 align-top max-w-lg">
                        {item.result ? (
                          <div className="space-y-1">
                            <p className="text-zinc-100 font-medium leading-relaxed">
                              &ldquo;{item.result.analysis.hook.text}&rdquo;
                            </p>
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                              <span className="text-emerald-400/90">
                                {item.result.analysis.hook.type}
                              </span>
                              <span>•</span>
                              <span className="truncate max-w-xs font-mono">
                                {item.source_url}
                              </span>
                            </div>
                            {isExpanded && (
                              <div className="mt-3 rounded-lg bg-[#070A0D] border border-white/[0.08] p-3 space-y-2 text-zinc-300">
                                <div className="flex items-center gap-1.5 text-[11px] font-mono text-emerald-400">
                                  <Sparkles className="w-3 h-3" />
                                  Full Transcript
                                </div>
                                <p className="leading-relaxed">
                                  {item.result.full_text}
                                </p>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="space-y-0.5">
                            <p className="font-mono text-zinc-400 truncate max-w-md">
                              {item.source_url}
                            </p>
                            {item.error_message && (
                              <div className="space-y-0.5">
                                <p className="text-rose-400 text-[11px] font-medium">
                                  {item.error_stage ? `[${item.error_stage}] ` : ""}
                                  {item.error_message}
                                </p>
                                {item.error_details && (
                                  <p className="text-rose-300/75 text-[10px] font-mono break-words">
                                    {item.error_details}
                                  </p>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-right align-top text-white">
                        {item.result ? `${item.result.analysis.hook.score}/100` : "—"}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-right align-top text-zinc-300">
                        {item.result ? `${item.result.analysis.pacing_wpm}` : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
