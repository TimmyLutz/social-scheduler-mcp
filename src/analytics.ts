import { config, facebookConfigured, instagramConfigured, tiktokAppConfigured, youtubeConfigured } from "./config.js";
import { graph } from "./platforms/graph.js";
import { tiktokVideos } from "./platforms/tiktok.js";
import { youtubeAccessToken } from "./platforms/youtube.js";

/**
 * Statistics for Instagram, Facebook, YouTube and TikTok, normalised to a
 * common "post" shape so Claude can compare platforms and find good times.
 */

export interface PostStats {
  platform: "instagram" | "facebook" | "youtube" | "tiktok";
  id: string;
  type?: string;
  published_at: string;
  caption?: string;
  url?: string;
  views?: number;
  reach?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  /** likes + comments + shares + saves */
  interactions: number;
  extra?: Record<string, unknown>;
}

const num = (v: unknown) => (typeof v === "number" ? v : v == null ? undefined : Number(v));
const sum = (...v: (number | undefined)[]) => v.reduce<number>((a, b) => a + (b ?? 0), 0);

// ── Instagram ────────────────────────────────────────────────────────────

const IG_METRICS: Record<string, string> = {
  REELS: "views,reach,likes,comments,shares,saved,total_interactions,ig_reels_avg_watch_time",
  FEED: "views,reach,likes,comments,shares,saved,total_interactions",
  STORY: "views,reach,replies,shares,total_interactions",
};

async function igInsights(mediaId: string, productType: string): Promise<Record<string, number>> {
  const { graphHost: host, accessToken: token } = config.instagram;
  try {
    const r = await graph<{ data: { name: string; values?: { value: number }[]; total_value?: { value: number } }[] }>(
      host, "GET", `${mediaId}/insights`, { metric: IG_METRICS[productType] ?? IG_METRICS.FEED }, token!,
    );
    return Object.fromEntries(r.data.map((m) => [m.name, m.values?.[0]?.value ?? m.total_value?.value ?? 0]));
  } catch {
    return {};
  }
}

export async function instagramPosts(limit: number, withInsights = true): Promise<PostStats[]> {
  const { graphHost: host, accessToken: token, userId } = config.instagram;
  const r = await graph<{ data: any[] }>(host, "GET", `${userId}/media`, {
    fields: "id,caption,media_type,media_product_type,timestamp,permalink,like_count,comments_count",
    limit,
  }, token!);
  return Promise.all(
    r.data.map(async (m) => {
      const ins = withInsights ? await igInsights(m.id, m.media_product_type) : {};
      const likes = ins.likes ?? num(m.like_count);
      const comments = ins.comments ?? num(m.comments_count);
      return {
        platform: "instagram" as const,
        id: m.id,
        type: m.media_product_type,
        published_at: m.timestamp,
        caption: m.caption?.slice(0, 120),
        url: m.permalink,
        views: ins.views,
        reach: ins.reach,
        likes,
        comments,
        shares: ins.shares,
        saves: ins.saved,
        interactions: ins.total_interactions ?? sum(likes, comments, ins.shares, ins.saved),
        extra: ins.ig_reels_avg_watch_time ? { avg_watch_time_ms: ins.ig_reels_avg_watch_time } : undefined,
      };
    }),
  );
}

async function instagramAccount(days: number) {
  const { graphHost: host, accessToken: token, userId } = config.instagram;
  const account = await graph<any>(host, "GET", userId!, { fields: "username,followers_count,follows_count,media_count" }, token!);
  const until = Math.floor(Date.now() / 1000);
  const since = until - Math.min(days, 30) * 86400;
  const metrics: Record<string, unknown> = {};
  for (const metric of ["reach", "views", "accounts_engaged", "total_interactions", "follows_and_unfollows"]) {
    try {
      const r = await graph<any>(host, "GET", `${userId}/insights`, { metric, period: "day", metric_type: "total_value", since, until }, token!);
      metrics[metric] = r.data?.[0]?.total_value?.value ?? r.data?.[0]?.total_value;
    } catch (e) {
      metrics[metric] = `nicht verfügbar (${(e as Error).message.slice(0, 80)})`;
    }
  }
  return { ...account, [`last_${Math.min(days, 30)}_days`]: metrics };
}

// ── Facebook ─────────────────────────────────────────────────────────────

export async function facebookPosts(limit: number): Promise<PostStats[]> {
  const { pageId, pageAccessToken: token } = config.facebook;
  const r = await graph<{ data: any[] }>("graph.facebook.com", "GET", `${pageId}/video_reels`, {
    fields: "id,description,created_time,permalink_url,length",
    limit,
  }, token!);
  return Promise.all(
    r.data.map(async (v) => {
      let ins: Record<string, unknown> = {};
      try {
        const x = await graph<{ data: { name: string; values: { value: unknown }[] }[] }>(
          "graph.facebook.com", "GET", `${v.id}/video_insights`, {}, token!,
        );
        ins = Object.fromEntries(x.data.map((m) => [m.name, m.values?.[0]?.value]));
      } catch {
        /* insights optional */
      }
      const reactions = ins.post_video_likes_by_reaction_type as Record<string, number> | undefined;
      const likes = reactions ? sum(...Object.values(reactions)) : undefined;
      const social = ins.post_video_social_actions as Record<string, number> | undefined;
      return {
        platform: "facebook" as const,
        id: v.id,
        type: "REEL",
        published_at: v.created_time,
        caption: v.description?.slice(0, 120),
        url: v.permalink_url ? `https://www.facebook.com${v.permalink_url}` : undefined,
        views: num(ins.blue_reels_play_count ?? ins.fb_reels_total_plays),
        reach: num(ins.post_impressions_unique),
        likes,
        comments: num(social?.COMMENT),
        shares: num(social?.SHARE),
        interactions: sum(likes, num(social?.COMMENT), num(social?.SHARE)),
        extra: { avg_watch_time_ms: ins.post_video_avg_time_watched },
      };
    }),
  );
}

async function facebookAccount() {
  const { pageId, pageAccessToken: token } = config.facebook;
  return graph("graph.facebook.com", "GET", pageId!, { fields: "name,followers_count,fan_count" }, token!);
}

// ── YouTube ──────────────────────────────────────────────────────────────

async function yt(path: string): Promise<any> {
  const token = await youtubeAccessToken();
  const res = await fetch(`https://www.googleapis.com/youtube/v3/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const json: any = await res.json();
  if (!res.ok) throw new Error(`YouTube ${path.split("?")[0]} fehlgeschlagen: ${json.error?.message ?? res.status}`);
  return json;
}

export async function youtubeChannel() {
  const r = await yt("channels?part=snippet,statistics,contentDetails&mine=true");
  const ch = r.items?.[0];
  if (!ch) throw new Error("Kein YouTube-Kanal gefunden");
  return ch;
}

export async function youtubePosts(limit: number): Promise<PostStats[]> {
  const ch = await youtubeChannel();
  const uploads = ch.contentDetails.relatedPlaylists.uploads;
  const items = await yt(`playlistItems?part=contentDetails&maxResults=${Math.min(limit, 50)}&playlistId=${uploads}`);
  const ids = items.items.map((i: any) => i.contentDetails.videoId).join(",");
  if (!ids) return [];
  const vids = await yt(`videos?part=snippet,statistics,contentDetails&id=${ids}`);
  return vids.items.map((v: any) => {
    const s = v.statistics ?? {};
    const isShort = /^PT(\d+S|[0-2]M(\d+S)?|3M)$/.test(v.contentDetails?.duration ?? "");
    return {
      platform: "youtube" as const,
      id: v.id,
      type: isShort ? "SHORT?" : "VIDEO",
      published_at: v.snippet.publishedAt,
      caption: v.snippet.title,
      url: `https://youtu.be/${v.id}`,
      views: num(s.viewCount),
      likes: num(s.likeCount),
      comments: num(s.commentCount),
      interactions: sum(num(s.likeCount), num(s.commentCount)),
    };
  });
}

// ── TikTok ───────────────────────────────────────────────────────────────

export async function tiktokPosts(limit: number): Promise<PostStats[]> {
  const vids = await tiktokVideos(limit);
  return vids.map((v: any) => ({
    platform: "tiktok" as const,
    id: v.id,
    type: "VIDEO",
    published_at: new Date(v.create_time * 1000).toISOString(),
    caption: (v.title || v.video_description)?.slice(0, 120),
    url: v.share_url,
    views: v.view_count,
    likes: v.like_count,
    comments: v.comment_count,
    shares: v.share_count,
    interactions: sum(v.like_count, v.comment_count, v.share_count),
  }));
}

// ── Aggregation ──────────────────────────────────────────────────────────

export type AnalyticsPlatform = "instagram" | "facebook" | "youtube" | "tiktok";

export function configuredAnalyticsPlatforms(): AnalyticsPlatform[] {
  const out: AnalyticsPlatform[] = [];
  if (instagramConfigured()) out.push("instagram");
  if (facebookConfigured()) out.push("facebook");
  if (youtubeConfigured()) out.push("youtube");
  if (tiktokAppConfigured()) out.push("tiktok");
  return out;
}

export async function collectPosts(platform: AnalyticsPlatform, limit: number, withInsights = true): Promise<PostStats[]> {
  switch (platform) {
    case "instagram":
      return instagramPosts(limit, withInsights);
    case "facebook":
      return facebookPosts(limit);
    case "youtube":
      return youtubePosts(limit);
    case "tiktok":
      return tiktokPosts(limit);
  }
}

export async function accountSummary(platform: AnalyticsPlatform, days: number): Promise<unknown> {
  switch (platform) {
    case "instagram":
      return instagramAccount(days);
    case "facebook":
      return facebookAccount();
    case "youtube": {
      const ch = await youtubeChannel();
      return { channel: ch.snippet.title, subscribers: num(ch.statistics.subscriberCount), views: num(ch.statistics.viewCount), videos: num(ch.statistics.videoCount) };
    }
    case "tiktok":
      return { note: "Kontostatistiken über user.info.stats-Scope möglich; hier nur Video-Statistiken." };
  }
}

const WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

/** Average engagement rate by weekday and 3-hour slot in the configured time zone. */
export function bestTimes(posts: PostStats[], timeZone: string) {
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", hour: "2-digit", hourCycle: "h23" });
  const dayIdx: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  const buckets = new Map<string, { n: number; score: number; day: number; slot: number }>();
  const byDay = Array.from({ length: 7 }, () => ({ n: 0, score: 0 }));
  for (const p of posts) {
    const parts = Object.fromEntries(fmt.formatToParts(new Date(p.published_at)).map((x) => [x.type, x.value]));
    const day = dayIdx[parts.weekday] ?? 0;
    const slot = Math.floor(Number(parts.hour) / 3) * 3;
    // Engagement rate when views are known, otherwise raw interactions.
    const score = p.views ? (p.interactions / p.views) * 100 : p.interactions;
    const key = `${day}-${slot}`;
    const b = buckets.get(key) ?? { n: 0, score: 0, day, slot };
    b.n++;
    b.score += score;
    buckets.set(key, b);
    byDay[day].n++;
    byDay[day].score += score;
  }
  const slots = [...buckets.values()]
    .map((b) => ({
      slot: `${WEEKDAYS[b.day]} ${String(b.slot).padStart(2, "0")}–${String(b.slot + 3).padStart(2, "0")} Uhr`,
      posts: b.n,
      avg_score: +(b.score / b.n).toFixed(2),
    }))
    .sort((a, b) => b.avg_score - a.avg_score);
  return {
    score: "Engagement-Rate in % (Interaktionen / Aufrufe), wo Aufrufe bekannt sind",
    sample_size: posts.length,
    top_slots: slots.slice(0, 5),
    by_weekday: byDay.map((d, i) => ({ day: WEEKDAYS[i], posts: d.n, avg_score: d.n ? +(d.score / d.n).toFixed(2) : null })),
    note: posts.length < 30 ? "Wenig Daten – Ergebnis nur als grobe Tendenz verstehen." : undefined,
  };
}
