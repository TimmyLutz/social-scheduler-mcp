import { config } from "./config.js";
import { youtubeChannel } from "./analytics.js";
import { graph } from "./platforms/graph.js";
import { youtubeAccessToken } from "./platforms/youtube.js";

/**
 * Read and answer comments on Instagram, Facebook and YouTube.
 * (TikTok and LinkedIn don't offer comment management to regular apps.)
 */

export type CommentPlatform = "instagram" | "facebook" | "youtube";

export interface CommentItem {
  platform: CommentPlatform;
  comment_id: string;
  post_id: string;
  post_caption?: string;
  author: string;
  text: string;
  created_at: string;
  likes?: number;
  answered: boolean;
  replies?: { author: string; text: string }[];
}

// ── Instagram ────────────────────────────────────────────────────────────

async function igComments(postId: string | undefined, posts: number, limit: number): Promise<CommentItem[]> {
  const { graphHost: host, accessToken: token, userId } = config.instagram;
  const me = await graph<{ username: string }>(host, "GET", userId!, { fields: "username" }, token!);
  const media = postId
    ? [{ id: postId, caption: undefined as string | undefined }]
    : (await graph<{ data: { id: string; caption?: string }[] }>(host, "GET", `${userId}/media`, { fields: "id,caption", limit: posts }, token!)).data;
  const out: CommentItem[] = [];
  for (const m of media) {
    const r = await graph<{ data: any[] }>(host, "GET", `${m.id}/comments`, {
      fields: "id,text,username,timestamp,like_count,replies{id,username,text}",
      limit,
    }, token!);
    for (const c of r.data) {
      const replies = (c.replies?.data ?? []).map((x: any) => ({ author: x.username, text: x.text }));
      out.push({
        platform: "instagram",
        comment_id: c.id,
        post_id: m.id,
        post_caption: m.caption?.slice(0, 80),
        author: c.username,
        text: c.text,
        created_at: c.timestamp,
        likes: c.like_count,
        answered: c.username === me.username || replies.some((x: any) => x.author === me.username),
        replies,
      });
    }
  }
  return out;
}

// ── Facebook ─────────────────────────────────────────────────────────────

async function fbComments(postId: string | undefined, posts: number, limit: number): Promise<CommentItem[]> {
  const { pageId, pageAccessToken: token } = config.facebook;
  const H = "graph.facebook.com";
  let objects: { id: string; caption?: string }[];
  if (postId) objects = [{ id: postId }];
  else {
    const [reels, feed] = await Promise.all([
      graph<{ data: any[] }>(H, "GET", `${pageId}/video_reels`, { fields: "id,description", limit: posts }, token!).catch(() => ({ data: [] })),
      graph<{ data: any[] }>(H, "GET", `${pageId}/published_posts`, { fields: "id,message", limit: posts }, token!).catch(() => ({ data: [] })),
    ]);
    objects = [
      ...reels.data.map((r) => ({ id: r.id, caption: r.description })),
      ...feed.data.map((p) => ({ id: p.id, caption: p.message })),
    ];
  }
  const out: CommentItem[] = [];
  for (const o of objects) {
    const r = await graph<{ data: any[] }>(H, "GET", `${o.id}/comments`, {
      fields: "id,message,from{id,name},created_time,like_count,comments.limit(10){from{id,name},message}",
      filter: "toplevel",
      order: "reverse_chronological",
      limit,
    }, token!).catch(() => ({ data: [] as any[] }));
    for (const c of r.data) {
      const replies = (c.comments?.data ?? []).map((x: any) => ({ author: x.from?.name ?? "?", text: x.message, id: x.from?.id }));
      out.push({
        platform: "facebook",
        comment_id: c.id,
        post_id: o.id,
        post_caption: o.caption?.slice(0, 80),
        author: c.from?.name ?? "(unbekannt)",
        text: c.message,
        created_at: c.created_time,
        likes: c.like_count,
        answered: c.from?.id === pageId || replies.some((x: any) => x.id === pageId),
        replies: replies.map(({ author, text }: any) => ({ author, text })),
      });
    }
  }
  return out;
}

// ── YouTube ──────────────────────────────────────────────────────────────

async function ytComments(videoId: string | undefined, limit: number): Promise<CommentItem[]> {
  const token = await youtubeAccessToken();
  const ch = await youtubeChannel();
  const scope = videoId ? `videoId=${encodeURIComponent(videoId)}` : `allThreadsRelatedToChannelId=${ch.id}`;
  const res = await fetch(
    `https://www.googleapis.com/youtube/v3/commentThreads?part=snippet,replies&order=time&maxResults=${Math.min(limit, 100)}&${scope}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  const json: any = await res.json();
  if (!res.ok) throw new Error(`YouTube-Kommentare: ${json.error?.message ?? res.status}`);
  return (json.items ?? []).map((t: any) => {
    const top = t.snippet.topLevelComment.snippet;
    const replies = (t.replies?.comments ?? []).map((r: any) => ({
      author: r.snippet.authorDisplayName,
      text: r.snippet.textOriginal,
      channel: r.snippet.authorChannelId?.value,
    }));
    return {
      platform: "youtube" as const,
      comment_id: t.snippet.topLevelComment.id,
      post_id: t.snippet.videoId,
      author: top.authorDisplayName,
      text: top.textOriginal,
      created_at: top.publishedAt,
      likes: top.likeCount,
      answered: top.authorChannelId?.value === ch.id || replies.some((r: any) => r.channel === ch.id),
      replies: replies.map(({ author, text }: any) => ({ author, text })),
    };
  });
}

export async function listComments(
  platform: CommentPlatform,
  opts: { postId?: string; posts: number; limit: number },
): Promise<CommentItem[]> {
  switch (platform) {
    case "instagram":
      return igComments(opts.postId, opts.posts, opts.limit);
    case "facebook":
      return fbComments(opts.postId, opts.posts, opts.limit);
    case "youtube":
      return ytComments(opts.postId, opts.limit);
  }
}

export async function replyToComment(platform: CommentPlatform, commentId: string, text: string): Promise<{ id: string }> {
  switch (platform) {
    case "instagram": {
      const { graphHost: host, accessToken: token } = config.instagram;
      return graph(host, "POST", `${commentId}/replies`, { message: text }, token!);
    }
    case "facebook":
      return graph("graph.facebook.com", "POST", `${commentId}/comments`, { message: text }, config.facebook.pageAccessToken!);
    case "youtube": {
      const token = await youtubeAccessToken();
      const res = await fetch("https://www.googleapis.com/youtube/v3/comments?part=snippet", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ snippet: { parentId: commentId, textOriginal: text } }),
      });
      const json: any = await res.json();
      if (!res.ok) throw new Error(`YouTube-Antwort fehlgeschlagen: ${json.error?.message ?? res.status}`);
      return { id: json.id };
    }
  }
}

export async function setCommentHidden(platform: "instagram" | "facebook", commentId: string, hidden: boolean) {
  if (platform === "instagram") {
    const { graphHost: host, accessToken: token } = config.instagram;
    return graph(host, "POST", commentId, { hide: hidden }, token!);
  }
  return graph("graph.facebook.com", "POST", commentId, { is_hidden: hidden }, config.facebook.pageAccessToken!);
}
