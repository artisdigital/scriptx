import { NextResponse } from "next/server";
import { runRealUrlExtraction } from "@/lib/extract-pipeline";
import { extractClientIp, listBatchJobs, newId, saveBatchJob } from "@/lib/store";
import type { BatchItem, BatchJob } from "@/lib/types";
import { PipelineError } from "@/lib/url-resolver";
import { detectPlatform } from "@/lib/url-utils";

const MAX_BATCH_URLS = 25;
const MAX_CONCURRENCY = 1;

async function processBatchQueue(job: BatchJob, ip: string): Promise<void> {
  job.status = "processing";
  saveBatchJob({ ...job, items: [...job.items] });

  let cursor = 0;

  const worker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= job.items.length) break;

      const item = job.items[idx];
      item.status = "processing";
      saveBatchJob({ ...job, items: [...job.items] });

      try {
        const { result, wasCached } = await runRealUrlExtraction(item.source_url, ip);
        item.status = "completed";
        item.was_cached = wasCached;
        item.platform = result.platform;
        item.canonical_url = result.canonical_url ?? undefined;
        item.result = result;
        job.completed_urls += 1;
        if (wasCached) job.cached_hits += 1;
      } catch (err) {
        item.status = "failed";
        if (err instanceof PipelineError) {
          item.error_stage = err.stage;
          item.error_message = err.message;
          item.error_details = err.details;
        } else {
          item.error_stage = "audio_extraction";
          item.error_message =
            err instanceof Error ? err.message : "Extraction failed for this URL.";
        }
        job.failed_urls += 1;
      }

      saveBatchJob({ ...job, items: [...job.items] });
    }
  };

  const poolSize = Math.min(MAX_CONCURRENCY, job.items.length);
  await Promise.all(Array.from({ length: poolSize }, () => worker()));

  job.completed_at = new Date().toISOString();
  if (job.failed_urls === 0) {
    job.status = "completed";
  } else if (job.completed_urls > 0) {
    job.status = "partial";
  } else {
    job.status = "failed";
  }
  saveBatchJob({ ...job, items: [...job.items] });
}

export async function GET() {
  return NextResponse.json({ jobs: listBatchJobs().slice(0, 10) });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { urls?: string[] };
    const rawUrls = Array.isArray(body.urls)
      ? body.urls.map((u) => String(u).trim()).filter(Boolean)
      : [];

    if (rawUrls.length === 0) {
      return NextResponse.json(
        {
          error: "Paste at least 1 short-form video URL to start a batch job.",
          stage: "validation",
        },
        { status: 400 }
      );
    }

    if (rawUrls.length > MAX_BATCH_URLS) {
      return NextResponse.json(
        {
          error: `Batch mode supports up to ${MAX_BATCH_URLS} URLs per run.`,
          stage: "validation",
        },
        { status: 400 }
      );
    }

    const items: BatchItem[] = rawUrls.map((url, index) => ({
      id: newId(),
      position: index + 1,
      source_url: url,
      platform: detectPlatform(url) ?? "unknown",
      status: "queued",
      was_cached: false,
    }));

    const job: BatchJob = {
      id: newId(),
      status: "queued",
      total_urls: items.length,
      completed_urls: 0,
      failed_urls: 0,
      cached_hits: 0,
      items,
      created_at: new Date().toISOString(),
    };

    saveBatchJob(job);
    void processBatchQueue(job, extractClientIp(request));

    return NextResponse.json({ job }, { status: 202 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not enqueue batch job.";
    return NextResponse.json({ error: message, stage: "batch" }, { status: 400 });
  }
}
