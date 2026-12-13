import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { materialize, resolveMedia, safeMediaName } from "./media.js";
import { outputRef } from "./mediatools.js";

/**
 * AI video generation. Runs in the background (generation can take minutes),
 * so the MCP tool returns a job id immediately; poll with video_job_status.
 *
 * Provider "gemini": Google Gemini API, Interactions endpoint with the Omni
 * Flash video model (successor of the Veo 3.1 preview models).
 * Docs: https://ai.google.dev/gemini-api/docs/omni
 */

export interface VideoJob {
  id: string;
  provider: string;
  prompt: string;
  status: "running" | "done" | "failed";
  startedAt: string;
  finishedAt?: string;
  outputName: string;
  ref?: string;
  url?: string | null;
  error?: string;
}

const jobs = new Map<string, VideoJob>();

function persist() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(path.join(config.dataDir, "video-jobs.json"), JSON.stringify([...jobs.values()].slice(-100), null, 2));
}

function load() {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(config.dataDir, "video-jobs.json"), "utf8")) as VideoJob[];
    for (const j of list) {
      if (j.status === "running") Object.assign(j, { status: "failed", error: "Server wurde während der Erzeugung neu gestartet" });
      jobs.set(j.id, j);
    }
  } catch {
    /* none yet */
  }
}
let loaded = false;

export interface GenerateOptions {
  prompt: string;
  aspectRatio?: "9:16" | "16:9";
  resolution?: "720p" | "1080p";
  startImage?: string;
  outputName?: string;
}

async function geminiGenerate(o: GenerateOptions, outPath: string): Promise<void> {
  const key = config.videogen.geminiApiKey;
  if (!key) throw new Error("GEMINI_API_KEY fehlt (Google AI Studio → API-Key erstellen).");
  const input: unknown[] = [];
  if (o.startImage) {
    const img = resolveMedia(o.startImage, "image");
    const local = await materialize(img);
    try {
      const ext = path.extname(img.filename).toLowerCase();
      input.push({
        type: "image",
        data: fs.readFileSync(local.file).toString("base64"),
        mime_type: ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg",
      });
    } finally {
      local.cleanup();
    }
  }
  input.push({ type: "text", text: o.prompt });

  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      model: config.videogen.geminiModel,
      input: input.length === 1 ? o.prompt : input,
      response_format: { type: "video", aspect_ratio: o.aspectRatio ?? "9:16", resolution: o.resolution ?? "720p" },
      background: false,
      store: false,
      stream: false,
    }),
    signal: AbortSignal.timeout(15 * 60_000),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini-Videoerzeugung fehlgeschlagen (${res.status}): ${json.error?.message ?? JSON.stringify(json).slice(0, 300)}`);

  const video = (json.steps ?? [])
    .flatMap((s: any) => s.content ?? [])
    .find((c: any) => c.type === "video");
  if (!video) throw new Error(`Keine Videoausgabe erhalten (Status: ${json.status ?? "?"}). Evtl. wurde der Prompt von den Richtlinien blockiert.`);
  if (video.data) {
    fs.writeFileSync(outPath, Buffer.from(video.data, "base64"));
    return;
  }
  if (video.uri) {
    const dl = await fetch(video.uri, { headers: { "x-goog-api-key": key } });
    if (!dl.ok) throw new Error(`Download des Videos fehlgeschlagen (${dl.status})`);
    fs.writeFileSync(outPath, Buffer.from(await dl.arrayBuffer()));
    return;
  }
  throw new Error("Videoausgabe ohne Daten");
}

export function startVideoJob(o: GenerateOptions): VideoJob {
  if (!loaded) {
    load();
    loaded = true;
  }
  const provider = config.videogen.provider;
  if (provider !== "gemini") throw new Error(`Unbekannter VIDEO_PROVIDER: ${provider}`);
  if (!config.videogen.geminiApiKey) throw new Error("GEMINI_API_KEY fehlt (Google AI Studio → API-Key erstellen).");
  const id = randomUUID().slice(0, 8);
  const outputName = safeMediaName(o.outputName ?? `ki-video-${id}.mp4`);
  if (!outputName.endsWith(".mp4")) throw new Error("output_name muss auf .mp4 enden");
  const job: VideoJob = { id, provider, prompt: o.prompt, status: "running", startedAt: new Date().toISOString(), outputName };
  jobs.set(id, job);
  persist();
  fs.mkdirSync(config.mediaDir, { recursive: true });
  const outPath = path.join(config.mediaDir, outputName);
  void geminiGenerate(o, outPath)
    .then(() => {
      Object.assign(job, { status: "done", finishedAt: new Date().toISOString(), ...outputRef(outputName) });
    })
    .catch((e: Error) => {
      Object.assign(job, { status: "failed", finishedAt: new Date().toISOString(), error: e.message });
    })
    .finally(persist);
  return job;
}

export function getVideoJob(id?: string): VideoJob | VideoJob[] | undefined {
  if (!loaded) {
    load();
    loaded = true;
  }
  if (id) return jobs.get(id);
  return [...jobs.values()].slice(-20).reverse();
}
