"use client";

import { useState } from "react";
import { Check, Copy, Loader2, Sparkles, Wand2 } from "lucide-react";
import type { RemixScript, ScriptXResult } from "@/lib/types";

interface RemixPanelProps {
  result: ScriptXResult;
  onRemixesUpdated: (remixes: RemixScript[]) => void;
}

const TONE_OPTIONS = [
  "High-Energy Direct",
  "Founder Story",
  "Tactical Breakdown",
  "Contrarian Take",
];

export function RemixPanel({ result, onRemixesUpdated }: RemixPanelProps) {
  const [topic, setTopic] = useState("");
  const [tone, setTone] = useState(TONE_OPTIONS[0]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!topic.trim()) {
      setError("Enter your topic or niche (e.g. SaaS onboarding, strength training, specialty coffee).");
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/remix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceTitle: result.title,
          sourceTranscript: result.full_text,
          sourceHookType: result.analysis.hook.type,
          topic: topic.trim(),
          tone,
          mode: result.mode,
        }),
      });
      const rawText = await res.text();
      let data: {
        remix_scripts?: RemixScript[];
        error?: string;
        details?: string;
      } | null = null;
      try {
        data = JSON.parse(rawText);
      } catch {
        data = null;
      }
      if (!res.ok || !data?.remix_scripts) {
        const msg = data?.details
          ? `${data.error || "Remix failed"} — ${data.details}`
          : data?.error || `Could not generate remixes (HTTP ${res.status}).`;
        throw new Error(msg);
      }
      onRemixesUpdated(data.remix_scripts);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Remix generation failed.");
    } finally {
      setLoading(false);
    }
  };

  const copyScript = async (script: RemixScript) => {
    await navigator.clipboard.writeText(script.full_script);
    setCopiedId(script.id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  return (
    <div className="space-y-4">
      <form
        onSubmit={handleGenerate}
        className="rounded-xl bg-[#0C1116] border border-white/[0.08] p-4 space-y-3"
      >
        <div>
          <label
            htmlFor="remix-topic-input"
            className="block text-xs font-semibold uppercase tracking-wider text-zinc-300 mb-1.5"
          >
            Your Topic or Niche
          </label>
          <input
            id="remix-topic-input"
            type="text"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="e.g. B2B SaaS outbound, home espresso, solo developer marketing..."
            className="w-full rounded-lg bg-[#070A0D] border border-white/[0.1] px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/60 transition-colors"
          />
        </div>

        <div className="flex flex-wrap gap-1.5">
          {TONE_OPTIONS.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setTone(option)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                tone === option
                  ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                  : "bg-white/[0.04] text-zinc-400 border border-white/[0.06] hover:text-zinc-200"
              }`}
            >
              {option}
            </button>
          ))}
        </div>

        {error && (
          <p role="alert" className="text-xs text-rose-400">
            {error}
          </p>
        )}

        <button
          type="submit"
          id="generate-remix-btn"
          disabled={loading}
          className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-[#04130D] font-semibold text-sm py-2.5 px-4 transition-colors cursor-pointer"
        >
          {loading ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Rewriting 3 Viral Variations...
            </>
          ) : (
            <>
              <Wand2 className="w-4 h-4" />
              Generate 3 Script Remixes
            </>
          )}
        </button>
      </form>

      {/* Generated Scripts */}
      <div className="space-y-3">
        {result.remix_scripts.map((script, idx) => (
          <article
            key={script.id || idx}
            className="rounded-xl bg-[#0C1116] border border-white/[0.08] p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                    #{idx + 1}
                  </span>
                  <h4 className="text-sm font-semibold text-white">
                    {script.angle}
                  </h4>
                </div>
                <p className="text-[11px] font-mono text-zinc-500 mt-1">
                  {script.hook_type} • ~{script.estimated_seconds}s • {script.target_wpm} WPM
                </p>
              </div>
              <button
                type="button"
                onClick={() => void copyScript(script)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white/[0.05] hover:bg-white/[0.1] text-zinc-200 transition-colors shrink-0 cursor-pointer"
              >
                {copiedId === script.id ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy
                  </>
                )}
              </button>
            </div>

            <div className="space-y-2.5 text-xs leading-relaxed">
              <div className="rounded-lg bg-[#11171D] p-2.5 border-l-2 border-emerald-500">
                <span className="font-mono text-[10px] uppercase tracking-wider text-emerald-400 block mb-0.5">
                  Hook (0–3s)
                </span>
                <p className="text-zinc-100 font-medium">{script.hook}</p>
              </div>

              <div className="rounded-lg bg-[#11171D] p-2.5">
                <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-400 block mb-0.5">
                  Body
                </span>
                <p className="text-zinc-300">{script.body}</p>
              </div>

              <div className="rounded-lg bg-[#11171D] p-2.5">
                <span className="font-mono text-[10px] uppercase tracking-wider text-amber-400 block mb-0.5">
                  CTA
                </span>
                <p className="text-zinc-200">{script.cta}</p>
              </div>
            </div>
          </article>
        ))}

        {result.remix_scripts.length === 0 && (
          <div className="rounded-xl border border-dashed border-white/[0.1] p-6 text-center text-xs text-zinc-500 flex flex-col items-center gap-2">
            <Sparkles className="w-4 h-4 text-emerald-400" />
            Enter your niche above to generate 3 original viral script rewrites.
          </div>
        )}
      </div>
    </div>
  );
}
