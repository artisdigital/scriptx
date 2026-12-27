import { NextResponse } from "next/server";
import { listHookVault, saveHookToVault } from "@/lib/store";
import type { Platform } from "@/lib/types";

export async function GET() {
  return NextResponse.json({ items: listHookVault() });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      transcript_id?: string | null;
      platform?: Platform;
      source_url?: string | null;
      hook_text?: string;
      hook_type?: string;
      hook_score?: number;
      pacing_wpm?: number;
      niche_tags?: string[];
    };

    if (!body.hook_text?.trim()) {
      return NextResponse.json(
        { error: "Hook text is required to save to Hook Vault." },
        { status: 400 }
      );
    }

    const saved = saveHookToVault({
      transcript_id: body.transcript_id ?? null,
      platform: body.platform ?? "tiktok",
      source_url: body.source_url ?? null,
      hook_text: body.hook_text.trim(),
      hook_type: body.hook_type?.trim() || "Pattern Interrupt",
      hook_score: Number(body.hook_score ?? 90),
      pacing_wpm: Number(body.pacing_wpm ?? 175),
      niche_tags: Array.isArray(body.niche_tags) ? body.niche_tags : [],
    });

    return NextResponse.json({ item: saved }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to save hook.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
