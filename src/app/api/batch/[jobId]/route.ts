import { NextResponse } from "next/server";
import { exportBatchToCSV } from "@/lib/exporters";
import { getBatchJob, publicBatchJob } from "@/lib/store";

export async function GET(
  request: Request,
  context: { params: Promise<{ jobId: string }> }
) {
  const { jobId } = await context.params;
  const job = getBatchJob(jobId,request.headers.get("x-batch-token")||"");

  if (!job) {
    return NextResponse.json({ error: "Batch job not found." }, { status: 404 });
  }

  const url = new URL(request.url);
  if (url.searchParams.get("format") === "csv") {
    const csv = exportBatchToCSV(job.items);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="scriptx-batch-${job.id.slice(0, 8)}.csv"`,
      },
    });
  }

  return NextResponse.json({ job:publicBatchJob(job) });
}
