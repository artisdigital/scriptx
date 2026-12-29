import {
  calculatePacingWpm,
  generateDemoRemixes,
  getPacingVerdict,
} from "./demo-data";
import { cleanEnv } from "./env";
import { isProviderUsable } from "./runtime-policy";
import type {
  RemixScript,
  TranscriptSegment,
  ViralAnalysis,
} from "./types";
import { PipelineError } from "./url-resolver";

function getLlmProvider(): {
  endpoint: string;
  apiKey: string;
  model: string;
} | null {
  const groqKey = cleanEnv("GROQ_API_KEY");
  if (groqKey && isProviderUsable("groq")) {
    return {
      endpoint: "https://api.groq.com/openai/v1/chat/completions",
      apiKey: groqKey,
      model: cleanEnv("GROQ_ANALYSIS_MODEL") || "llama-3.3-70b-versatile",
    };
  }
  const openaiKey = cleanEnv("OPENAI_API_KEY");
  if (openaiKey && isProviderUsable("openai")) {
    return {
      endpoint: "https://api.openai.com/openai/v1/chat/completions",
      apiKey: openaiKey,
      model: cleanEnv("OPENAI_ANALYSIS_MODEL") || "gpt-4o-mini",
    };
  }
  return null;
}

/**
 * Deterministic structural breakdown computed strictly from the REAL transcript
 * text and timestamps (used only if an LLM analysis call transiently errors).
 */
export function buildTranscriptBasedAnalysis(
  fullText: string,
  segments: TranscriptSegment[],
  durationSeconds: number
): ViralAnalysis {
  const pacingWpm = calculatePacingWpm(fullText, durationSeconds);
  const hookSegments = segments.filter((s) => s.start < 3.2);
  const hookText =
    hookSegments.map((s) => s.text).join(" ").trim() ||
    fullText.split(/[.!?]/)[0]?.trim() ||
    fullText.slice(0, 120);
  const hookEnd =
    hookSegments[hookSegments.length - 1]?.end ?? Math.min(3, durationSeconds);

  const lowerHook = hookText.toLowerCase();
  let hookType = "Curiosity Gap";
  if (/\b(stop|never|don't|mistake|wrong|quit)\b/.test(lowerHook)) {
    hookType = "Contrarian Pattern Interrupt";
  } else if (/\b(\d+|percent|%|million|thousand|seconds|days)\b/.test(lowerHook)) {
    hookType = "Quantified Proof Hook";
  } else if (/\b(how|secret|nobody|actually|why)\b/.test(lowerHook)) {
    hookType = "Insider Reveal";
  }

  const hookScore = Math.min(
    96,
    Math.max(68, 78 + (hookText.length < 110 ? 7 : 2) + (pacingWpm >= 155 ? 6 : 1))
  );
  const viralScore = Math.min(95, Math.max(68, Math.round(hookScore * 0.65 + 28)));

  const total = Math.max(durationSeconds, 1);
  const setupEnd = Number((total * 0.35).toFixed(1));
  const payoffEnd = Number((total * 0.82).toFixed(1));

  const pickText = (from: number, to: number) =>
    segments
      .filter((s) => s.start >= from && s.start < to)
      .map((s) => s.text)
      .join(" ")
      .trim();

  const setupText = pickText(hookEnd, setupEnd);
  const payoffText = pickText(setupEnd, payoffEnd);
  const ctaText = pickText(payoffEnd, total + 1);

  return {
    hook: {
      text: hookText,
      type: hookType,
      score: hookScore,
      durationSeconds: Number(Math.max(1.0, hookEnd).toFixed(1)),
      reason: `Opening ${Number(Math.max(1.0, hookEnd).toFixed(1))}s delivers a ${hookType.toLowerCase()} at ${pacingWpm} WPM.`,
    },
    pacing_wpm: pacingWpm,
    pacing_verdict: getPacingVerdict(pacingWpm),
    viral_score: viralScore,
    sections: [
      {
        label: "Hook",
        start: 0,
        end: Number(hookEnd.toFixed(1)),
        summary: hookText.slice(0, 120),
        text: hookText,
        retentionNote: "0–3s scroll-stop opening window.",
      },
      {
        label: "Setup",
        start: Number(hookEnd.toFixed(1)),
        end: setupEnd,
        summary: setupText ? setupText.slice(0, 120) : "Context and tension build-up.",
        text: setupText || hookText,
        retentionNote: "Context transition after initial hook.",
      },
      {
        label: "Payoff",
        start: setupEnd,
        end: payoffEnd,
        summary: payoffText ? payoffText.slice(0, 120) : "Main insight and value delivery.",
        text: payoffText || fullText,
        retentionNote: "Core value segment sustaining watch time.",
      },
      {
        label: "CTA",
        start: payoffEnd,
        end: Number(total.toFixed(1)),
        summary: ctaText ? ctaText.slice(0, 120) : "Closing beat and viewer prompt.",
        text: ctaText || segments[segments.length - 1]?.text || "",
        retentionNote: "Final window driving saves, comments, or loops.",
      },
    ],
    retention_triggers: [
      `${hookType} detected in first ${Number(Math.max(1.0, hookEnd).toFixed(1))}s`,
      `Measured delivery tempo: ${pacingWpm} WPM (${getPacingVerdict(pacingWpm)})`,
      `${segments.length} timestamped spoken segments mapped across ${total.toFixed(1)}s`,
    ],
  };
}

export async function analyzeTranscriptWithLLM(params: {
  fullText: string;
  segments: TranscriptSegment[];
  durationSeconds: number;
}): Promise<{ analysis: ViralAnalysis; usedLlm: boolean }> {
  const provider = getLlmProvider();
  if (!provider) {
    return {
      analysis: buildTranscriptBasedAnalysis(
        params.fullText,
        params.segments,
        params.durationSeconds
      ),
      usedLlm: false,
    };
  }

  const pacingWpm = calculatePacingWpm(params.fullText, params.durationSeconds);
  const transcriptWithTimes = params.segments
    .map((s) => `[${s.start.toFixed(1)}s - ${s.end.toFixed(1)}s] ${s.text}`)
    .join("\n");

  const systemPrompt = `You are a viral short-form video script analyst. Analyze ONLY the exact transcript provided by the user—never invent quotes that are not in the transcript. Return ONLY valid JSON matching this schema:
{
  "hook": { "text": string (exact opening 0-3s quote from transcript), "type": string, "score": number (0-100), "durationSeconds": number, "reason": string },
  "pacing_wpm": number,
  "pacing_verdict": string,
  "viral_score": number (0-100),
  "sections": [
    { "label": "Hook"|"Setup"|"Payoff"|"CTA", "start": number, "end": number, "summary": string, "text": string, "retentionNote": string }
  ],
  "retention_triggers": string[]
}`;

  try {
    const response = await fetch(provider.endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: provider.model,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: `Analyze this real short-form transcript (measured pacing: ${pacingWpm} WPM, duration: ${params.durationSeconds}s):\n\n${transcriptWithTimes}`,
          },
        ],
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(45_000),
    });

    if (!response.ok) {
      throw new Error(`LLM status ${response.status}`);
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const raw = payload.choices?.[0]?.message?.content;
    if (!raw) throw new Error("Empty LLM content");

    const parsed = JSON.parse(raw) as ViralAnalysis;
    if (!parsed?.hook?.text || !Array.isArray(parsed.sections) || parsed.sections.length === 0) {
      throw new Error("Incomplete LLM JSON analysis");
    }

    return {
      analysis: {
        ...parsed,
        pacing_wpm: pacingWpm,
        pacing_verdict: parsed.pacing_verdict || getPacingVerdict(pacingWpm),
      },
      usedLlm: true,
    };
  } catch (err) {
    console.warn("[scriptx:analyze] LLM analysis unavailable; using measured transcript heuristic.");
    return {
      analysis: buildTranscriptBasedAnalysis(
        params.fullText,
        params.segments,
        params.durationSeconds
      ),
      usedLlm: false,
    };
  }
}

export async function generateRemixesWithLLM(params: {
  sourceTitle: string;
  sourceTranscript: string;
  sourceHookType: string;
  topic: string;
  tone?: string;
  isExplicitDemo?: boolean;
}): Promise<{ remix_scripts: RemixScript[]; mode: "live" | "demo" }> {
  const provider = getLlmProvider();
  if (!provider) {
    if (params.isExplicitDemo) {
      return {
        remix_scripts: generateDemoRemixes(
          params.sourceTitle,
          params.sourceHookType,
          params.topic,
          params.tone
        ),
        mode: "demo",
      };
    }
    throw new PipelineError(
      "remix",
      "AI remix calls are disabled or their provider key is missing.",
      503,
      "Owner must enable an approved provider explicitly; paid OpenAI fallback is not automatic."
    );
  }

  const systemPrompt = `You are an elite short-form scriptwriter. Given a real viral reference transcript and a creator's topic/niche, write 3 original, high-retention short-form scripts modeled on the reference transcript's pacing and hook mechanics. Return ONLY valid JSON:
{
  "remix_scripts": [
    {
      "id": "remix-1",
      "angle": string,
      "hook_type": string,
      "hook": string,
      "body": string,
      "cta": string,
      "full_script": string,
      "estimated_seconds": number,
      "target_wpm": number
    }
  ]
}`;

  const response = await fetch(provider.endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${provider.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: provider.model,
      temperature: 0.7,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: `Reference Title: ${params.sourceTitle}\nReference Hook Type: ${params.sourceHookType}\nReference Transcript:\n${params.sourceTranscript}\n\nNew Topic/Niche: ${params.topic}\nDesired Tone: ${params.tone || "High-Energy Direct"}`,
        },
      ],
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(45_000),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new PipelineError(
      "remix",
      `LLM remix endpoint returned HTTP ${response.status}.`,
      502,
      body.slice(0, 300)
    );
  }

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const raw = payload.choices?.[0]?.message?.content;
  if (!raw) {
    throw new PipelineError("remix", "LLM returned an empty remix response.", 502);
  }

  const parsed = JSON.parse(raw) as { remix_scripts?: RemixScript[] };
  if (!Array.isArray(parsed.remix_scripts) || parsed.remix_scripts.length === 0) {
    throw new PipelineError("remix", "LLM did not return valid remix_scripts JSON.", 502);
  }

  return { remix_scripts: parsed.remix_scripts.slice(0, 3), mode: "live" };
}
