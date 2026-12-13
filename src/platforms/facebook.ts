import fs from "node:fs";
import { config, facebookConfigured } from "../config.js";
import { resolveMedia } from "../media.js";
import type { PostContent, PublishResult } from "../types.js";
import { graph, sleep } from "./graph.js";

/**
 * Facebook Page publishing (Reels, Stories, Photos) via the Graph API.
 * Reels:   https://developers.facebook.com/docs/video-api/guides/reels-publishing
 * Stories: https://developers.facebook.com/docs/page-stories-api
 */

const HOST = "graph.facebook.com";

function creds() {
  if (!facebookConfigured()) {
    throw new Error("Facebook ist nicht konfiguriert (FACEBOOK_PAGE_ID / FACEBOOK_PAGE_ACCESS_TOKEN fehlen).");
  }
  return { pageId: config.facebook.pageId!, token: config.facebook.pageAccessToken! };
}

/** Upload a video to rupload.facebook.com, either from a public URL or a local file. */
async function ruploadVideo(uploadUrl: string, media: ReturnType<typeof resolveMedia>, token: string) {
  const headers: Record<string, string> = { Authorization: `OAuth ${token}` };
  let body: BodyInit | undefined;
  if (media.localPath) {
    const size = fs.statSync(media.localPath).size;
    headers.offset = "0";
    headers.file_size = String(size);
    body = fs.readFileSync(media.localPath);
  } else {
    headers.file_url = media.url!;
  }
  const res = await fetch(uploadUrl, { method: "POST", headers, body });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || json.success !== true) {
    throw new Error(`Facebook-Video-Upload fehlgeschlagen (${res.status}): ${JSON.stringify(json)}`);
  }
}

async function waitForVideoUpload(videoId: string, token: string, timeoutMs = 10 * 60_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const s = await graph<any>(HOST, "GET", videoId, { fields: "status" }, token);
    const upload = s.status?.uploading_phase?.status;
    const processing = s.status?.processing_phase?.status;
    if (s.status?.video_status === "error" || upload === "error" || processing === "error") {
      throw new Error(`Facebook-Video ${videoId} fehlerhaft: ${JSON.stringify(s.status)}`);
    }
    if (upload === "complete") return;
    await sleep(5_000);
  }
  throw new Error(`Facebook-Video ${videoId}: Upload nicht rechtzeitig abgeschlossen`);
}

async function publishReel(content: PostContent): Promise<PublishResult> {
  const { pageId, token } = creds();
  const media = resolveMedia(content.mediaUrl, content.mediaType);
  if (media.kind !== "video") throw new Error("Facebook-Reels benötigen ein Video");

  const start = await graph<{ video_id: string; upload_url: string }>(
    HOST, "POST", `${pageId}/video_reels`, { upload_phase: "start" }, token,
  );
  await ruploadVideo(start.upload_url, media, token);
  await waitForVideoUpload(start.video_id, token);
  await graph(HOST, "POST", `${pageId}/video_reels`, {
    video_id: start.video_id,
    upload_phase: "finish",
    video_state: "PUBLISHED",
    description: content.caption,
    title: content.title,
    is_ai_generated: content.aiGenerated ? true : undefined,
  }, token);
  return { id: start.video_id, url: `https://www.facebook.com/reel/${start.video_id}` };
}

async function publishStory(content: PostContent): Promise<PublishResult> {
  const { pageId, token } = creds();
  const media = resolveMedia(content.mediaUrl, content.mediaType);

  if (media.kind === "video") {
    const start = await graph<{ video_id: string; upload_url: string }>(
      HOST, "POST", `${pageId}/video_stories`, { upload_phase: "start" }, token,
    );
    await ruploadVideo(start.upload_url, media, token);
    await waitForVideoUpload(start.video_id, token);
    const done = await graph<{ post_id?: string }>(HOST, "POST", `${pageId}/video_stories`, {
      video_id: start.video_id,
      upload_phase: "finish",
      is_ai_generated: content.aiGenerated ? true : undefined,
    }, token);
    return { id: done.post_id ?? start.video_id };
  }

  if (!media.url) throw new Error("Facebook-Foto-Stories benötigen eine öffentliche Bild-URL (PUBLIC_BASE_URL setzen)");
  const photo = await graph<{ id: string }>(HOST, "POST", `${pageId}/photos`, { url: media.url, published: false }, token);
  const done = await graph<{ post_id?: string }>(HOST, "POST", `${pageId}/photo_stories`, { photo_id: photo.id }, token);
  return { id: done.post_id ?? photo.id };
}

async function publishPhoto(content: PostContent): Promise<PublishResult> {
  const { pageId, token } = creds();
  const media = resolveMedia(content.mediaUrl, content.mediaType);
  if (media.kind !== "image") throw new Error("facebook_photo benötigt ein Bild");
  if (!media.url) throw new Error("Facebook-Fotos benötigen eine öffentliche Bild-URL (PUBLIC_BASE_URL setzen)");
  const res = await graph<{ id: string; post_id?: string }>(HOST, "POST", `${pageId}/photos`, {
    url: media.url,
    caption: content.caption,
    published: true,
  }, token);
  return { id: res.post_id ?? res.id, url: `https://www.facebook.com/${res.post_id ?? res.id}` };
}

export async function publishFacebook(kind: "reel" | "story" | "photo", content: PostContent): Promise<PublishResult> {
  if (kind === "reel") return publishReel(content);
  if (kind === "story") return publishStory(content);
  return publishPhoto(content);
}

export async function facebookStatus(): Promise<Record<string, unknown>> {
  const { pageId, token } = creds();
  return graph(HOST, "GET", pageId, { fields: "name,username,link,followers_count" }, token);
}
