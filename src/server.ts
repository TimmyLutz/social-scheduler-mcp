import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { accountSummary, bestTimes, collectPosts, configuredAnalyticsPlatforms, type AnalyticsPlatform } from "./analytics.js";
import { listComments, replyToComment, setCommentHidden } from "./comments.js";
import {
  config,
  facebookConfigured,
  instagramConfigured,
  linkedinAppConfigured,
  tiktokAppConfigured,
  youtubeConfigured,
} from "./config.js";
import { startFacelessJob } from "./faceless.js";
import { getVideoJob, startVideoJob } from "./videogen.js";
import { generateSubtitles, inspectMedia, prepareVideo, writeSubtitles } from "./mediatools.js";
import { linkedinStatus } from "./platforms/linkedin.js";
import { tiktokStatus } from "./platforms/tiktok.js";
import { facebookStatus } from "./platforms/facebook.js";
import { instagramStatus } from "./platforms/instagram.js";
import { youtubeStatus } from "./platforms/youtube.js";
import { publish } from "./publisher.js";
import type { Scheduler } from "./scheduler.js";
import type { JobStore } from "./store.js";
import { formatInZone, parseScheduleTime } from "./time.js";
import { TARGETS, TARGET_DESCRIPTIONS, type Job, type PostContent } from "./types.js";

const targetEnum = z.enum(TARGETS);

const contentShape = {
  targets: z
    .array(targetEnum)
    .min(1)
    .describe(
      "Wohin gepostet wird. Mehrere Ziele = Cross-Posting desselben Mediums. " +
        Object.entries(TARGET_DESCRIPTIONS).map(([k, v]) => `${k}: ${v}`).join("; "),
    ),
  media_url: z
    .string()
    .describe(
      "Öffentliche https-URL der Bild-/Videodatei (direkter Download-Link) ODER media://<dateiname> für Dateien im MEDIA_DIR des Servers.",
    ),
  media_type: z.enum(["image", "video"]).optional().describe("Nur nötig, wenn die Dateiendung den Typ nicht verrät."),
  caption: z.string().max(2200).optional().describe("Beschriftung/Beschreibung inkl. Hashtags (Instagram max. 2200 Zeichen). Wird bei Stories ignoriert."),
  title: z.string().max(100).optional().describe("Titel (YouTube; optional Facebook-Reel). Standard: erste Zeile der Caption."),
  tags: z.array(z.string()).optional().describe("YouTube-Tags"),
  cover_url: z.string().url().optional().describe("Cover-Bild-URL für Instagram-Reels"),
  share_to_feed: z.boolean().optional().describe("Instagram-Reel auch im Feed anzeigen (Standard: true)"),
  youtube_privacy: z.enum(["public", "unlisted", "private"]).optional().describe("YouTube-Sichtbarkeit (Standard: public)"),
  made_for_kids: z.boolean().optional().describe("YouTube: speziell für Kinder (Standard: false)"),
  ai_generated: z.boolean().optional().describe("Inhalt als KI-generiert kennzeichnen (Facebook/YouTube/TikTok)"),
  tiktok_privacy: z
    .enum(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"])
    .optional()
    .describe("TikTok-Sichtbarkeit (Standard aus TIKTOK_DEFAULT_PRIVACY; ohne App-Audit nur SELF_ONLY)"),
  disable_comments: z.boolean().optional().describe("Kommentare deaktivieren (TikTok)"),
};

type ContentArgs = {
  media_url: string;
  media_type?: "image" | "video";
  caption?: string;
  title?: string;
  tags?: string[];
  cover_url?: string;
  share_to_feed?: boolean;
  youtube_privacy?: "public" | "unlisted" | "private";
  made_for_kids?: boolean;
  ai_generated?: boolean;
  tiktok_privacy?: string;
  disable_comments?: boolean;
};

function toContent(a: ContentArgs): PostContent {
  return {
    mediaUrl: a.media_url,
    mediaType: a.media_type,
    caption: a.caption,
    title: a.title,
    tags: a.tags,
    coverUrl: a.cover_url,
    shareToFeed: a.share_to_feed,
    youtubePrivacy: a.youtube_privacy,
    madeForKids: a.made_for_kids,
    aiGenerated: a.ai_generated,
    tiktokPrivacy: a.tiktok_privacy,
    disableComments: a.disable_comments,
  };
}

const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });
const json = (o: unknown) => text(JSON.stringify(o, null, 2));
const fail = (s: string) => ({ ...text(s), isError: true });

function describeJob(j: Job) {
  return {
    id: j.id,
    group: j.groupId,
    target: j.target,
    status: j.status,
    run_at: j.runAt,
    run_at_local: formatInZone(j.runAt, config.defaultTimezone),
    media: j.content.mediaUrl,
    caption: j.content.caption?.slice(0, 120),
    attempts: j.attempts,
    result: j.result,
    last_error: j.lastError,
  };
}

export function createServer(store: JobStore, scheduler: Scheduler): McpServer {
  const server = new McpServer(
    { name: "social-scheduler-mcp", version: "0.3.0" },
    {
      instructions:
        "Veröffentlicht und plant Instagram-Reels/-Stories, Facebook-Reels/-Stories, YouTube-Shorts, TikTok- und LinkedIn-Videos; " +
        "liefert Statistiken, verwaltet Kommentare und bereitet Videos auf (Format, Untertitel). " +
        "Antworten auf Kommentare immer erst als Entwurf zeigen und nur nach ausdrücklicher Freigabe senden. " +
        `Zeiten ohne Offset gelten in ${config.defaultTimezone}. ` +
        "Vor dem ersten Posten account_status aufrufen. Vor publish_now immer den Nutzer bestätigen lassen, da Posts sofort öffentlich sind.",
    },
  );

  server.registerTool(
    "account_status",
    {
      title: "Kontostatus prüfen",
      description: "Zeigt, welche Plattformen konfiguriert sind, prüft die Tokens und das Instagram-Veröffentlichungslimit (100 Posts / 24 h).",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      const out: Record<string, unknown> = {
        timezone: config.defaultTimezone,
        server_time: new Date().toISOString(),
        media_dir_public: Boolean(config.publicBaseUrl),
      };
      const check = async (name: string, configured: boolean, fn: () => Promise<unknown>) => {
        if (!configured) return void (out[name] = "nicht konfiguriert");
        try {
          out[name] = { ok: true, ...(await fn() as object) };
        } catch (e) {
          out[name] = { ok: false, error: (e as Error).message };
        }
      };
      await Promise.all([
        check("instagram", instagramConfigured(), instagramStatus),
        check("facebook", facebookConfigured(), facebookStatus),
        check("youtube", youtubeConfigured(), youtubeStatus),
        check("tiktok", tiktokAppConfigured(), tiktokStatus),
        check("linkedin", linkedinAppConfigured(), linkedinStatus),
      ]);
      return json(out);
    },
  );

  server.registerTool(
    "publish_now",
    {
      title: "Sofort veröffentlichen",
      description:
        "Veröffentlicht ein Bild/Video SOFORT auf den gewählten Zielen (z.B. instagram_reel + facebook_reel + youtube_short). " +
        "Achtung: öffentlich und nicht rückgängig zu machen – vorher Bestätigung des Nutzers einholen. " +
        "Instagram/Facebook holen die Datei selbst von der URL; sie muss öffentlich erreichbar sein.",
      inputSchema: contentShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (args) => {
      const content = toContent(args);
      const results = await Promise.allSettled(args.targets.map((t) => publish(t, content)));
      const out = args.targets.map((t, i) => {
        const r = results[i];
        return r.status === "fulfilled" ? { target: t, ok: true, ...r.value } : { target: t, ok: false, error: (r.reason as Error).message };
      });
      const anyFail = out.some((o) => !o.ok);
      return { ...json(out), isError: anyFail && out.every((o) => !o.ok) };
    },
  );

  server.registerTool(
    "schedule_post",
    {
      title: "Post planen",
      description:
        "Plant einen Post für einen späteren Zeitpunkt auf einem oder mehreren Zielen. Der Server veröffentlicht automatisch zur geplanten Zeit " +
        `(muss dafür laufen). Zeiten ohne Offset gelten in ${config.defaultTimezone}.`,
      inputSchema: {
        ...contentShape,
        scheduled_at: z
          .string()
          .describe(`Zeitpunkt, z.B. "2026-12-24T18:00" (${config.defaultTimezone}) oder ISO 8601 mit Offset "2026-12-24T18:00:00+01:00".`),
        youtube_native_schedule: z
          .boolean()
          .optional()
          .describe("YouTube-Ziele sofort als 'privat' hochladen und von YouTube selbst zur geplanten Zeit veröffentlichen lassen (robuster)."),
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    async (args) => {
      let runAt: Date;
      try {
        runAt = parseScheduleTime(args.scheduled_at, config.defaultTimezone);
      } catch (e) {
        return fail((e as Error).message);
      }
      if (runAt.getTime() < Date.now() - 60_000) {
        return fail(`Der Zeitpunkt ${formatInZone(runAt, config.defaultTimezone)} liegt in der Vergangenheit.`);
      }
      const content = toContent(args);
      const groupId = randomUUID().slice(0, 8);
      const created: unknown[] = [];
      for (const target of args.targets) {
        if (args.youtube_native_schedule && target.startsWith("youtube_")) {
          try {
            const r = await publish(target, content, { publishAt: runAt });
            created.push({ target, scheduled_natively_on_youtube: true, ...r });
          } catch (e) {
            created.push({ target, ok: false, error: (e as Error).message });
          }
          continue;
        }
        created.push(describeJob(store.create(target, content, runAt, groupId)));
      }
      return json({ scheduled_for: formatInZone(runAt, config.defaultTimezone), group: groupId, jobs: created });
    },
  );

  server.registerTool(
    "list_scheduled",
    {
      title: "Geplante Posts anzeigen",
      description: "Listet geplante, laufende, veröffentlichte, fehlgeschlagene oder abgebrochene Posts.",
      inputSchema: {
        status: z.enum(["scheduled", "running", "published", "failed", "cancelled", "all"]).optional().describe("Standard: scheduled"),
        target: targetEnum.optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ status, target, limit }) => {
      const s = status ?? "scheduled";
      const jobs = store.list({ status: s === "all" ? undefined : s, target });
      const shown = (s === "scheduled" ? jobs : jobs.reverse()).slice(0, limit ?? 50);
      return json({ count: jobs.length, jobs: shown.map(describeJob) });
    },
  );

  server.registerTool(
    "cancel_scheduled",
    {
      title: "Geplanten Post abbrechen",
      description: "Bricht einen geplanten Post (Job-ID) oder eine ganze Gruppe (group) ab.",
      inputSchema: {
        id: z.string().optional().describe("Job-ID"),
        group: z.string().optional().describe("Gruppen-ID (alle Ziele eines schedule_post-Aufrufs)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ id, group }) => {
      if (!id && !group) return fail("id oder group angeben");
      const jobs = store.list({ status: "scheduled" }).filter((j) => j.id === id || (group && j.groupId === group));
      if (!jobs.length) return fail("Kein passender geplanter Post gefunden (evtl. bereits veröffentlicht).");
      for (const j of jobs) store.update(j.id, { status: "cancelled" });
      return json({ cancelled: jobs.map((j) => j.id) });
    },
  );

  server.registerTool(
    "reschedule_post",
    {
      title: "Post verschieben / bearbeiten",
      description: "Ändert Zeitpunkt und/oder Caption eines geplanten (oder fehlgeschlagenen) Posts. Fehlgeschlagene Posts werden dadurch neu eingeplant.",
      inputSchema: {
        id: z.string(),
        scheduled_at: z.string().optional(),
        caption: z.string().max(2200).optional(),
        media_url: z.string().optional(),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ id, scheduled_at, caption, media_url }) => {
      const job = store.get(id);
      if (!job) return fail(`Job ${id} nicht gefunden`);
      if (!["scheduled", "failed", "cancelled"].includes(job.status)) return fail(`Job ${id} ist ${job.status} und kann nicht geändert werden`);
      let runAt = job.runAt;
      if (scheduled_at) {
        try {
          runAt = parseScheduleTime(scheduled_at, config.defaultTimezone).toISOString();
        } catch (e) {
          return fail((e as Error).message);
        }
      }
      const updated = store.update(id, {
        runAt,
        status: "scheduled",
        attempts: 0,
        lastError: undefined,
        content: { ...job.content, ...(caption !== undefined ? { caption } : {}), ...(media_url ? { mediaUrl: media_url } : {}) },
      });
      return json(describeJob(updated));
    },
  );

  server.registerTool(
    "run_scheduler_now",
    {
      title: "Fällige Posts jetzt verarbeiten",
      description: "Verarbeitet sofort alle fälligen geplanten Posts (statt auf den nächsten Scheduler-Durchlauf zu warten).",
      inputSchema: {},
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    async () => {
      const due = store.due().map((j) => j.id);
      await scheduler.tick();
      return json({ processed: due.map((id) => describeJob(store.get(id)!)) });
    },
  );

  server.registerTool(
    "list_media",
    {
      title: "Mediendateien auf dem Server",
      description: "Listet Dateien im MEDIA_DIR des Servers (verwendbar als media://<dateiname>).",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      if (!fs.existsSync(config.mediaDir)) return json({ files: [] });
      const files = fs
        .readdirSync(config.mediaDir)
        .filter((f) => !f.startsWith("."))
        .map((f) => {
          const st = fs.statSync(path.join(config.mediaDir, f));
          return { ref: `media://${f}`, size_mb: +(st.size / 1e6).toFixed(2), modified: st.mtime.toISOString() };
        });
      return json({ public_base_url: config.publicBaseUrl ?? null, files });
    },
  );

  registerExtraTools(server);
  return server;
}

function registerExtraTools(server: McpServer) {
  const analyticsPlatform = z.enum(["instagram", "facebook", "youtube", "tiktok", "all"]);
  const resolvePlatforms = (p?: string): AnalyticsPlatform[] =>
    !p || p === "all" ? configuredAnalyticsPlatforms() : [p as AnalyticsPlatform];

  // ── Statistics ──────────────────────────────────────────────────────────
  server.registerTool(
    "get_analytics",
    {
      title: "Statistiken abrufen",
      description:
        "Liefert Konto-Kennzahlen und Statistiken der letzten Posts (Aufrufe, Reichweite, Likes, Kommentare, Shares, Saves) für Instagram, Facebook, YouTube und TikTok. " +
        "Ideal, um zu sehen, welche Posts gut laufen.",
      inputSchema: {
        platform: analyticsPlatform.optional().describe("Standard: all (alle konfigurierten)"),
        posts: z.number().int().min(1).max(50).optional().describe("Anzahl letzter Posts pro Plattform (Standard 10)"),
        days: z.number().int().min(1).max(30).optional().describe("Zeitraum für Konto-Kennzahlen (Instagram), Standard 28"),
        sort_by: z.enum(["recent", "views", "interactions"]).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ platform, posts, days, sort_by }) => {
      const platforms = resolvePlatforms(platform);
      if (!platforms.length) return fail("Keine Plattform konfiguriert.");
      const out: Record<string, unknown> = {};
      await Promise.all(
        platforms.map(async (p) => {
          try {
            const [account, list] = await Promise.all([accountSummary(p, days ?? 28), collectPosts(p, posts ?? 10)]);
            if (sort_by === "views") list.sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
            if (sort_by === "interactions") list.sort((a, b) => b.interactions - a.interactions);
            out[p] = { account, posts: list };
          } catch (e) {
            out[p] = { error: (e as Error).message };
          }
        }),
      );
      return json(out);
    },
  );

  server.registerTool(
    "best_posting_times",
    {
      title: "Beste Posting-Zeiten",
      description: `Analysiert die letzten Posts und zeigt, an welchen Wochentagen und Uhrzeiten (${config.defaultTimezone}) das Engagement am höchsten war.`,
      inputSchema: {
        platform: analyticsPlatform.optional(),
        posts: z.number().int().min(5).max(50).optional().describe("Posts pro Plattform (Standard 50)"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ platform, posts }) => {
      const platforms = resolvePlatforms(platform);
      const result: Record<string, unknown> = {};
      const all = [];
      for (const p of platforms) {
        try {
          const list = await collectPosts(p, posts ?? 50, p === "instagram");
          all.push(...list);
          result[p] = bestTimes(list, config.defaultTimezone);
        } catch (e) {
          result[p] = { error: (e as Error).message };
        }
      }
      if (platforms.length > 1) result.combined = bestTimes(all, config.defaultTimezone);
      return json(result);
    },
  );

  // ── Comments ────────────────────────────────────────────────────────────
  const commentPlatform = z.enum(["instagram", "facebook", "youtube"]);

  server.registerTool(
    "list_comments",
    {
      title: "Kommentare lesen",
      description:
        "Holt Kommentare der letzten Posts (oder eines bestimmten Posts) von Instagram, Facebook oder YouTube und markiert, ob schon geantwortet wurde. " +
        "Danach kann Claude Antwortvorschläge formulieren; gesendet wird erst mit reply_to_comment nach Freigabe.",
      inputSchema: {
        platform: z.enum(["instagram", "facebook", "youtube", "all"]).optional().describe("Standard: all"),
        post_id: z.string().optional().describe("Nur Kommentare dieses Posts/Videos"),
        posts: z.number().int().min(1).max(25).optional().describe("Wie viele letzte Posts durchsucht werden (Standard 5)"),
        limit: z.number().int().min(1).max(100).optional().describe("Max. Kommentare pro Post (Standard 25)"),
        unanswered_only: z.boolean().optional().describe("Nur unbeantwortete Kommentare (Standard true)"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ platform, post_id, posts, limit, unanswered_only }) => {
      const configured: Record<string, boolean> = {
        instagram: instagramConfigured(),
        facebook: facebookConfigured(),
        youtube: youtubeConfigured(),
      };
      const platforms = (!platform || platform === "all" ? Object.keys(configured).filter((k) => configured[k]) : [platform]) as (
        | "instagram"
        | "facebook"
        | "youtube"
      )[];
      const out: Record<string, unknown> = {};
      for (const p of platforms) {
        try {
          let items = await listComments(p, { postId: post_id, posts: posts ?? 5, limit: limit ?? 25 });
          if (unanswered_only ?? true) items = items.filter((c) => !c.answered);
          items.sort((a, b) => b.created_at.localeCompare(a.created_at));
          out[p] = { count: items.length, comments: items };
        } catch (e) {
          out[p] = { error: (e as Error).message };
        }
      }
      return json(out);
    },
  );

  server.registerTool(
    "reply_to_comment",
    {
      title: "Auf Kommentar antworten",
      description:
        "Veröffentlicht eine Antwort auf einen Kommentar. NUR aufrufen, nachdem der Nutzer genau diesen Antworttext ausdrücklich freigegeben hat.",
      inputSchema: {
        platform: commentPlatform,
        comment_id: z.string(),
        text: z.string().min(1).max(2200),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ platform, comment_id, text }) => {
      try {
        return json({ ok: true, ...(await replyToComment(platform, comment_id, text)) });
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  );

  server.registerTool(
    "hide_comment",
    {
      title: "Kommentar aus-/einblenden",
      description: "Blendet einen Kommentar auf Instagram oder Facebook aus (z.B. Spam) oder wieder ein. Vorher Nutzer fragen.",
      inputSchema: {
        platform: z.enum(["instagram", "facebook"]),
        comment_id: z.string(),
        hidden: z.boolean().optional().describe("true = ausblenden (Standard), false = wieder einblenden"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ platform, comment_id, hidden }) => {
      try {
        await setCommentHidden(platform, comment_id, hidden ?? true);
        return json({ ok: true, comment_id, hidden: hidden ?? true });
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  );

  // ── Media preparation ───────────────────────────────────────────────────
  server.registerTool(
    "inspect_media",
    {
      title: "Video/Bild prüfen",
      description: "Zeigt Dauer, Auflösung, Format und Codec einer Datei und prüft, ob sie für Reels, Stories, Shorts, TikTok und LinkedIn passt.",
      inputSchema: { media: z.string().describe("media://<datei> oder https-URL") },
      annotations: { readOnlyHint: true },
    },
    async ({ media }) => {
      try {
        return json(await inspectMedia(media));
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  );

  server.registerTool(
    "prepare_video",
    {
      title: "Video aufbereiten",
      description:
        "Wandelt ein Video plattformgerecht um (ffmpeg): Format 9:16/1:1/4:5/16:9, zuschneiden oder mit unscharfem Hintergrund einpassen, kürzen, " +
        "Lautstärke normalisieren, Untertitel (SRT) einbrennen. Ergebnis: H.264/AAC-MP4 im MEDIA_DIR (media://…).",
      inputSchema: {
        media: z.string().describe("Quelle: media://<datei> oder https-URL"),
        format: z.enum(["9:16", "1:1", "4:5", "16:9", "original"]).optional().describe("Standard 9:16"),
        fit: z.enum(["crop", "blur", "pad"]).optional().describe("crop = zuschneiden, blur = unscharfer Hintergrund (Standard), pad = schwarze Balken"),
        start_s: z.number().min(0).optional().describe("Startzeit in Sekunden"),
        max_duration_s: z.number().positive().optional().describe("Maximale Länge in Sekunden (z.B. 60 für Stories, 90 für Facebook-Reels)"),
        subtitles: z.string().optional().describe("media://<datei>.srt zum Einbrennen"),
        normalize_audio: z.boolean().optional().describe("Lautheit auf Social-Media-Niveau (-14 LUFS) bringen"),
        mute: z.boolean().optional().describe("Ton entfernen"),
        output_name: z.string().optional().describe("Dateiname des Ergebnisses (.mp4)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (a) => {
      try {
        return json(
          await prepareVideo({
            media: a.media,
            format: a.format ?? "9:16",
            fit: a.fit ?? "blur",
            startS: a.start_s,
            maxDurationS: a.max_duration_s,
            subtitles: a.subtitles,
            normalizeAudio: a.normalize_audio,
            mute: a.mute,
            outputName: a.output_name,
          }),
        );
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  );

  server.registerTool(
    "generate_subtitles",
    {
      title: "Untertitel erzeugen",
      description:
        "Transkribiert die Tonspur eines Videos zu einer SRT-Untertiteldatei (OpenAI-kompatible API, z.B. Whisper). " +
        "Das SRT wird zurückgegeben, damit Claude es korrigieren kann (write_subtitles), und lässt sich mit prepare_video einbrennen.",
      inputSchema: {
        media: z.string(),
        language: z.string().optional().describe("ISO-Sprachcode, z.B. de, en"),
        prompt: z.string().optional().describe("Hinweise zur Schreibweise (Namen, Fachbegriffe)"),
        output_name: z.string().optional().describe("Dateiname (.srt)"),
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    async (a) => {
      try {
        return json(await generateSubtitles({ media: a.media, language: a.language, prompt: a.prompt, outputName: a.output_name }));
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  );

  server.registerTool(
    "write_subtitles",
    {
      title: "Untertitel speichern",
      description: "Speichert (korrigierten) SRT-Text als Datei im MEDIA_DIR, z.B. nach Rechtschreibkorrektur oder Übersetzung.",
      inputSchema: {
        name: z.string().describe("Dateiname, z.B. clip.srt"),
        srt: z.string().describe("Vollständiger SRT-Inhalt"),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ name, srt }) => {
      try {
        return json(writeSubtitles(name, srt));
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  );

  // ── AI video generation (only when the operator set their own API key) ──
  if (config.videogen.geminiApiKey) {
  server.registerTool(
    "generate_video",
    {
      title: "KI-Video erzeugen",
      description:
        "Erzeugt ein kurzes KI-Video (ca. 3–10 s, Standard 9:16) aus einer Textbeschreibung, optional mit Startbild. " +
        "Läuft im Hintergrund (meist 1–5 Minuten): gibt eine Job-ID zurück, Status mit video_job_status abfragen. " +
        "Das fertige Video liegt als media://… bereit und kann geprüft, aufbereitet, gepostet oder geplant werden. " +
        "Kostenpflichtig über den eigenen API-Key (ca. 0.07 USD pro Sekunde in 720p) – vor dem Start kurz bestätigen lassen. Ergebnis als KI-generiert kennzeichnen (ai_generated).",
      inputSchema: {
        prompt: z.string().min(5).max(4000).describe("Ausführliche Beschreibung: Motiv, Handlung, Kamera, Licht, Stil, Ton/Musik"),
        aspect_ratio: z.enum(["9:16", "16:9"]).optional().describe("Standard 9:16 (Reels/Shorts/TikTok)"),
        resolution: z.enum(["720p", "1080p"]).optional().describe("Standard 720p"),
        start_image: z.string().optional().describe("Optionales Startbild: media://… oder https-URL"),
        output_name: z.string().optional().describe("Dateiname (.mp4)"),
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    async (a) => {
      try {
        const job = startVideoJob({
          prompt: a.prompt,
          aspectRatio: a.aspect_ratio,
          resolution: a.resolution,
          startImage: a.start_image,
          outputName: a.output_name,
        });
        return json({ job_id: job.id, status: job.status, will_be_saved_as: `media://${job.outputName}`, next: "In ca. 1–2 Minuten video_job_status aufrufen." });
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  );

  }


  // ── Faceless videos (only with the operator's own TTS key) ───────────────
  if (config.faceless.ttsApiKey) {
    server.registerTool(
      "create_faceless_video",
      {
        title: "Faceless-Video erstellen",
        description:
          "Erstellt ein komplettes Kurzvideo (9:16) ohne Gesicht: Claude schreibt das Skript als Szenen, eine KI-Stimme spricht es, " +
          "pro Szene kommt ein passendes Stockvideo (Pexels), ein eigenes Medium oder ein KI-Clip, dazu eingebrannte Untertitel und optional Musik. " +
          "Läuft im Hintergrund – Status mit video_job_status. Tipp: 4–8 Szenen à 1–2 Sätze ergeben 20–60 s. " +
          "Pexels-Urheber (credits im Ergebnis) möglichst in der Caption nennen; KI-Stimme als KI kennzeichnen (ai_generated). " +
          "Kosten nur über die eigenen Keys: Stimme ca. 1–2 Rappen pro Video, ai:-Szenen ca. 0.07 USD/s.",
        inputSchema: {
          scenes: z
            .array(
              z.object({
                text: z.string().min(1).max(600).describe("Gesprochener Text dieser Szene"),
                visual: z
                  .string()
                  .optional()
                  .describe("Bild/Clip: englische Pexels-Suchbegriffe (z.B. 'city night drone'), 'media://datei' oder 'ai: <Prompt>' für einen KI-Clip. Standard: Suchbegriffe aus dem Text"),
              }),
            )
            .min(1)
            .max(20),
          voice: z.string().optional().describe(`Stimme (Standard ${config.faceless.voice}; z.B. marin, cedar, nova, onyx, coral, sage)`),
          voice_instructions: z.string().optional().describe("Sprechstil, z.B. 'energisch, freundlich, Hochdeutsch, eher schnell'"),
          music: z.string().optional().describe("Hintergrundmusik: media://musik.mp3 (eigene, lizenzfreie Datei)"),
          music_volume: z.number().min(0).max(1).optional().describe("Musiklautstärke 0–1 (Standard 0.12)"),
          captions: z.boolean().optional().describe("Untertitel einbrennen (Standard true)"),
          output_name: z.string().optional().describe("Dateiname (.mp4)"),
        },
        annotations: { readOnlyHint: false, openWorldHint: true },
      },
      async (a) => {
        try {
          const job = startFacelessJob({
            scenes: a.scenes,
            voice: a.voice,
            voiceInstructions: a.voice_instructions,
            music: a.music,
            musicVolume: a.music_volume,
            captions: a.captions,
            outputName: a.output_name,
          });
          return json({ job_id: job.id, status: job.status, will_be_saved_as: `media://${job.outputName}`, next: "In ca. 1 Minute video_job_status aufrufen." });
        } catch (e) {
          return fail((e as Error).message);
        }
      },
    );
  }

  if (config.faceless.ttsApiKey || config.videogen.geminiApiKey) {
  server.registerTool(
    "video_job_status",
    {
      title: "Status KI-Video",
      description: "Zeigt den Status einer KI-Videoerzeugung (oder die letzten Jobs, wenn keine ID angegeben ist).",
      inputSchema: { job_id: z.string().optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ job_id }) => {
      const r = getVideoJob(job_id);
      if (!r) return fail(`Job ${job_id} nicht gefunden`);
      return json(r);
    },
  );
  }

}
