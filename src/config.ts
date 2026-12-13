import path from "node:path";

function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() !== "" ? v.trim() : undefined;
}

function intEnv(name: string, fallback: number): number {
  const v = env(name);
  if (!v) return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

export const config = {
  /** "stdio" (local, e.g. Claude Desktop / Claude Code) or "http" (remote connector). */
  transport: (env("MCP_TRANSPORT") ?? "stdio").toLowerCase() as "stdio" | "http",
  port: intEnv("PORT", 3000),
  host: env("HOST") ?? "0.0.0.0",
  /** Secret that protects the HTTP endpoint. Required in http mode. */
  authToken: env("MCP_AUTH_TOKEN"),
  /** Public base URL of this server, e.g. https://social-mcp.example.com (used for /media links). */
  publicBaseUrl: env("PUBLIC_BASE_URL")?.replace(/\/+$/, ""),

  dataDir: path.resolve(env("DATA_DIR") ?? "./data"),
  mediaDir: path.resolve(env("MEDIA_DIR") ?? "./media"),
  /** Time zone used when a schedule time has no explicit offset. */
  defaultTimezone: env("DEFAULT_TIMEZONE") ?? "Europe/Zurich",
  /** Set to "false" to run only the tools without the background publisher. */
  schedulerEnabled: (env("SCHEDULER_ENABLED") ?? "true").toLowerCase() !== "false",
  schedulerIntervalSec: intEnv("SCHEDULER_INTERVAL_SECONDS", 30),
  maxAttempts: intEnv("MAX_PUBLISH_ATTEMPTS", 3),

  meta: {
    graphVersion: env("META_GRAPH_VERSION") ?? "v27.0",
  },

  instagram: {
    userId: env("INSTAGRAM_USER_ID"),
    accessToken: env("INSTAGRAM_ACCESS_TOKEN"),
    /** graph.facebook.com (Facebook Login / Page token) or graph.instagram.com (Instagram Login). */
    graphHost: env("INSTAGRAM_GRAPH_HOST") ?? "graph.facebook.com",
  },

  facebook: {
    pageId: env("FACEBOOK_PAGE_ID"),
    pageAccessToken: env("FACEBOOK_PAGE_ACCESS_TOKEN"),
  },

  youtube: {
    clientId: env("YOUTUBE_CLIENT_ID"),
    clientSecret: env("YOUTUBE_CLIENT_SECRET"),
    refreshToken: env("YOUTUBE_REFRESH_TOKEN"),
  },
};

export function instagramConfigured(): boolean {
  return Boolean(config.instagram.userId && config.instagram.accessToken);
}
export function facebookConfigured(): boolean {
  return Boolean(config.facebook.pageId && config.facebook.pageAccessToken);
}
export function youtubeConfigured(): boolean {
  return Boolean(config.youtube.clientId && config.youtube.clientSecret && config.youtube.refreshToken);
}
