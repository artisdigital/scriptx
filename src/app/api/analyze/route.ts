import { NextResponse } from "next/server";
import { analyzeTranscriptWithLLM } from "@/lib/llm-client";
import type { TranscriptSegment } from "@/lib/types";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      full_text?: string;
      segments?: TranscriptSegment[];
      duration_seconds?: number;
    };

    const fullText = body.full_text?.trim();
    if (!fullText) {
      return NextResponse.json(
        { error: "Missing `full_text` for Viral X-Ray analysis.", stage: "validation" },
        { status: 400 }
      );
    }

    const segments: TranscriptSegment[] =
      Array.isArray(body.segments) && body.segments.length > 0
        ? body.segments
        : [{ id: 0, start: 0, end: body.duration_seconds || 30, text: fullText }];

    const durationSeconds =
      Number(body.duration_seconds) ||
      segments[segments.length - 1]?.end ||
      30;

    const { analysis, usedLlm } = await analyzeTranscriptWithLLM({
      fullText,
      segments,
      durationSeconds,
    });

    return NextResponse.json({ analysis, used_llm: usedLlm });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Analysis failed.";
    return NextResponse.json({ error: message, stage: "analysis" }, { status: 500 });
  }
}
