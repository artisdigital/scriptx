import type { BatchItem, ScriptXResult, TranscriptSegment } from "./types";

export function formatClock(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function formatPreciseClock(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10);
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}.${tenths}`;
}

function formatSubtitleTime(seconds: number, decimalSep: "," | "."): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  return (
    `${hrs.toString().padStart(2, "0")}:` +
    `${mins.toString().padStart(2, "0")}:` +
    `${secs.toString().padStart(2, "0")}${decimalSep}` +
    `${ms.toString().padStart(3, "0")}`
  );
}

export function exportToSRT(segments: TranscriptSegment[]): string {
  return segments
    .map(
      (seg, index) =>
        `${index + 1}\n${formatSubtitleTime(seg.start, ",")} --> ${formatSubtitleTime(
          seg.end,
          ","
        )}\n${seg.text.trim()}\n`
    )
    .join("\n");
}

export function exportToVTT(segments: TranscriptSegment[]): string {
  const body = segments
    .map(
      (seg) =>
        `${formatSubtitleTime(seg.start, ".")} --> ${formatSubtitleTime(
          seg.end,
          "."
        )}\n${seg.text.trim()}\n`
    )
    .join("\n");
  return `WEBVTT\n\n${body}`;
}

export function exportToTXT(result: ScriptXResult): string {
  const lines = [
    `${result.title}`,
    `Platform: ${result.platform.toUpperCase()} | Author: ${result.author_handle} | Pacing: ${result.analysis.pacing_wpm} WPM | Hook Score: ${result.analysis.hook.score}/100`,
    result.canonical_url ? `URL: ${result.canonical_url}` : "",
    "",
    ...result.segments.map(
      (seg) =>
        `[${formatClock(seg.start)} - ${formatClock(seg.end)}]${
          seg.section ? ` (${seg.section})` : ""
        } ${seg.text}`
    ),
  ].filter((line, idx) => idx !== 2 || line !== "");

  return lines.join("\n");
}

export function exportToMarkdown(result: ScriptXResult): string {
  const sectionRows = result.analysis.sections
    .map(
      (s) =>
        `| **${s.label}** | \`${formatClock(s.start)} - ${formatClock(s.end)}\` | ${s.summary} |`
    )
    .join("\n");

  const transcriptLines = result.segments
    .map(
      (seg) =>
        `- **\`${formatClock(seg.start)}\`** ${seg.section ? `*[${seg.section}]* ` : ""}${seg.text}`
    )
    .join("\n");

  return [
    `# ${result.title}`,
    "",
    `- **Platform:** ${result.platform}`,
    `- **Creator:** ${result.author_handle}`,
    result.canonical_url ? `- **Source:** ${result.canonical_url}` : null,
    `- **Viral Score:** ${result.analysis.viral_score}/100`,
    `- **Hook Score:** ${result.analysis.hook.score}/100 (${result.analysis.hook.type})`,
    `- **Pacing:** ${result.analysis.pacing_wpm} WPM (${result.analysis.pacing_verdict})`,
    "",
    `## 0–3s Hook`,
    `> "${result.analysis.hook.text}"`,
    "",
    `## Script Architecture`,
    `| Section | Window | Breakdown |`,
    `| --- | --- | --- |`,
    sectionRows,
    "",
    `## Timestamped Transcript`,
    transcriptLines,
    "",
  ]
    .filter((x) => x !== null)
    .join("\n");
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const str = String(value ?? "");
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportBatchToCSV(items: BatchItem[]): string {
  const headers = [
    "Position",
    "URL",
    "Platform",
    "Status",
    "Cache Hit ($0)",
    "Title",
    "Hook Score",
    "Hook Type",
    "0-3s Hook",
    "Pacing (WPM)",
    "Viral Score",
    "Full Transcript",
    "Remix #1 Hook",
  ];

  const rows = items.map((item) => {
    const r = item.result;
    return [
      item.position,
      item.source_url,
      item.platform,
      item.status,
      item.was_cached ? "YES" : "NO",
      r?.title ?? "",
      r?.analysis.hook.score ?? "",
      r?.analysis.hook.type ?? "",
      r?.analysis.hook.text ?? "",
      r?.analysis.pacing_wpm ?? "",
      r?.analysis.viral_score ?? "",
      r?.full_text ?? item.error_message ?? "",
      r?.remix_scripts[0]?.hook ?? "",
    ]
      .map(escapeCsvCell)
      .join(",");
  });

  return [headers.map(escapeCsvCell).join(","), ...rows].join("\n");
}

export function triggerFileDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
