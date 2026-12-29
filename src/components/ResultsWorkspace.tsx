"use client";

import { useMemo, useState } from "react";
import {
  Bookmark,
  BookmarkCheck,
  Check,
  Copy,
  Download,
  FileText,
  Radar,
  Search,
  Sparkles,
  Zap,
} from "lucide-react";
import {
  exportToMarkdown,
  exportToSRT,
  exportToTXT,
  exportToVTT,
  formatClock,
  formatPreciseClock,
  triggerFileDownload,
} from "@/lib/exporters";
import type { RemixScript, ScriptXResult, SectionLabel } from "@/lib/types";
import { getPlatformLabel } from "@/lib/url-utils";
import { RemixPanel } from "./RemixPanel";
import { ViralXRayPanel } from "./ViralXRayPanel";

interface ResultsWorkspaceProps {
  result: ScriptXResult;
  onResultChange: (updated: ScriptXResult) => void;
}

export function ResultsWorkspace({
  result,
  onResultChange,
}: ResultsWorkspaceProps) {
  const [rightTab, setRightTab] = useState<"xray" | "remix">("xray");
  const [transcriptView, setTranscriptView] = useState<"segments" | "words">("segments");
  const [searchQuery, setSearchQuery] = useState("");
  const [activeSection, setActiveSection] = useState<SectionLabel | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [savedToVault, setSavedToVault] = useState(false);

  const filteredSegments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return result.segments.filter((seg) => {
      if (activeSection && seg.section !== activeSection) return false;
      if (q && !seg.text.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [result.segments, searchQuery, activeSection]);

  const copyText = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const slug = result.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "scriptx-transcript";

  const handleSaveHook = async () => {
    try {
      const res = await fetch("/api/vault", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transcript_id: result.id,
          platform: result.platform,
          source_url: result.canonical_url,
          hook_text: result.analysis.hook.text,
          hook_type: result.analysis.hook.type,
          hook_score: result.analysis.hook.score,
          pacing_wpm: result.analysis.pacing_wpm,
          niche_tags: [result.platform],
        }),
      });
      if (res.ok) {
        setSavedToVault(true);
        window.dispatchEvent(new CustomEvent("scriptx:vault-updated"));
      }
    } catch {
      // ignore
    }
  };

  const handleRemixesUpdated = (remixes: RemixScript[]) => {
    onResultChange({
      ...result,
      remix_scripts: remixes,
    });
  };

  return (
    <section
      id="results-workspace"
      aria-label="Transcript and Viral Intelligence Workspace"
      className="mt-10 space-y-5"
    >
      {/* Top Result Metadata Strip */}
      <div className="rounded-2xl bg-[#0B1015] border border-white/[0.08] px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono uppercase tracking-wider px-2 py-0.5 rounded bg-white/[0.07] text-zinc-200">
              {getPlatformLabel(result.platform)}
            </span>
            <span className="text-zinc-400">{result.author_handle}</span>
            <span className="text-zinc-600">•</span>
            <span className="font-mono text-zinc-400">
              {formatClock(result.duration_seconds)}
            </span>
            {result.mode === "demo" && (
              <span className="inline-flex items-center gap-1 font-mono text-[11px] px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                Interactive Demo Sample
              </span>
            )}
            {result.mode === "live" && result.cached && (
              <span className="inline-flex items-center gap-1 font-mono text-[11px] px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                <Zap className="w-3 h-3" />
                Instant Cache Hit • $0 Cost
              </span>
            )}
          </div>
          <h2 className="text-lg sm:text-xl font-semibold text-white tracking-tight truncate">
            {result.title}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            id="save-hook-vault-btn"
            onClick={() => void handleSaveHook()}
            disabled={savedToVault}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
              savedToVault
                ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-300"
                : "bg-[#11171D] border-white/[0.1] text-zinc-200 hover:border-emerald-500/40"
            }`}
          >
            {savedToVault ? (
              <>
                <BookmarkCheck className="w-3.5 h-3.5 text-emerald-400" />
                Saved to Vault
              </>
            ) : (
              <>
                <Bookmark className="w-3.5 h-3.5 text-emerald-400" />
                Save Hook
              </>
            )}
          </button>

          <button
            type="button"
            id="copy-full-transcript-btn"
            onClick={() => void copyText("full", result.full_text)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-emerald-500 hover:bg-emerald-400 text-[#04130D] transition-colors cursor-pointer"
          >
            {copiedKey === "full" ? (
              <>
                <Check className="w-3.5 h-3.5" />
                Copied Full Script
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copy Full Script
              </>
            )}
          </button>
        </div>
      </div>

      {/* Split-Screen Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT PANE: Timestamped Transcript + Exports */}
        <div className="lg:col-span-7 rounded-2xl bg-[#0B1015] border border-white/[0.08] overflow-hidden flex flex-col">
          {/* Transcript Toolbar */}
          <div className="px-5 py-3.5 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 bg-[#070A0D] p-1 rounded-lg border border-white/[0.07]">
              <button
                type="button"
                onClick={() => setTranscriptView("segments")}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  transcriptView === "segments"
                    ? "bg-white/[0.1] text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                Timeline ({result.segments.length})
              </button>
              <button
                type="button"
                onClick={() => setTranscriptView("words")}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  transcriptView === "words"
                    ? "bg-white/[0.1] text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {result.transcription_quality?.word_timing?.mode==="segments_only"?"Word timing unavailable":`Word Timestamps (${result.words.length})`}
              </button>
            </div>

            {/* Export Buttons: SRT / VTT / TXT / MD */}
            <div className="flex items-center gap-1.5" aria-label="Export transcript">
              <span className="text-[11px] text-zinc-500 mr-1 hidden sm:inline-flex items-center gap-1">
                <Download className="w-3 h-3" />
                Export
              </span>
              {(
                [
                  {
                    id: "srt",
                    label: "SRT",
                    action: () =>
                      triggerFileDownload(
                        `${slug}.srt`,
                        exportToSRT(result.segments),
                        "text/plain;charset=utf-8"
                      ),
                  },
                  {
                    id: "vtt",
                    label: "VTT",
                    action: () =>
                      triggerFileDownload(
                        `${slug}.vtt`,
                        exportToVTT(result.segments),
                        "text/vtt;charset=utf-8"
                      ),
                  },
                  {
                    id: "txt",
                    label: "TXT",
                    action: () =>
                      triggerFileDownload(
                        `${slug}.txt`,
                        exportToTXT(result),
                        "text/plain;charset=utf-8"
                      ),
                  },
                  {
                    id: "md",
                    label: "MD",
                    action: () =>
                      triggerFileDownload(
                        `${slug}.md`,
                        exportToMarkdown(result),
                        "text/markdown;charset=utf-8"
                      ),
                  },
                ] as const
              ).map((exp) => (
                <button
                  key={exp.id}
                  id={`export-${exp.id}-btn`}
                  type="button"
                  onClick={exp.action}
                  className="font-mono text-[11px] px-2.5 py-1 rounded-md bg-[#11171D] border border-white/[0.08] text-zinc-300 hover:text-emerald-300 hover:border-emerald-500/40 transition-colors cursor-pointer"
                >
                  .{exp.label}
                </button>
              ))}
            </div>
          </div>

          {/* Search & Filter Row */}
          <div className="px-5 py-3 border-b border-white/[0.06] flex flex-wrap items-center gap-2.5 bg-[#090D11]">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search spoken lines..."
                className="w-full rounded-lg bg-[#06080A] border border-white/[0.08] pl-8 pr-3 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/50"
              />
            </div>

            {activeSection && (
              <span className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                Section: {activeSection}
                <button
                  type="button"
                  onClick={() => setActiveSection(null)}
                  className="text-emerald-200 hover:text-white cursor-pointer"
                  aria-label="Clear section filter"
                >
                  ×
                </button>
              </span>
            )}
          </div>

          {/* Transcript Body */}
          <div className="p-5 max-h-[620px] overflow-y-auto">
            {transcriptView === "segments" ? (
              <div className="space-y-2.5">
                {filteredSegments.length === 0 ? (
                  <p className="text-sm text-zinc-500 py-8 text-center">
                    No lines match your current filter.
                  </p>
                ) : (
                  filteredSegments.map((seg) => {
                    const key = `seg-${seg.id}`;
                    return (
                      <div
                        key={seg.id}
                        onClick={() =>
                          void copyText(
                            key,
                            `[${formatClock(seg.start)}] ${seg.text}`
                          )
                        }
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            void copyText(
                              key,
                              `[${formatClock(seg.start)}] ${seg.text}`
                            );
                          }
                        }}
                        className="group rounded-xl bg-[#0F151B] hover:bg-[#131B23] border border-white/[0.06] hover:border-emerald-500/30 p-3.5 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] text-emerald-400">
                              {formatPreciseClock(seg.start)} →{" "}
                              {formatPreciseClock(seg.end)}
                            </span>
                            {seg.section && (
                              <span className="text-[10px] font-medium uppercase tracking-wider px-1.5 py-0.5 rounded bg-white/[0.06] text-zinc-300">
                                {seg.section}
                              </span>
                            )}
                          </div>
                          <span className="text-[11px] text-zinc-500 group-hover:text-emerald-400 inline-flex items-center gap-1 transition-colors">
                            {copiedKey === key ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                Click to copy
                              </>
                            )}
                          </span>
                        </div>
                        <p className="text-sm text-zinc-100 leading-relaxed">
                          {seg.text}
                        </p>
                      </div>
                    );
                  })
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-zinc-400 flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-emerald-400" />
                  Hover any word to inspect its exact start–end timecode. Click to copy.
                </p>
                <div className="flex flex-wrap gap-1.5 leading-loose">
                  {result.words
                    .filter((w) =>
                      searchQuery.trim()
                        ? w.word
                            .toLowerCase()
                            .includes(searchQuery.trim().toLowerCase())
                        : true
                    )
                    .map((w, idx) => (
                      <button
                        key={`${w.start}-${idx}`}
                        type="button"
                        onClick={() =>
                          void copyText(
                            `w-${idx}`,
                            `${w.word} (${w.start.toFixed(2)}s)`
                          )
                        }
                        title={`${w.start.toFixed(2)}s – ${w.end.toFixed(2)}s`}
                        className={`inline-flex items-baseline gap-1 px-2 py-1 rounded-md text-xs border transition-colors cursor-pointer ${
                          w.start < 3
                            ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-100 hover:bg-emerald-500/20"
                            : "bg-[#11171D] border-white/[0.07] text-zinc-200 hover:border-white/[0.2]"
                        }`}
                      >
                        <span>{w.word}</span>
                        <span className="font-mono text-[10px] text-zinc-500">
                          {w.start.toFixed(1)}s
                        </span>
                      </button>
                    ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT PANE: Viral X-Ray & Remix Tabs */}
        <div className="lg:col-span-5 rounded-2xl bg-[#0B1015] border border-white/[0.08] overflow-hidden">
          <div className="p-2 border-b border-white/[0.08] grid grid-cols-2 gap-1.5 bg-[#090D11]">
            <button
              type="button"
              id="tab-viral-xray"
              onClick={() => setRightTab("xray")}
              className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                rightTab === "xray"
                  ? "bg-[#141C24] text-white border border-white/[0.1]"
                  : "text-zinc-400 hover:text-zinc-200 border border-transparent"
              }`}
            >
              <Radar className="w-4 h-4 text-emerald-400" />
              Viral X-Ray
            </button>
            <button
              type="button"
              id="tab-remix-scripts"
              onClick={() => setRightTab("remix")}
              className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                rightTab === "remix"
                  ? "bg-[#141C24] text-white border border-white/[0.1]"
                  : "text-zinc-400 hover:text-zinc-200 border border-transparent"
              }`}
            >
              <Sparkles className="w-4 h-4 text-emerald-400" />
              Remix ({result.remix_scripts.length})
            </button>
          </div>

          <div className="p-4 sm:p-5 max-h-[640px] overflow-y-auto">
            {rightTab === "xray" ? (
              <ViralXRayPanel
                analysis={result.analysis}
                durationSeconds={result.duration_seconds}
                activeSection={activeSection}
                onSelectSection={setActiveSection}
              />
            ) : (
              <RemixPanel
                result={result}
                onRemixesUpdated={handleRemixesUpdated}
              />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
