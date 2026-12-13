import fs from "node:fs";
import { Readable } from "node:stream";
import { config, youtubeConfigured } from "../config.js";
import { materialize, resolveMedia } from "../media.js";
import type { PostContent, PublishResult } from "../types.js";

/**
 * YouTube Data API v3 – resumable upload (videos.insert).
 * Shorts are regular uploads of vertical videos up to 3 minutes; YouTube
 * classifies them automatically. "#Shorts" in title/description helps.
 * Docs: https://developers.google.com/youtube/v3/docs/videos/insert
 */

let cachedToken: { token: string; expiresAt: number } | undefined;

export async function youtubeAccessToken(): Promise<string> {
  if (!youtubeConfigured()) {
    throw new Error("YouTube ist nicht konfiguriert (YOUTUBE_CLIENT_ID / _SECRET / _REFRESH_TOKEN fehlen).");
  }
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.token;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.youtube.clientId!,
      client_secret: config.youtube.clientSecret!,
      refresh_token: config.youtube.refreshToken!,
      grant_type: "refresh_token",
    }),
  });
  const json: any = await res.json();
  if (!res.ok) throw new Error(`YouTube-Token-Refresh fehlgeschlagen: ${json.error} ${json.error_description ?? ""}`);
  cachedToken = { token: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
  return cachedToken.token;
}

export interface YouTubeOptions {
  /** Upload now as private and let YouTube publish at this time (native scheduling). */
  publishAt?: Date;
}

export async function publishYouTube(
  kind: "short" | "video",
  content: PostContent,
  opts: YouTubeOptions = {},
): Promise<PublishResult> {
  const token = await youtubeAccessToken();
  const media = resolveMedia(content.mediaUrl, content.mediaType);
  if (media.kind !== "video") throw new Error("YouTube benötigt ein Video");

  const caption = content.caption ?? "";
  let title = (content.title ?? caption.split("\n")[0] ?? "").trim() || media.filename;
  let description = caption;
  if (kind === "short" && !/#shorts/i.test(`${title} ${description}`)) {
    description = description ? `${description}\n\n#Shorts` : "#Shorts";
  }
  title = title.slice(0, 100); // YouTube title limit

  const status: Record<string, unknown> = {
    privacyStatus: opts.publishAt ? "private" : content.youtubePrivacy ?? "public",
    selfDeclaredMadeForKids: content.madeForKids ?? false,
  };
  if (opts.publishAt) status.publishAt = opts.publishAt.toISOString();
  if (content.aiGenerated) status.containsSyntheticMedia = true;

  const metadata = {
    snippet: { title, description, tags: content.tags, categoryId: "22" },
    status,
  };

  const local = await materialize(media);
  try {
    const init = await fetch(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": "video/*",
          "X-Upload-Content-Length": String(local.size),
        },
        body: JSON.stringify(metadata),
      },
    );
    if (!init.ok) throw new Error(`YouTube-Upload-Init fehlgeschlagen (${init.status}): ${await init.text()}`);
    const uploadUrl = init.headers.get("location");
    if (!uploadUrl) throw new Error("YouTube lieferte keine Upload-URL");

    const put = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "video/*", "Content-Length": String(local.size) },
      body: Readable.toWeb(fs.createReadStream(local.file)) as unknown as BodyInit,
      // Required by Node's fetch for streaming request bodies.
      duplex: "half",
    } as RequestInit);
    const json: any = await put.json().catch(() => ({}));
    if (!put.ok) throw new Error(`YouTube-Upload fehlgeschlagen (${put.status}): ${JSON.stringify(json)}`);
    const url = kind === "short" ? `https://youtube.com/shorts/${json.id}` : `https://youtu.be/${json.id}`;
    return {
      id: json.id,
      url,
      info: opts.publishAt ? `Privat hochgeladen, YouTube veröffentlicht am ${opts.publishAt.toISOString()}` : undefined,
    };
  } finally {
    local.cleanup();
  }
}

export async function youtubeStatus(): Promise<Record<string, unknown>> {
  const token = await youtubeAccessToken();
  const res = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json: any = await res.json();
  if (!res.ok) throw new Error(`YouTube-Kanalabfrage fehlgeschlagen: ${JSON.stringify(json.error ?? json)}`);
  const ch = json.items?.[0];
  return ch
    ? { channel: ch.snippet?.title, id: ch.id, subscribers: ch.statistics?.subscriberCount, videos: ch.statistics?.videoCount }
    : { channel: "kein Kanal gefunden" };
}
