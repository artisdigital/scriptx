import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { newId } from "./store";
import type { Platform } from "./types";
import { PipelineError } from "./url-resolver";

const execFileAsync = promisify(execFile);

const MAX_GROQ_AUDIO_BYTES = 24 * 1024 * 1024; // stay safely under Groq's 25MB limit

export interface RuntimeDiagnostics {
  yt_dlp_version: string | null;
  ffmpeg_available: boolean;
  curl_cffi_available: boolean;
  groq_key_configured: boolean;
  llm_key_configured: boolean;
  worker_url_configured: boolean;
  proxy_configured: boolean;
  cookies_configured: boolean;
}

export interface ExtractedMedia {
  audioBuffer: Buffer;
  audioFilename: string;
  audioMimeType: string;
  videoId: string | null;
  title: string;
  authorHandle: string;
  durationSeconds: number;
  thumbnailUrl: string | null;
  webpageUrl: string;
  platform: Exclude<Platform, "upload">;
}

async function runCmd(
  bin: string,
  args: string[],
  timeoutMs = 90_000
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(bin, args, {
    timeout: timeoutMs,
    maxBuffer: 25 * 1024 * 1024,
    env: process.env,
  });
}

export async function getRuntimeDiagnostics(): Promise<RuntimeDiagnostics> {
  let ytDlpVersion: string | null = null;
  try {
    const { stdout } = await runCmd("yt-dlp", ["--version"], 5000);
    ytDlpVersion = stdout.trim() || null;
  } catch {
    ytDlpVersion = null;
  }

  let ffmpegAvailable = false;
  try {
    await runCmd("ffmpeg", ["-version"], 5000);
    ffmpegAvailable = true;
  } catch {
    ffmpegAvailable = false;
  }

  let curlCffiAvailable = false;
  for (const pyBin of ["python3", "python"]) {
    try {
      await runCmd(pyBin, ["-c", "import curl_cffi"], 5000);
      curlCffiAvailable = true;
      break;
    } catch {
      // try next python binary
    }
  }

  const groqConfigured = Boolean(process.env.GROQ_API_KEY?.trim());
  const openaiConfigured = Boolean(process.env.OPENAI_API_KEY?.trim());

  return {
    yt_dlp_version: ytDlpVersion,
    ffmpeg_available: ffmpegAvailable,
    curl_cffi_available: curlCffiAvailable,
    groq_key_configured: groqConfigured,
    llm_key_configured: groqConfigured || openaiConfigured,
    worker_url_configured: Boolean(process.env.WORKER_URL?.trim()),
    proxy_configured: Boolean(process.env.PROXY_URL?.trim()),
    cookies_configured: Boolean(process.env.COOKIES_B64?.trim()),
  };
}

function classifyYtDlpError(stderr: string, platform: string): string {
  const lower = stderr.toLowerCase();
  if (
    lower.includes("sign in to confirm") ||
    lower.includes("not a bot") ||
    lower.includes("login required") ||
    lower.includes("cookies") ||
    lower.includes("403") ||
    lower.includes("blocked")
  ) {
    return `${platform.toUpperCase()} blocked automated extraction from this server IP. Configure PROXY_URL or COOKIES_B64 on the server to bypass bot checks.`;
  }
  if (lower.includes("private") || lower.includes("unavailable") || lower.includes("404")) {
    return "This video is private, deleted, region-locked, or unavailable.";
  }
  if (lower.includes("enoent") || lower.includes("not found")) {
    return "yt-dlp or ffmpeg is not installed in the runtime container. Deploy using the project Dockerfile (with python3, ffmpeg, yt-dlp, and curl_cffi) or configure WORKER_URL.";
  }
  return "Audio extraction failed via yt-dlp.";
}

async function writeTempCookiesIfConfigured(jobId: string): Promise<string | null> {
  const b64 = process.env.COOKIES_B64?.trim();
  if (!b64) return null;
  const cookiesPath = path.join(os.tmpdir(), `scriptx-cookies-${jobId}.txt`);
  const decoded = Buffer.from(b64, "base64").toString("utf-8");
  await fs.writeFile(cookiesPath, decoded, { mode: 0o600 });
  return cookiesPath;
}

/**
 * Extracts real metadata and clean mono 16kHz MP3/M4A audio (<= 24MB) into /tmp
 * using yt-dlp + ffmpeg + curl_cffi (--impersonate chrome), cleaning up all temp files in finally.
 */
export async function extractAudioAndMetadataWithYtDlp(params: {
  targetUrl: string;
  platform: Exclude<Platform, "upload">;
}): Promise<ExtractedMedia> {
  const jobId = newId();
  const tmpDir = os.tmpdir();
  const basePath = path.join(tmpDir, `scriptx-${jobId}`);
  const outputTemplate = `${basePath}.%(ext)s`;
  const expectedMp3 = `${basePath}.mp3`;
  const expectedInfoJson = `${basePath}.info.json`;
  let cookiesPath: string | null = null;

  const diag = await getRuntimeDiagnostics();
  if (!diag.yt_dlp_version) {
    throw new PipelineError(
      "audio_extraction",
      "yt-dlp is not available in this server runtime.",
      503,
      "Deploy ScriptX with the project Dockerfile (python3 + ffmpeg + yt-dlp[default,curl-cffi]) or point WORKER_URL at the FastAPI /worker service."
    );
  }

  try {
    cookiesPath = await writeTempCookiesIfConfigured(jobId);

    const buildArgs = (useImpersonate: boolean): string[] => {
      const args: string[] = [
        "--no-playlist",
        "--no-warnings",
        "--js-runtimes",
        "node",
        "--socket-timeout",
        "25",
        "--retries",
        "2",
        "--write-info-json",
        "-f",
        "bestaudio/best",
        "-o",
        outputTemplate,
      ];

      if (useImpersonate && diag.curl_cffi_available && params.platform !== "youtube") {
        args.push("--impersonate", "chrome");
      }

      if (diag.ffmpeg_available) {
        args.push(
          "-x",
          "--audio-format",
          "mp3",
          "--postprocessor-args",
          "ExtractAudio+ffmpeg_o:-ac 1 -ar 16000 -b:a 48k"
        );
      }

      const proxyUrl = process.env.PROXY_URL?.trim();
      if (proxyUrl) {
        args.push("--proxy", proxyUrl);
      }

      if (cookiesPath) {
        args.push("--cookies", cookiesPath);
      }

      args.push(params.targetUrl);
      return args;
    };

    try {
      await runCmd("yt-dlp", buildArgs(true), 110_000);
    } catch (firstErr) {
      const errObj = firstErr as { stderr?: string; message?: string };
      const stderr = String(errObj?.stderr || errObj?.message || "");
      console.error("[scriptx:yt-dlp] extraction error:", stderr);

      // Only retry without --impersonate if the impersonate target itself isn't supported
      if (
        diag.curl_cffi_available &&
        /impersonat/i.test(stderr) &&
        /not available|unavailable|unsupported/i.test(stderr)
      ) {
        try {
          await runCmd("yt-dlp", buildArgs(false), 110_000);
        } catch (secondErr) {
          const secondStderr = String(
            (secondErr as { stderr?: string; message?: string })?.stderr ||
              (secondErr as Error)?.message ||
              ""
          );
          console.error("[scriptx:yt-dlp] retry stderr:", secondStderr);
          throw new PipelineError(
            "audio_extraction",
            classifyYtDlpError(secondStderr, params.platform),
            502,
            secondStderr.slice(0, 600)
          );
        }
      } else {
        throw new PipelineError(
          "audio_extraction",
          classifyYtDlpError(stderr, params.platform),
          502,
          stderr.slice(0, 600)
        );
      }
    }

    // Locate produced audio file and info.json
    const files = await fs.readdir(tmpDir);
    const matchingPrefix = `scriptx-${jobId}.`;
    const jobFiles = files.filter((f) => f.startsWith(matchingPrefix));
    const audioCandidate =
      jobFiles.find((f) => f.endsWith(".mp3")) ||
      jobFiles.find((f) => /\.(m4a|webm|opus|wav|ogg|mp4)$/i.test(f));

    if (!audioCandidate) {
      throw new PipelineError(
        "audio_extraction",
        "yt-dlp completed but did not produce an audio file for this URL.",
        502
      );
    }

    let finalAudioPath = path.join(tmpDir, audioCandidate);
    let stat = await fs.stat(finalAudioPath);

    // Compress further if over Groq's 25MB limit and ffmpeg is available
    if (stat.size > MAX_GROQ_AUDIO_BYTES && diag.ffmpeg_available) {
      const compactPath = `${basePath}-compact.mp3`;
      await runCmd(
        "ffmpeg",
        ["-y", "-i", finalAudioPath, "-ac", "1", "-ar", "16000", "-b:a", "24k", compactPath],
        60_000
      );
      finalAudioPath = compactPath;
      stat = await fs.stat(finalAudioPath);
    }

    if (stat.size === 0 || stat.size > MAX_GROQ_AUDIO_BYTES) {
      throw new PipelineError(
        "audio_extraction",
        "Extracted audio exceeds the 24 MB transcription size limit or is empty.",
        413
      );
    }

    const audioBuffer = await fs.readFile(finalAudioPath);
    const audioExt = path.extname(finalAudioPath).toLowerCase() || ".mp3";
    const audioMimeType =
      audioExt === ".mp3"
        ? "audio/mpeg"
        : audioExt === ".m4a"
        ? "audio/mp4"
        : audioExt === ".wav"
        ? "audio/wav"
        : "application/octet-stream";

    // Parse real video metadata from yt-dlp .info.json
    let info: Record<string, unknown> = {};
    try {
      const rawJson = await fs.readFile(expectedInfoJson, "utf-8");
      info = JSON.parse(rawJson) as Record<string, unknown>;
    } catch {
      const altInfo = jobFiles.find((f) => f.endsWith(".info.json"));
      if (altInfo) {
        const rawJson = await fs.readFile(path.join(tmpDir, altInfo), "utf-8");
        info = JSON.parse(rawJson) as Record<string, unknown>;
      }
    }

    const rawHandle =
      (info.uploader_id as string | undefined) ||
      (info.channel_id as string | undefined) ||
      (info.uploader as string | undefined) ||
      (info.creator as string | undefined) ||
      (info.channel as string | undefined) ||
      "creator";

    const cleanHandle = rawHandle.startsWith("@")
      ? rawHandle
      : `@${rawHandle.replace(/^@+/, "")}`;

    const rawTitle =
      (info.title as string | undefined) ||
      (info.fulltitle as string | undefined) ||
      (info.description as string | undefined)?.split("\n")[0] ||
      `${params.platform.toUpperCase()} Video`;

    return {
      audioBuffer,
      audioFilename: path.basename(finalAudioPath) || path.basename(expectedMp3),
      audioMimeType,
      videoId: info.id ? String(info.id) : null,
      title: String(rawTitle).trim().slice(0, 180),
      authorHandle: cleanHandle.slice(0, 64),
      durationSeconds: Number(info.duration || 0),
      thumbnailUrl: info.thumbnail ? String(info.thumbnail) : null,
      webpageUrl: info.webpage_url ? String(info.webpage_url) : params.targetUrl,
      platform: params.platform,
    };
  } finally {
    // Always clean up all temp files (audio, info.json, cookies)
    try {
      const files = await fs.readdir(tmpDir);
      const prefix = `scriptx-${jobId}`;
      await Promise.all(
        files
          .filter((f) => f.startsWith(prefix))
          .map((f) => fs.unlink(path.join(tmpDir, f)).catch(() => {}))
      );
    } catch {
      // ignore cleanup errors
    }
    if (cookiesPath) {
      await fs.unlink(cookiesPath).catch(() => {});
    }
  }
}
