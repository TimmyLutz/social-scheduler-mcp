import { config, instagramConfigured } from "../config.js";
import { requirePublicUrl, resolveMedia } from "../media.js";
import type { PostContent, PublishResult } from "../types.js";
import { graph, sleep } from "./graph.js";

/**
 * Instagram Content Publishing API (Business/Creator accounts).
 * Flow: create media container -> wait until status_code=FINISHED -> media_publish.
 * Docs: https://developers.facebook.com/docs/instagram-platform/content-publishing/
 */

function creds() {
  if (!instagramConfigured()) {
    throw new Error("Instagram ist nicht konfiguriert (INSTAGRAM_USER_ID / INSTAGRAM_ACCESS_TOKEN fehlen).");
  }
  return {
    host: config.instagram.graphHost,
    igId: config.instagram.userId!,
    token: config.instagram.accessToken!,
  };
}

async function waitForContainer(containerId: string, timeoutMs = 10 * 60_000): Promise<void> {
  const { host, token } = creds();
  const started = Date.now();
  let delay = 5_000;
  while (Date.now() - started < timeoutMs) {
    const s = await graph<{ status_code?: string; status?: string }>(
      host,
      "GET",
      containerId,
      { fields: "status_code,status" },
      token,
    );
    switch (s.status_code) {
      case "FINISHED":
      case "PUBLISHED":
        return;
      case "ERROR":
      case "EXPIRED":
        throw new Error(`Instagram-Container ${containerId}: ${s.status_code} ${s.status ?? ""}`.trim());
    }
    await sleep(delay);
    delay = Math.min(delay * 1.5, 30_000);
  }
  throw new Error(`Instagram-Container ${containerId} wurde nicht rechtzeitig fertig verarbeitet`);
}

export async function publishInstagram(
  kind: "reel" | "story" | "image",
  content: PostContent,
): Promise<PublishResult> {
  const { host, igId, token } = creds();
  const media = resolveMedia(content.mediaUrl, content.mediaType);
  const url = requirePublicUrl(media, "Instagram");

  const params: Record<string, string | boolean | undefined> = {};
  if (kind === "reel") {
    if (media.kind !== "video") throw new Error("Instagram-Reels benötigen ein Video");
    params.media_type = "REELS";
    params.video_url = url;
    params.caption = content.caption;
    params.share_to_feed = content.shareToFeed ?? true;
    params.cover_url = content.coverUrl;
  } else if (kind === "story") {
    params.media_type = "STORIES";
    if (media.kind === "video") params.video_url = url;
    else params.image_url = url;
    // Stories don't support captions via the API.
  } else {
    if (media.kind !== "image") throw new Error("instagram_image benötigt ein Bild (JPEG empfohlen)");
    params.image_url = url;
    params.caption = content.caption;
  }

  const container = await graph<{ id: string }>(host, "POST", `${igId}/media`, params, token);
  await waitForContainer(container.id);
  const published = await graph<{ id: string }>(host, "POST", `${igId}/media_publish`, { creation_id: container.id }, token);

  let permalink: string | undefined;
  try {
    const info = await graph<{ permalink?: string }>(host, "GET", published.id, { fields: "permalink" }, token);
    permalink = info.permalink;
  } catch {
    /* permalink is optional (not always available for stories) */
  }
  return { id: published.id, url: permalink };
}

export async function instagramStatus(): Promise<Record<string, unknown>> {
  const { host, igId, token } = creds();
  const account = await graph(host, "GET", igId, { fields: "username,name,followers_count,media_count" }, token);
  let limit: unknown;
  try {
    limit = await graph(host, "GET", `${igId}/content_publishing_limit`, { fields: "config,quota_usage" }, token);
  } catch (e) {
    limit = `nicht abrufbar: ${(e as Error).message}`;
  }
  return { account, publishing_limit: limit };
}
