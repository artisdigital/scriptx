"use client";

import { Activity, CheckCircle2, Clock, Flame, Zap } from "lucide-react";
import { formatClock } from "@/lib/exporters";
import type { SectionLabel, ViralAnalysis } from "@/lib/types";

interface ViralXRayPanelProps {
  analysis: ViralAnalysis;
  durationSeconds: number;
  activeSection: SectionLabel | null;
  onSelectSection: (section: SectionLabel | null) => void;
}

const SECTION_COLORS: Record<SectionLabel, { bar: string; badge: string }> = {
  Hook: {
    bar: "bg-emerald-400",
    badge: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  Setup: {
    bar: "bg-teal-500/80",
    badge: "bg-teal-500/15 text-teal-300 border-teal-500/30",
  },
  Payoff: {
    bar: "bg-zinc-300",
    badge: "bg-white/[0.08] text-zinc-100 border-white/[0.14]",
  },
  CTA: {
    bar: "bg-amber-400/90",
    badge: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  },
};

export function ViralXRayPanel({
  analysis,
  durationSeconds,
  activeSection,
  onSelectSection,
}: ViralXRayPanelProps) {
  const safeTotal = Math.max(durationSeconds, 1);
  const wpmPercent = Math.min(100, Math.max(8, ((analysis.pacing_wpm - 90) / 150) * 100));

  const ringRadius = 26;
  const circumference = 2 * Math.PI * ringRadius;
  const strokeDashoffset =
    circumference - (Math.min(100, Math.max(0, analysis.hook.score)) / 100) * circumference;

  return (
    <div className="space-y-5">
      {/* Top Telemetry Metrics */}
      <div className="grid grid-cols-3 gap-3">
        <div className="rounded-xl bg-[#0C1116] border border-white/[0.08] p-3.5 flex items-center gap-3">
          <div className="relative w-14 h-14 shrink-0">
            <svg className="w-14 h-14 -rotate-90" viewBox="0 0 64 64">
              <circle
                cx="32"
                cy="32"
                r={ringRadius}
                fill="none"
                stroke="rgba(255,255,255,0.08)"
                strokeWidth="5"
              />
              <circle
                cx="32"
                cy="32"
                r={ringRadius}
                fill="none"
                stroke="#10B981"
                strokeWidth="5"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={strokeDashoffset}
              />
            </svg>
            <span className="absolute inset-0 flex items-center justify-center font-mono text-sm font-semibold text-white">
              {analysis.hook.score}
            </span>
          </div>
          <div className="min-w-0">
            <div className="text-[11px] uppercase tracking-wider text-zinc-500 font-medium">
              Hook Score
            </div>
            <div className="text-xs text-emerald-400 font-medium truncate mt-0.5">
              {analysis.hook.score >= 90 ? "Elite Scroll-Stop" : "Strong Opener"}
            </div>
          </div>
        </div>

        <div className="rounded-xl bg-[#0C1116] border border-white/[0.08] p-3.5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-zinc-500 font-medium">
            <span>Pacing</span>
            <Activity className="w-3.5 h-3.5 text-emerald-400" />
          </div>
          <div className="mt-1">
            <div className="font-mono text-xl font-semibold text-white leading-none">
              {analysis.pacing_wpm}
              <span className="text-xs font-normal text-zinc-400 ml-1">WPM</span>
            </div>
            <div className="mt-2 h-1.5 w-full rounded-full bg-white/[0.07] overflow-hidden">
              <div
                className="h-full rounded-full bg-emerald-400"
                style={{ width: `${wpmPercent}%` }}
              />
            </div>
          </div>
        </div>

        <div className="rounded-xl bg-[#0C1116] border border-white/[0.08] p-3.5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-zinc-500 font-medium">
            <span>Viral Index</span>
            <Flame className="w-3.5 h-3.5 text-emerald-400" />
          </div>
          <div className="mt-1">
            <div className="font-mono text-xl font-semibold text-white leading-none">
              {analysis.viral_score}
              <span className="text-xs font-normal text-zinc-500">/100</span>
            </div>
            <p className="text-[11px] text-zinc-400 mt-1.5 truncate">
              {analysis.pacing_verdict}
            </p>
          </div>
        </div>
      </div>

      {/* 0-3s Hook Anatomy */}
      <div className="rounded-xl bg-[#0C1116] border border-white/[0.08] p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4 text-emerald-400" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
              0–3s Hook Diagnosis
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
              {analysis.hook.type}
            </span>
            <span className="font-mono text-[11px] text-zinc-500 inline-flex items-center gap-1">
              <Clock className="w-3 h-3" />
              {analysis.hook.durationSeconds}s
            </span>
          </div>
        </div>

        <blockquote className="text-sm text-white font-medium leading-relaxed pl-3 border-l-2 border-emerald-500">
          &ldquo;{analysis.hook.text}&rdquo;
        </blockquote>

        <p className="text-xs text-zinc-400 leading-relaxed">
          {analysis.hook.reason}
        </p>
      </div>

      {/* Interactive Script Structure Breakdown */}
      <div className="rounded-xl bg-[#0C1116] border border-white/[0.08] p-4 space-y-3.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
            Structure Timeline
          </h3>
          {activeSection && (
            <button
              type="button"
              onClick={() => onSelectSection(null)}
              className="text-[11px] text-emerald-400 hover:underline cursor-pointer"
            >
              Clear filter
            </button>
          )}
        </div>

        {/* Proportional Horizontal Structure Bar */}
        <div className="flex h-2.5 w-full rounded-full overflow-hidden gap-0.5 bg-white/[0.05]">
          {analysis.sections.map((section, idx) => {
            const widthPct = Math.max(
              6,
              ((Math.max(0.5, section.end - section.start)) / safeTotal) * 100
            );
            const isDimmed = activeSection && activeSection !== section.label;
            return (
              <button
                key={`${section.label}-${idx}`}
                type="button"
                title={`${section.label} (${formatClock(section.start)}–${formatClock(section.end)})`}
                onClick={() =>
                  onSelectSection(
                    activeSection === section.label ? null : section.label
                  )
                }
                style={{ width: `${widthPct}%` }}
                className={`${SECTION_COLORS[section.label].bar} transition-opacity cursor-pointer ${
                  isDimmed ? "opacity-30" : "opacity-95 hover:opacity-100"
                }`}
              />
            );
          })}
        </div>

        {/* Section Breakdown Rows */}
        <div className="space-y-2">
          {analysis.sections.map((section, idx) => {
            const isSelected = activeSection === section.label;
            return (
              <button
                key={`${section.label}-row-${idx}`}
                type="button"
                onClick={() =>
                  onSelectSection(isSelected ? null : section.label)
                }
                className={`w-full text-left rounded-lg p-3 border transition-colors cursor-pointer ${
                  isSelected
                    ? "bg-emerald-500/[0.08] border-emerald-500/35"
                    : "bg-[#11171D] border-white/[0.06] hover:border-white/[0.14]"
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span
                    className={`text-[11px] font-medium px-2 py-0.5 rounded border ${SECTION_COLORS[section.label].badge}`}
                  >
                    {section.label}
                  </span>
                  <span className="font-mono text-[11px] text-zinc-500">
                    {formatClock(section.start)} → {formatClock(section.end)}
                  </span>
                </div>
                <p className="text-xs text-zinc-200 leading-relaxed">
                  {section.summary}
                </p>
                <p className="text-[11px] text-zinc-500 mt-1">
                  {section.retentionNote}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Retention Triggers */}
      {analysis.retention_triggers.length > 0 && (
        <div className="rounded-xl bg-[#0C1116] border border-white/[0.08] p-4 space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
            Detected Retention Triggers
          </h3>
          <ul className="space-y-2">
            {analysis.retention_triggers.map((trigger, i) => (
              <li
                key={i}
                className="flex items-start gap-2 text-xs text-zinc-300 leading-relaxed"
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                <span>{trigger}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
