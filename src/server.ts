import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { config, facebookConfigured, instagramConfigured, youtubeConfigured } from "./config.js";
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
  ai_generated: z.boolean().optional().describe("Inhalt als KI-generiert kennzeichnen (Facebook/YouTube)"),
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
    { name: "social-scheduler-mcp", version: "0.1.0" },
    {
      instructions:
        "Veröffentlicht und plant Instagram-Reels/-Stories, Facebook-Reels/-Stories und YouTube-Shorts. " +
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

  return server;
}
