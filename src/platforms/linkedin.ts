import fs from "node:fs";
import { config, linkedinAppConfigured } from "../config.js";
import { materialize, resolveMedia } from "../media.js";
import { getToken, saveToken } from "../tokens.js";
import type { PostContent, PublishResult } from "../types.js";
import { sleep } from "./graph.js";

/**
 * LinkedIn Posts API + Videos/Images API (versioned REST API).
 * Docs: https://learn.microsoft.com/linkedin/marketing/community-management/shares/posts-api
 * Personal profile: product "Share on LinkedIn" (scope w_member_social).
 * Company page: "Community Management API" (scope w_organization_social) – needs approval.
 */

export const LINKEDIN_SCOPES = ["openid", "profile", "w_member_social"];
const REST = "https://api.linkedin.com/rest";

export async function linkedinExchangeCode(code: string, redirectUri: string) {
  const res = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: config.linkedin.clientId!,
      client_secret: config.linkedin.clientSecret!,
    }),
  });
  const json: any = await res.json();
  if (!res.ok) throw new Error(`LinkedIn-Token-Austausch fehlgeschlagen: ${json.error} ${json.error_description ?? ""}`);
  const me = await fetch("https://api.linkedin.com/v2/userinfo", { headers: { Authorization: `Bearer ${json.access_token}` } });
  const meJson: any = await me.json().catch(() => ({}));
  saveToken("linkedin", {
    accessToken: json.access_token,
    expiresAt: Date.now() + json.expires_in * 1000,
    refreshToken: json.refresh_token,
    subject: meJson.sub ? `urn:li:person:${meJson.sub}` : undefined,
    scope: json.scope,
  });
  return { name: meJson.name, expiresInDays: Math.round(json.expires_in / 86400) };
}

function creds() {
  if (!linkedinAppConfigured()) throw new Error("LinkedIn ist nicht konfiguriert (LINKEDIN_CLIENT_ID / _SECRET fehlen).");
  const stored = getToken("linkedin");
  const token = stored?.accessToken ?? config.linkedin.accessToken;
  if (!token) throw new Error("LinkedIn ist noch nicht verbunden. Öffne PUBLIC_BASE_URL/oauth/linkedin/start?key=<MCP_AUTH_TOKEN> im Browser.");
  if (stored?.expiresAt && stored.expiresAt < Date.now()) {
    throw new Error("LinkedIn-Token ist abgelaufen (gilt 60 Tage). Bitte /oauth/linkedin/start erneut öffnen.");
  }
  const author = config.linkedin.authorUrn ?? stored?.subject;
  if (!author) throw new Error("LINKEDIN_AUTHOR_URN fehlt (z.B. urn:li:person:xxxx oder urn:li:organization:123).");
  return { token, author };
}

function headers(token: string, extra: Record<string, string> = {}) {
  return {
    Authorization: `Bearer ${token}`,
    "LinkedIn-Version": config.linkedin.apiVersion,
    "X-Restli-Protocol-Version": "2.0.0",
    ...extra,
  };
}

async function rest<T = any>(token: string, method: string, path: string, body?: unknown): Promise<{ json: T; res: Response }> {
  const res = await fetch(`${REST}${path}`, {
    method,
    headers: headers(token, body ? { "Content-Type": "application/json" } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(`LinkedIn ${method} ${path} fehlgeschlagen (${res.status}): ${json.message ?? text}`);
  return { json, res };
}

/** Escape reserved characters of LinkedIn's "little text format", keeping #hashtags. */
export function escapeLinkedIn(text: string): string {
  return text.replace(/[\\|{}@\[\]()<>*_~]/g, (c) => `\\${c}`).replace(/#(?![\p{L}\p{N}_])/gu, "\\#");
}

async function uploadVideo(token: string, author: string, file: string, size: number): Promise<string> {
  const { json: init } = await rest<any>(token, "POST", "/videos?action=initializeUpload", {
    initializeUploadRequest: { owner: author, fileSizeBytes: size, uploadCaptions: false, uploadThumbnail: false },
  });
  const { video, uploadInstructions, uploadToken } = init.value;
  const fd = fs.openSync(file, "r");
  const etags: string[] = [];
  try {
    for (const ins of uploadInstructions as { uploadUrl: string; firstByte: number; lastByte: number }[]) {
      const buf = Buffer.alloc(ins.lastByte - ins.firstByte + 1);
      fs.readSync(fd, buf, 0, buf.length, ins.firstByte);
      const res = await fetch(ins.uploadUrl, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: buf });
      if (!res.ok) throw new Error(`LinkedIn-Video-Upload fehlgeschlagen (${res.status})`);
      etags.push(res.headers.get("etag") ?? "");
    }
  } finally {
    fs.closeSync(fd);
  }
  await rest(token, "POST", "/videos?action=finalizeUpload", {
    finalizeUploadRequest: { video, uploadToken: uploadToken ?? "", uploadedPartIds: etags },
  });
  const started = Date.now();
  while (Date.now() - started < 10 * 60_000) {
    const { json } = await rest<any>(token, "GET", `/videos/${encodeURIComponent(video)}`);
    if (json.status === "AVAILABLE") return video;
    if (json.status === "PROCESSING_FAILED") throw new Error(`LinkedIn-Video-Verarbeitung fehlgeschlagen: ${json.processingFailureReason ?? ""}`);
    await sleep(5_000);
  }
  throw new Error("LinkedIn-Video wurde nicht rechtzeitig verarbeitet");
}

async function uploadImage(token: string, author: string, file: string): Promise<string> {
  const { json: init } = await rest<any>(token, "POST", "/images?action=initializeUpload", {
    initializeUploadRequest: { owner: author },
  });
  const res = await fetch(init.value.uploadUrl, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
    body: fs.readFileSync(file),
  });
  if (!res.ok) throw new Error(`LinkedIn-Bild-Upload fehlgeschlagen (${res.status})`);
  return init.value.image;
}

export async function publishLinkedIn(kind: "video" | "image", content: PostContent): Promise<PublishResult> {
  const { token, author } = creds();
  const media = resolveMedia(content.mediaUrl, content.mediaType);
  if (media.kind !== kind) throw new Error(`linkedin_${kind} benötigt ein ${kind === "video" ? "Video" : "Bild"}`);
  const local = await materialize(media);
  try {
    const mediaUrn = kind === "video" ? await uploadVideo(token, author, local.file, local.size) : await uploadImage(token, author, local.file);
    const { res } = await rest(token, "POST", "/posts", {
      author,
      commentary: escapeLinkedIn(content.caption ?? ""),
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      content: { media: { id: mediaUrn, ...(content.title ? { title: content.title } : {}) } },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    });
    const postId = res.headers.get("x-restli-id") ?? undefined;
    return { id: postId, url: postId ? `https://www.linkedin.com/feed/update/${postId}/` : undefined };
  } finally {
    local.cleanup();
  }
}

export async function linkedinStatus(): Promise<Record<string, unknown>> {
  const { author } = creds();
  const stored = getToken("linkedin");
  return {
    author,
    token_expires: stored?.expiresAt ? new Date(stored.expiresAt).toISOString() : "unbekannt (manuell gesetzt)",
  };
}
