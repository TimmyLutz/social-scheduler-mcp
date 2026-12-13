import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { config } from "./config.js";
import { materialize, resolveMedia } from "./media.js";
import { geminiGenerate, startBackgroundJob, type VideoJob } from "./videogen.js";

/**
 * "Faceless" short videos (Reelsta-style) built from:
 *   script scenes (written by Claude) → AI voice (OpenAI-compatible TTS)
 *   → visuals per scene (Pexels stock video, own media, or Gemini AI clip)
 *   → ffmpeg: 9:16 cut, burned-in word captions, optional background music.
 * Every operator uses their own API keys (TTS_API_KEY, PEXELS_API_KEY, GEMINI_API_KEY).
 */

export interface Scene {
  /** Narration spoken by the AI voice. */
  text: string;
  /**
   * Visual: Pexels search terms (default), "media://file" (own image/video),
   * or "ai: <prompt>" for a Gemini AI clip.
   */
  visual?: string;
}

export interface FacelessOptions {
  scenes: Scene[];
  voice?: string;
  voiceInstructions?: string;
  music?: string;
  musicVolume?: number;
  captions?: boolean;
  outputName?: string;
  /** Pexels search language, e.g. de-DE */
  locale?: string;
}

const W = 1080;
const H = 1920;

function run(cmd: string, args: string[], timeoutMs = 10 * 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => {
      err += d;
      if (err.length > 100_000) err = err.slice(-50_000);
    });
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", (e) => {
      clearTimeout(t);
      reject(new Error(`${cmd} nicht gefunden (${e.message}). Ist ffmpeg installiert?`));
    });
    p.on("close", (code) => {
      clearTimeout(t);
      code === 0 ? resolve(out) : reject(new Error(`${path.basename(cmd)} Fehler: ${err.split("\n").filter(Boolean).slice(-3).join(" | ")}`));
    });
  });
}

async function duration(file: string): Promise<number> {
  const out = await run(config.media.ffprobePath, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nk=1:nw=1", file], 60_000);
  return Number(out.trim()) || 0;
}

async function download(url: string, dest: string, headers: Record<string, string> = {}) {
  const res = await fetch(url, { headers });
  if (!res.ok || !res.body) throw new Error(`Download fehlgeschlagen (${res.status})`);
  await pipeline(Readable.fromWeb(res.body as never), fs.createWriteStream(dest));
}

// ── Voice ────────────────────────────────────────────────────────────────

async function tts(text: string, voice: string, instructions: string | undefined, dest: string) {
  const key = config.faceless.ttsApiKey;
  if (!key) throw new Error("TTS_API_KEY fehlt (eigener OpenAI-API-Key für die KI-Stimme).");
  const res = await fetch(`${config.faceless.ttsBaseUrl}/audio/speech`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: config.faceless.ttsModel,
      voice,
      input: text,
      ...(instructions ? { instructions } : {}),
      response_format: "mp3",
    }),
  });
  if (!res.ok) throw new Error(`Sprachausgabe fehlgeschlagen (${res.status}): ${(await res.text()).slice(0, 200)}`);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

// ── Visuals ──────────────────────────────────────────────────────────────

interface Visual {
  file: string;
  kind: "image" | "video";
  credit?: string;
}

async function pexelsClip(query: string, minDuration: number, dest: string, locale: string | undefined, used: Set<number>): Promise<Visual> {
  const key = config.faceless.pexelsApiKey;
  if (!key) throw new Error("PEXELS_API_KEY fehlt (kostenlos auf pexels.com/api) – oder pro Szene ein eigenes Medium/ai: angeben.");
  const tryQuery = async (orientation: string) => {
    const u = new URL("https://api.pexels.com/v1/videos/search");
    u.search = new URLSearchParams({ query, orientation, per_page: "15", size: "medium", ...(locale ? { locale } : {}) }).toString();
    const res = await fetch(u, { headers: { Authorization: key } });
    if (!res.ok) throw new Error(`Pexels-Suche fehlgeschlagen (${res.status})`);
    return ((await res.json()) as any).videos as any[];
  };
  let videos = await tryQuery("portrait");
  if (!videos?.length) videos = await tryQuery("landscape");
  if (!videos?.length) throw new Error(`Kein Stockvideo für «${query}» gefunden – andere Suchbegriffe wählen.`);
  const fresh = videos.filter((v) => !used.has(v.id));
  const pool = fresh.length ? fresh : videos;
  const v = pool.find((x) => x.duration >= minDuration) ?? pool[0];
  used.add(v.id);
  const files = (v.video_files as any[])
    .filter((f) => f.file_type === "video/mp4" && f.link)
    .sort((a, b) => Math.abs((a.width ?? 0) - W) - Math.abs((b.width ?? 0) - W));
  if (!files.length) throw new Error("Pexels lieferte keine MP4-Datei");
  await download(files[0].link, dest);
  return { file: dest, kind: "video", credit: `${v.user?.name ?? "Pexels"} (${v.url})` };
}

async function sceneVisual(scene: Scene, idx: number, minDuration: number, tmp: string, o: FacelessOptions, used: Set<number>): Promise<Visual> {
  const visual = (scene.visual ?? scene.text.split(/\s+/).slice(0, 4).join(" ")).trim();
  if (visual.startsWith("media://") || /^https?:\/\//.test(visual)) {
    const m = resolveMedia(visual);
    const local = await materialize(m);
    const dest = path.join(tmp, `v${idx}${path.extname(local.file) || ".bin"}`);
    fs.copyFileSync(local.file, dest);
    local.cleanup();
    return { file: dest, kind: m.kind };
  }
  if (/^ai:/i.test(visual)) {
    if (!config.videogen.geminiApiKey) throw new Error("Für «ai:»-Szenen wird GEMINI_API_KEY benötigt.");
    const dest = path.join(tmp, `v${idx}.mp4`);
    await geminiGenerate({ prompt: visual.slice(3).trim(), aspectRatio: "9:16", resolution: "720p" }, dest);
    return { file: dest, kind: "video", credit: "KI-generiert (Gemini)" };
  }
  return pexelsClip(visual, minDuration, path.join(tmp, `v${idx}.mp4`), o.locale, used);
}

// ── Captions ─────────────────────────────────────────────────────────────

function srtTime(s: number) {
  const ms = Math.max(0, Math.round(s * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const sec = Math.floor((ms % 60_000) / 1000);
  const r = ms % 1000;
  const p = (n: number, l = 2) => String(n).padStart(l, "0");
  return `${p(h)}:${p(m)}:${p(sec)},${p(r, 3)}`;
}

/** Short caption chunks (≈3–4 words), timed proportionally to text length within each scene. */
export function buildCaptions(scenes: { text: string; start: number; duration: number }[]): string {
  const out: string[] = [];
  let n = 1;
  for (const sc of scenes) {
    const words = sc.text.trim().split(/\s+/).filter(Boolean);
    const chunks: string[] = [];
    for (let i = 0; i < words.length; ) {
      let take = Math.min(4, words.length - i);
      // end chunk at punctuation if possible
      for (let k = 1; k <= take; k++) {
        if (/[.,!?;:]$/.test(words[i + k - 1]) && k >= 2) {
          take = k;
          break;
        }
      }
      chunks.push(words.slice(i, i + take).join(" "));
      i += take;
    }
    const total = chunks.reduce((a, c) => a + c.length + 1, 0) || 1;
    let t = sc.start;
    for (const c of chunks) {
      const d = sc.duration * ((c.length + 1) / total);
      out.push(`${n++}\n${srtTime(t)} --> ${srtTime(t + d - 0.02)}\n${c}\n`);
      t += d;
    }
  }
  return out.join("\n");
}

function escapeFilterPath(p: string) {
  return p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

// ── Assembly ─────────────────────────────────────────────────────────────

async function renderScene(v: Visual, audio: string, dur: number, dest: string) {
  const fill = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
  const frames = Math.ceil(dur * 30);
  const args = ["-y", "-hide_banner"];
  let vf: string;
  if (v.kind === "image") {
    args.push("-loop", "1", "-framerate", "30", "-i", v.file);
    // gentle Ken-Burns zoom on still images
    vf = `scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='min(zoom+0.0008,1.15)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=30`;
  } else {
    args.push("-stream_loop", "-1", "-i", v.file);
    vf = `${fill},fps=30`;
  }
  args.push("-i", audio, "-map", "0:v", "-map", "1:a", "-t", dur.toFixed(3));
  args.push("-vf", `${vf},format=yuv420p`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20");
  args.push("-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2", dest);
  await run(config.media.ffmpegPath, args);
}

export async function buildFacelessVideo(o: FacelessOptions, outPath: string, job?: VideoJob): Promise<Partial<VideoJob>> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "faceless-"));
  const progress = (s: string) => job && (job.progress = s);
  try {
    const voice = o.voice ?? config.faceless.voice;
    const used = new Set<number>();
    const credits: string[] = [];
    const timed: { text: string; start: number; duration: number }[] = [];
    const segments: string[] = [];
    let t = 0;

    for (let i = 0; i < o.scenes.length; i++) {
      const sc = o.scenes[i];
      progress(`Szene ${i + 1}/${o.scenes.length}: Stimme`);
      const audio = path.join(tmp, `a${i}.mp3`);
      await tts(sc.text, voice, o.voiceInstructions, audio);
      const dur = (await duration(audio)) + 0.25; // small breathing pause
      progress(`Szene ${i + 1}/${o.scenes.length}: Bild/Clip`);
      const visual = await sceneVisual(sc, i, dur, tmp, o, used);
      if (visual.credit) credits.push(visual.credit);
      progress(`Szene ${i + 1}/${o.scenes.length}: Schnitt`);
      const seg = path.join(tmp, `s${i}.mp4`);
      await renderScene(visual, audio, dur, seg);
      segments.push(seg);
      timed.push({ text: sc.text, start: t, duration: dur });
      t += dur;
    }

    progress("Zusammenfügen, Untertitel und Musik");
    const list = path.join(tmp, "list.txt");
    fs.writeFileSync(list, segments.map((s) => `file '${s.replace(/'/g, "'\\''")}'`).join("\n"));
    const joined = path.join(tmp, "joined.mp4");
    await run(config.media.ffmpegPath, ["-y", "-hide_banner", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", joined]);

    const args = ["-y", "-hide_banner", "-i", joined];
    const filters: string[] = [];
    let vMap = "0:v";
    let aMap = "0:a";
    if (o.captions ?? true) {
      const srt = path.join(tmp, "captions.srt");
      fs.writeFileSync(srt, buildCaptions(timed));
      filters.push(
        `[0:v]subtitles='${escapeFilterPath(srt)}':force_style='FontName=DejaVu Sans,FontSize=20,Bold=1,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=3,Shadow=1,Alignment=10,MarginV=0'[v]`,
      );
      vMap = "[v]";
    }
    if (o.music) {
      const m = resolveMedia(o.music, "video" /* audio file – kind irrelevant */);
      const local = await materialize(m);
      const music = path.join(tmp, `music${path.extname(local.file)}`);
      fs.copyFileSync(local.file, music);
      local.cleanup();
      args.push("-stream_loop", "-1", "-i", music);
      const vol = o.musicVolume ?? 0.12;
      filters.push(`[1:a]volume=${vol}[m];[0:a][m]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]`);
      aMap = "[a]";
    }
    if (filters.length) args.push("-filter_complex", filters.join(";"));
    args.push("-map", vMap, "-map", aMap, "-t", t.toFixed(3));
    args.push("-c:v", vMap === "0:v" ? "copy" : "libx264", ...(vMap === "0:v" ? [] : ["-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p"]));
    args.push("-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", outPath);
    await run(config.media.ffmpegPath, args, 20 * 60_000);

    progress("fertig");
    return {
      duration_s: +t.toFixed(1),
      credits: credits.length ? [...new Set(credits)] : undefined,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export function startFacelessJob(o: FacelessOptions): VideoJob {
  if (!o.scenes.length) throw new Error("Mindestens eine Szene angeben");
  // Validate up front so no paid voice generation is wasted.
  if (o.music) resolveMedia(o.music, "video");
  for (const [i, sc] of o.scenes.entries()) {
    const v = (sc.visual ?? "").trim();
    if (v.startsWith("media://") || /^https?:\/\//.test(v)) resolveMedia(v);
    else if (/^ai:/i.test(v)) {
      if (!config.videogen.geminiApiKey) throw new Error(`Szene ${i + 1}: «ai:» braucht einen eigenen GEMINI_API_KEY.`);
    } else if (!config.faceless.pexelsApiKey) {
      throw new Error(`Szene ${i + 1}: Für Stockvideos wird ein PEXELS_API_KEY benötigt (kostenlos auf pexels.com/api) – oder visual als media://… bzw. ai: angeben.`);
    }
  }
  const prompt = o.scenes.map((s) => s.text).join(" ");
  return startBackgroundJob("faceless", prompt, o.outputName ?? "faceless-{id}.mp4", (out, job) => buildFacelessVideo(o, out, job));
}
