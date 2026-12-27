import { NextResponse } from "next/server";
import { generateRemixesWithLLM } from "@/lib/llm-client";
import { PipelineError } from "@/lib/url-resolver";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      sourceTitle?: string;
      sourceTranscript?: string;
      sourceHookType?: string;
      topic?: string;
      tone?: string;
      mode?: "live" | "demo";
    };

    const topic = body.topic?.trim();
    if (!topic) {
      return NextResponse.json(
        {
          error: "Enter a topic or niche to generate viral script remixes.",
          stage: "validation",
        },
        { status: 400 }
      );
    }

    const { remix_scripts, mode } = await generateRemixesWithLLM({
      sourceTitle: body.sourceTitle || "Reference Viral Short",
      sourceTranscript: body.sourceTranscript || "",
      sourceHookType: body.sourceHookType || "Contrarian Pattern Interrupt",
      topic,
      tone: body.tone || "High-Energy Direct",
      isExplicitDemo: body.mode === "demo",
    });

    return NextResponse.json({ remix_scripts, mode });
  } catch (err) {
    if (err instanceof PipelineError) {
      return NextResponse.json(
        { error: err.message, stage: err.stage, details: err.details },
        { status: err.statusCode }
      );
    }
    const message = err instanceof Error ? err.message : "Failed to generate remixes.";
    return NextResponse.json(
      { error: message, stage: "remix" },
      { status: 500 }
    );
  }
}
