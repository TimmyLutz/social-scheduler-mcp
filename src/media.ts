import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { config } from "./config.js";

const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v", ".webm", ".avi", ".mkv"]);
const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);

export interface ResolvedMedia {
  /** Publicly reachable URL (needed by Instagram & Facebook). */
  url?: string;
  /** Local file path, if the media lives in MEDIA_DIR. */
  localPath?: string;
  kind: "image" | "video";
  filename: string;
}

export function safeMediaName(name: string): string {
  const base = path.basename(name);
  if (!/^[\w.\-]+$/.test(base) || base.startsWith(".")) {
    throw new Error(`Ungültiger Dateiname: ${name} (erlaubt: Buchstaben, Zahlen, . _ -)`);
  }
  return base;
}

export function detectKind(nameOrUrl: string, explicit?: "image" | "video"): "image" | "video" {
  if (explicit) return explicit;
  let p = nameOrUrl;
  try {
    p = new URL(nameOrUrl).pathname;
  } catch {
    /* not a URL */
  }
  const ext = path.extname(p).toLowerCase();
  if (VIDEO_EXT.has(ext)) return "video";
  if (IMAGE_EXT.has(ext)) return "image";
  throw new Error(
    `Medientyp von "${nameOrUrl}" nicht erkennbar. Bitte media_type ("image" oder "video") angeben.`,
  );
}

export function resolveMedia(input: string, explicit?: "image" | "video"): ResolvedMedia {
  if (input.startsWith("media://")) {
    const filename = safeMediaName(input.slice("media://".length));
    const localPath = path.join(config.mediaDir, filename);
    if (!fs.existsSync(localPath)) throw new Error(`Datei ${filename} nicht in MEDIA_DIR gefunden`);
    const url = config.publicBaseUrl ? `${config.publicBaseUrl}/media/${encodeURIComponent(filename)}` : undefined;
    return { url, localPath, kind: detectKind(filename, explicit), filename };
  }
  const u = new URL(input);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("media_url muss http(s) sein");
  return { url: u.toString(), kind: detectKind(input, explicit), filename: path.basename(u.pathname) || "media" };
}

export function requirePublicUrl(m: ResolvedMedia, platform: string): string {
  if (!m.url) {
    throw new Error(
      `${platform} lädt Medien selbst von einer öffentlichen URL. Setze PUBLIC_BASE_URL, damit media://-Dateien öffentlich erreichbar sind, oder nutze eine öffentliche https-URL.`,
    );
  }
  return m.url;
}

/** Returns a local file for the media, downloading it to a temp file if needed. */
export async function materialize(m: ResolvedMedia): Promise<{ file: string; size: number; cleanup: () => void }> {
  if (m.localPath) {
    return { file: m.localPath, size: fs.statSync(m.localPath).size, cleanup: () => {} };
  }
  const res = await fetch(m.url!);
  if (!res.ok || !res.body) throw new Error(`Download fehlgeschlagen (${res.status}) für ${m.url}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "social-mcp-"));
  const file = path.join(dir, safeMediaName(m.filename.replace(/[^\w.\-]/g, "_") || "media.bin"));
  await pipeline(Readable.fromWeb(res.body as never), fs.createWriteStream(file));
  return {
    file,
    size: fs.statSync(file).size,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
