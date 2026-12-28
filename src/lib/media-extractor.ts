import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { cleanEnv } from "./env";
import { newId } from "./store";
import type { Platform } from "./types";
import { PipelineError } from "./url-resolver";

const execFileAsync = promisify(execFile);

const MAX_GROQ_AUDIO_BYTES = 24 * 1024 * 1024; // stay safely under 25MB Whisper limit

export interface RuntimeDiagnostics {
  yt_dlp_path: string | null;
  yt_dlp_version: string | null;
  ffmpeg_path: string | null;
  ffmpeg_available: boolean;
  curl_cffi_available: boolean;
  groq_key_configured: boolean;
  openai_key_configured: boolean;
  llm_key_configured: boolean;
  transcription_provider: "groq" | "openai" | null;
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
    env: {
      ...process.env,
      PATH: `/opt/ytdlp-venv/bin:/usr/local/bin:${process.env.PATH || "/usr/bin:/bin"}`,
    },
  });
}

async function resolveBinary(
  candidates: Array<string | undefined>,
  versionArgs: string[]
): Promise<{ binPath: string | null; version: string | null }> {
  const seen = new Set<string>();
  for (const raw of candidates) {
    const candidate = raw?.trim();
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    try {
      const { stdout } = await runCmd(candidate, versionArgs, 8000);
      const firstLine = stdout.trim().split(/\r?\n/)[0]?.trim() || "ok";
      return { binPath: candidate, version: firstLine };
    } catch {
      // try next candidate
    }
  }
  return { binPath: null, version: null };
}

export async function resolveYtDlpBinary(): Promise<{
  binPath: string | null;
  version: string | null;
}> {
  return resolveBinary(
    [
      cleanEnv("YT_DLP_PATH"),
      "/usr/local/bin/yt-dlp",
      "/opt/ytdlp-venv/bin/yt-dlp",
      "yt-dlp",
    ],
    ["--version"]
  );
}

export async function resolveFfmpegBinary(): Promise<{
  binPath: string | null;
  version: string | null;
}> {
  return resolveBinary(
    [
      cleanEnv("FFMPEG_PATH"),
      "/usr/bin/ffmpeg",
      "/usr/local/bin/ffmpeg",
      "ffmpeg",
    ],
    ["-version"]
  );
}

async function checkCurlCffiAvailable(): Promise<boolean> {
  const pyCandidates = [
    "/opt/ytdlp-venv/bin/python",
    "/opt/ytdlp-venv/bin/python3",
    "python3",
    "python",
  ];
  for (const pyBin of pyCandidates) {
    try {
      await runCmd(pyBin, ["-c", "import curl_cffi"], 6000);
      return true;
    } catch {
      // try next python binary
    }
  }
  return false;
}

export async function getRuntimeDiagnostics(): Promise<RuntimeDiagnostics> {
  const [ytDlp, ffmpeg, curlCffiAvailable] = await Promise.all([
    resolveYtDlpBinary(),
    resolveFfmpegBinary(),
    checkCurlCffiAvailable(),
  ]);

  const groqConfigured = Boolean(cleanEnv("GROQ_API_KEY"));
  const openaiConfigured = Boolean(cleanEnv("OPENAI_API_KEY"));
  const transcriptionProvider: "groq" | "openai" | null = groqConfigured
    ? "groq"
    : openaiConfigured
      ? "openai"
      : null;

  return {
    yt_dlp_path: ytDlp.binPath,
    yt_dlp_version: ytDlp.version,
    ffmpeg_path: ffmpeg.binPath,
    ffmpeg_available: Boolean(ffmpeg.binPath),
    curl_cffi_available: curlCffiAvailable,
    groq_key_configured: groqConfigured,
    openai_key_configured: openaiConfigured,
    llm_key_configured: groqConfigured || openaiConfigured,
    transcription_provider: transcriptionProvider,
    worker_url_configured: Boolean(cleanEnv("WORKER_URL")),
    proxy_configured: Boolean(cleanEnv("PROXY_URL")),
    cookies_configured: Boolean(cleanEnv("COOKIES_B64")),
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
  const b64 = cleanEnv("COOKIES_B64");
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
  if (!diag.yt_dlp_path || !diag.yt_dlp_version) {
    throw new PipelineError(
      "audio_extraction",
      "yt-dlp is not available in this server runtime.",
      503,
      "Checked YT_DLP_PATH, /usr/local/bin/yt-dlp, /opt/ytdlp-venv/bin/yt-dlp, and PATH. Deploy ScriptX with the project Dockerfile or configure WORKER_URL."
    );
  }

  const ytDlpBin = diag.yt_dlp_path;
  const ffmpegBin = diag.ffmpeg_path;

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

      if (ffmpegBin) {
        args.push(
          "--ffmpeg-location",
          ffmpegBin,
          "-x",
          "--audio-format",
          "mp3",
          "--postprocessor-args",
          "ExtractAudio+ffmpeg_o:-ac 1 -ar 16000 -b:a 48k"
        );
      }

      const proxyUrl = cleanEnv("PROXY_URL");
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
      await runCmd(ytDlpBin, buildArgs(true), 110_000);
    } catch (firstErr) {
      const errObj = firstErr as { stderr?: string; message?: string };
      const stderr = String(errObj?.stderr || errObj?.message || "");
      console.error("[scriptx:yt-dlp] extraction error:", stderr);

      if (
        diag.curl_cffi_available &&
        params.platform !== "youtube" &&
        /impersonat/i.test(stderr) &&
        /not available|unavailable|unsupported/i.test(stderr)
      ) {
        try {
          await runCmd(ytDlpBin, buildArgs(false), 110_000);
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

    if (stat.size > MAX_GROQ_AUDIO_BYTES && ffmpegBin) {
      const compactPath = `${basePath}-compact.mp3`;
      await runCmd(
        ffmpegBin,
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
