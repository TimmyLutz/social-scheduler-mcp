import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "./config.js";
import { materialize, resolveMedia, safeMediaName } from "./media.js";

/**
 * Video preparation with ffmpeg: inspect, convert to 9:16 / 1:1 / 16:9,
 * trim, normalise audio, burn in subtitles; and transcription to SRT through
 * an OpenAI-compatible API (OpenAI Whisper, Groq, self-hosted …).
 */

function run(cmd: string, args: string[], timeoutMs = 15 * 60_000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => {
      stderr += d;
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", (e) => {
      clearTimeout(t);
      reject(new Error(`${cmd} konnte nicht gestartet werden (${e.message}). Ist ffmpeg installiert? (FFMPEG_PATH/FFPROBE_PATH)`));
    });
    p.on("close", (code) => {
      clearTimeout(t);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${path.basename(cmd)} beendet mit Code ${code}: ${stderr.split("\n").filter(Boolean).slice(-4).join(" | ")}`));
    });
  });
}

// ── Inspect ──────────────────────────────────────────────────────────────

interface Rule {
  minS?: number;
  maxS?: number;
  ratio?: "vertical";
  note?: string;
}
const RULES: Record<string, Rule> = {
  instagram_reel: { minS: 3, maxS: 900, ratio: "vertical", note: "9:16 empfohlen, max. 15 min" },
  instagram_story: { maxS: 60, ratio: "vertical", note: "max. 60 s" },
  facebook_reel: { minS: 3, maxS: 90, ratio: "vertical", note: "3–90 s, 9:16" },
  facebook_story: { minS: 3, maxS: 60, ratio: "vertical", note: "3–60 s, 9:16" },
  youtube_short: { maxS: 180, ratio: "vertical", note: "vertikal oder quadratisch, max. 3 min" },
  tiktok_video: { minS: 3, maxS: 600, note: "Maximaldauer hängt vom Konto ab" },
  linkedin_video: { minS: 3, maxS: 1800, note: "3 s – 30 min" },
};

export async function inspectMedia(ref: string) {
  const media = resolveMedia(ref);
  const local = await materialize(media);
  try {
    const { stdout } = await run(config.media.ffprobePath, [
      "-v", "error", "-print_format", "json", "-show_format", "-show_streams", local.file,
    ], 120_000);
    const info = JSON.parse(stdout);
    const v = info.streams?.find((s: any) => s.codec_type === "video");
    const a = info.streams?.find((s: any) => s.codec_type === "audio");
    const duration = Number(info.format?.duration ?? v?.duration ?? 0);
    let width = v?.width ?? 0;
    let height = v?.height ?? 0;
    const rotation = Math.abs(Number(v?.side_data_list?.find((s: any) => s.rotation !== undefined)?.rotation ?? v?.tags?.rotate ?? 0));
    if (rotation === 90 || rotation === 270) [width, height] = [height, width];
    const [fn, fd] = String(v?.avg_frame_rate ?? "0/1").split("/").map(Number);
    const fps = fd ? +(fn / fd).toFixed(2) : undefined;
    const vertical = height > width;
    const checks: Record<string, string> = {};
    if (media.kind === "video") {
      for (const [target, r] of Object.entries(RULES)) {
        const problems: string[] = [];
        if (r.minS && duration < r.minS) problems.push(`zu kurz (< ${r.minS} s)`);
        if (r.maxS && duration > r.maxS) problems.push(`zu lang (> ${r.maxS} s)`);
        if (r.ratio === "vertical" && !vertical) problems.push("nicht vertikal");
        if (v && v.codec_name !== "h264") problems.push(`Codec ${v.codec_name} (H.264 empfohlen)`);
        checks[target] = problems.length ? `⚠️ ${problems.join(", ")} – ${r.note}` : "✓ passt";
      }
    }
    return {
      file: media.filename,
      kind: media.kind,
      size_mb: +(local.size / 1e6).toFixed(2),
      duration_s: +duration.toFixed(2),
      width,
      height,
      aspect: width && height ? `${(width / height).toFixed(3)} (${vertical ? "vertikal" : width === height ? "quadratisch" : "horizontal"})` : undefined,
      fps,
      video_codec: v?.codec_name,
      audio_codec: a?.codec_name ?? "kein Ton",
      checks,
      tip: Object.values(checks).some((c) => c.startsWith("⚠️")) ? "Mit prepare_video lässt sich das Video passend umwandeln." : undefined,
    };
  } finally {
    local.cleanup();
  }
}

// ── Prepare ──────────────────────────────────────────────────────────────

export interface PrepareOptions {
  media: string;
  outputName?: string;
  format: "9:16" | "1:1" | "4:5" | "16:9" | "original";
  fit: "crop" | "blur" | "pad";
  startS?: number;
  maxDurationS?: number;
  subtitles?: string;
  normalizeAudio?: boolean;
  mute?: boolean;
}

const SIZES: Record<string, [number, number]> = {
  "9:16": [1080, 1920],
  "1:1": [1080, 1080],
  "4:5": [1080, 1350],
  "16:9": [1920, 1080],
};

function escapeFilterPath(p: string) {
  return p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

export function outputRef(name: string) {
  return {
    ref: `media://${name}`,
    url: config.publicBaseUrl ? `${config.publicBaseUrl}/media/${encodeURIComponent(name)}` : null,
  };
}

export async function prepareVideo(o: PrepareOptions) {
  const media = resolveMedia(o.media, "video");
  const local = await materialize(media);
  const base = path.parse(media.filename).name.replace(/[^\w.\-]/g, "_");
  const outName = safeMediaName(o.outputName ?? `${base}-${o.format.replace(":", "x")}.mp4`);
  if (!outName.endsWith(".mp4")) throw new Error("output_name muss auf .mp4 enden");
  fs.mkdirSync(config.mediaDir, { recursive: true });
  const outPath = path.join(config.mediaDir, outName);
  try {
    const filters: string[] = [];
    let complex: string | undefined;
    const size = SIZES[o.format];
    if (size) {
      const [w, h] = size;
      if (o.fit === "crop") {
        filters.push(`scale=${w}:${h}:force_original_aspect_ratio=increase`, `crop=${w}:${h}`);
      } else if (o.fit === "pad") {
        filters.push(`scale=${w}:${h}:force_original_aspect_ratio=decrease`, `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black`);
      } else {
        // Blurred background version of the same clip behind the fitted original
        complex =
          `[0:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=20:2[bg];` +
          `[0:v]scale=${w}:${h}:force_original_aspect_ratio=decrease[fg];` +
          `[bg][fg]overlay=(W-w)/2:(H-h)/2`;
      }
    }
    filters.push("fps=30", "format=yuv420p");
    if (o.subtitles) {
      const sub = resolveMedia(o.subtitles, "image" /* any kind, file only */);
      if (!sub.localPath || !sub.filename.endsWith(".srt")) throw new Error("subtitles muss eine media://…srt-Datei sein");
      const fontSize = o.format === "16:9" ? 22 : 14;
      filters.push(
        `subtitles='${escapeFilterPath(sub.localPath)}':force_style='FontName=DejaVu Sans,FontSize=${fontSize},Bold=1,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=0,Alignment=2,MarginV=70'`,
      );
    }
    const vf = complex ? `${complex},${filters.join(",")}` : filters.join(",");

    const args = ["-y", "-hide_banner"];
    if (o.startS) args.push("-ss", String(o.startS));
    args.push("-i", local.file);
    if (o.maxDurationS) args.push("-t", String(o.maxDurationS));
    args.push(complex ? "-filter_complex" : "-vf", vf);
    args.push("-c:v", "libx264", "-preset", "medium", "-crf", "20", "-profile:v", "high", "-pix_fmt", "yuv420p");
    if (o.mute) args.push("-an");
    else {
      if (o.normalizeAudio) args.push("-af", "loudnorm=I=-14:TP=-1.5:LRA=11");
      args.push("-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2");
    }
    args.push("-movflags", "+faststart", outPath);
    await run(config.media.ffmpegPath, args);
  } finally {
    local.cleanup();
  }
  const info = await inspectMedia(`media://${outName}`);
  return { ...outputRef(outName), ...info };
}

// ── Subtitles ────────────────────────────────────────────────────────────

export async function generateSubtitles(o: { media: string; language?: string; outputName?: string; prompt?: string }) {
  if (!config.media.transcribeApiKey) {
    throw new Error("TRANSCRIBE_API_KEY fehlt (OpenAI-kompatible Transkriptions-API, z.B. OpenAI oder Groq).");
  }
  const media = resolveMedia(o.media, "video");
  const local = await materialize(media);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "subs-"));
  const audio = path.join(tmp, "audio.mp3");
  try {
    await run(config.media.ffmpegPath, ["-y", "-hide_banner", "-i", local.file, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", audio]);
    const form = new FormData();
    form.append("file", new Blob([fs.readFileSync(audio)], { type: "audio/mpeg" }), "audio.mp3");
    form.append("model", config.media.transcribeModel);
    form.append("response_format", "srt");
    if (o.language) form.append("language", o.language);
    if (o.prompt) form.append("prompt", o.prompt);
    const res = await fetch(`${config.media.transcribeBaseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.media.transcribeApiKey}` },
      body: form,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Transkription fehlgeschlagen (${res.status}): ${text.slice(0, 300)}`);
    const srt = normalizeSrt(text);
    const base = path.parse(media.filename).name.replace(/[^\w.\-]/g, "_");
    const outName = safeMediaName(o.outputName ?? `${base}.srt`);
    fs.mkdirSync(config.mediaDir, { recursive: true });
    fs.writeFileSync(path.join(config.mediaDir, outName), srt);
    return { ...outputRef(outName), srt };
  } finally {
    local.cleanup();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Some APIs return JSON even when SRT is requested; accept both. */
function normalizeSrt(text: string): string {
  const t = text.trim();
  if (t.startsWith("{")) {
    const j = JSON.parse(t);
    if (typeof j.text === "string" && /-->/.test(j.text)) return j.text.trim() + "\n";
    throw new Error("Transkriptions-API lieferte kein SRT");
  }
  return t + "\n";
}

export function writeSubtitles(name: string, srt: string) {
  const outName = safeMediaName(name);
  if (!outName.endsWith(".srt")) throw new Error("Dateiname muss auf .srt enden");
  if (!/-->/.test(srt)) throw new Error("Inhalt sieht nicht nach SRT aus (fehlende Zeitangaben)");
  fs.mkdirSync(config.mediaDir, { recursive: true });
  fs.writeFileSync(path.join(config.mediaDir, outName), srt.trim() + "\n");
  return outputRef(outName);
}
