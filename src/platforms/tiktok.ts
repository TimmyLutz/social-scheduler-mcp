import fs from "node:fs";
import { config, tiktokAppConfigured } from "../config.js";
import { materialize, resolveMedia } from "../media.js";
import { getToken, saveToken } from "../tokens.js";
import type { PostContent, PublishResult } from "../types.js";
import { sleep } from "./graph.js";

/**
 * TikTok Content Posting API (Direct Post).
 * Docs: https://developers.tiktok.com/doc/content-posting-api-reference-direct-post
 * NOTE: Unaudited apps can only post with privacy SELF_ONLY (private).
 */

const API = "https://open.tiktokapis.com";
export const TIKTOK_SCOPES = ["user.info.basic", "video.publish", "video.list"];

export async function tiktokTokenRequest(params: Record<string, string>) {
  const res = await fetch(`${API}/v2/oauth/token/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" },
    body: new URLSearchParams({
      client_key: config.tiktok.clientKey!,
      client_secret: config.tiktok.clientSecret!,
      ...params,
    }),
  });
  const json: any = await res.json();
  if (!res.ok || json.error) {
    throw new Error(`TikTok-Token-Anfrage fehlgeschlagen: ${json.error ?? res.status} ${json.error_description ?? ""}`);
  }
  saveToken("tiktok", {
    accessToken: json.access_token,
    expiresAt: Date.now() + json.expires_in * 1000,
    refreshToken: json.refresh_token,
    refreshExpiresAt: json.refresh_expires_in ? Date.now() + json.refresh_expires_in * 1000 : undefined,
    subject: json.open_id,
    scope: json.scope,
  });
  return json;
}

async function accessToken(): Promise<string> {
  if (!tiktokAppConfigured()) throw new Error("TikTok ist nicht konfiguriert (TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET fehlen).");
  const t = getToken("tiktok");
  if (t && t.expiresAt && t.expiresAt > Date.now() + 60_000) return t.accessToken;
  const refresh = t?.refreshToken ?? config.tiktok.refreshToken;
  if (!refresh) {
    throw new Error("TikTok ist noch nicht verbunden. Öffne PUBLIC_BASE_URL/oauth/tiktok/start?key=<MCP_AUTH_TOKEN> im Browser.");
  }
  const json = await tiktokTokenRequest({ grant_type: "refresh_token", refresh_token: refresh });
  return json.access_token;
}

async function api<T = any>(path: string, body: unknown, query = ""): Promise<T> {
  const token = await accessToken();
  const res = await fetch(`${API}${path}${query}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify(body ?? {}),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || (json.error && json.error.code !== "ok")) {
    throw new Error(`TikTok ${path} fehlgeschlagen (${res.status}): ${json.error?.code ?? ""} ${json.error?.message ?? ""}`.trim());
  }
  return json.data as T;
}

export async function tiktokCreatorInfo() {
  return api<{
    creator_username: string;
    creator_nickname?: string;
    privacy_level_options: string[];
    comment_disabled: boolean;
    duet_disabled: boolean;
    stitch_disabled: boolean;
    max_video_post_duration_sec: number;
  }>("/v2/post/publish/creator_info/query/", {});
}

export async function publishTikTok(content: PostContent): Promise<PublishResult> {
  const media = resolveMedia(content.mediaUrl, content.mediaType);
  if (media.kind !== "video") throw new Error("TikTok benötigt ein Video");

  const creator = await tiktokCreatorInfo();
  const privacy = content.tiktokPrivacy ?? config.tiktok.defaultPrivacy;
  if (!creator.privacy_level_options.includes(privacy)) {
    throw new Error(`TikTok-Privatsphäre ${privacy} nicht erlaubt. Möglich: ${creator.privacy_level_options.join(", ")}`);
  }

  const local = await materialize(media);
  try {
    const size = local.size;
    // Files up to 64 MB go in one chunk; bigger files in 10 MB chunks (last chunk takes the remainder).
    const chunkSize = size <= 64 * 1024 * 1024 ? size : 10 * 1024 * 1024;
    const totalChunks = Math.max(1, Math.floor(size / chunkSize));

    const init = await api<{ publish_id: string; upload_url: string }>("/v2/post/publish/video/init/", {
      post_info: {
        title: content.caption ?? "",
        privacy_level: privacy,
        disable_comment: content.disableComments ?? creator.comment_disabled,
        disable_duet: creator.duet_disabled,
        disable_stitch: creator.stitch_disabled,
        is_aigc: content.aiGenerated ?? false,
        brand_content_toggle: false,
        brand_organic_toggle: false,
      },
      source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: chunkSize, total_chunk_count: totalChunks },
    });

    const fd = fs.openSync(local.file, "r");
    try {
      for (let i = 0; i < totalChunks; i++) {
        const start = i * chunkSize;
        const end = i === totalChunks - 1 ? size - 1 : start + chunkSize - 1;
        const buf = Buffer.alloc(end - start + 1);
        fs.readSync(fd, buf, 0, buf.length, start);
        const res = await fetch(init.upload_url, {
          method: "PUT",
          headers: {
            "Content-Type": "video/mp4",
            "Content-Length": String(buf.length),
            "Content-Range": `bytes ${start}-${end}/${size}`,
          },
          body: buf,
        });
        if (!res.ok) throw new Error(`TikTok-Upload Teil ${i + 1}/${totalChunks} fehlgeschlagen (${res.status}): ${await res.text()}`);
      }
    } finally {
      fs.closeSync(fd);
    }

    // Poll publish status
    const started = Date.now();
    while (Date.now() - started < 10 * 60_000) {
      await sleep(5_000);
      const st = await api<{ status: string; fail_reason?: string; publicaly_available_post_id?: (string | number)[] }>(
        "/v2/post/publish/status/fetch/",
        { publish_id: init.publish_id },
      );
      if (st.status === "PUBLISH_COMPLETE") {
        const postId = st.publicaly_available_post_id?.[0];
        return {
          id: postId ? String(postId) : init.publish_id,
          url: postId ? `https://www.tiktok.com/@${creator.creator_username}/video/${postId}` : undefined,
          info: privacy === "SELF_ONLY" ? "Als privat (SELF_ONLY) veröffentlicht" : undefined,
        };
      }
      if (st.status === "FAILED") throw new Error(`TikTok-Veröffentlichung fehlgeschlagen: ${st.fail_reason ?? "unbekannt"}`);
    }
    return { id: init.publish_id, info: "Upload abgeschlossen, TikTok verarbeitet noch" };
  } finally {
    local.cleanup();
  }
}

export async function tiktokVideos(limit = 20) {
  const fields = "id,title,video_description,create_time,share_url,view_count,like_count,comment_count,share_count,duration";
  const data = await api<{ videos: any[] }>("/v2/video/list/", { max_count: Math.min(limit, 20) }, `?fields=${fields}`);
  return data.videos ?? [];
}

export async function tiktokStatus(): Promise<Record<string, unknown>> {
  const c = await tiktokCreatorInfo();
  return {
    username: c.creator_username,
    privacy_options: c.privacy_level_options,
    max_video_seconds: c.max_video_post_duration_sec,
    default_privacy: config.tiktok.defaultPrivacy,
  };
}
