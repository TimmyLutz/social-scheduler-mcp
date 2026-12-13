import fs from "node:fs";
import path from "node:path";

// Load .env from the working directory if present (no dependency needed).
if (fs.existsSync(".env") && typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(".env");
  } catch {
    /* ignore malformed .env */
  }
}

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

  tiktok: {
    clientKey: env("TIKTOK_CLIENT_KEY"),
    clientSecret: env("TIKTOK_CLIENT_SECRET"),
    /** Optional bootstrap; tokens obtained via /oauth/tiktok/start are stored in DATA_DIR. */
    refreshToken: env("TIKTOK_REFRESH_TOKEN"),
    /** Default privacy for TikTok posts. Unaudited apps can only post SELF_ONLY. */
    defaultPrivacy: env("TIKTOK_DEFAULT_PRIVACY") ?? "SELF_ONLY",
  },

  linkedin: {
    clientId: env("LINKEDIN_CLIENT_ID"),
    clientSecret: env("LINKEDIN_CLIENT_SECRET"),
    /** Optional: access token set manually (otherwise via /oauth/linkedin/start). */
    accessToken: env("LINKEDIN_ACCESS_TOKEN"),
    /** urn:li:person:... or urn:li:organization:... (default: the logged-in person). */
    authorUrn: env("LINKEDIN_AUTHOR_URN"),
    apiVersion: env("LINKEDIN_API_VERSION") ?? "202611",
  },

  videogen: {
    /** AI video provider. Currently: "gemini" (Google Gemini API, Omni Flash). */
    provider: env("VIDEO_PROVIDER") ?? "gemini",
    geminiApiKey: env("GEMINI_API_KEY"),
    geminiModel: env("GEMINI_VIDEO_MODEL") ?? "gemini-omni-1.2-flash",
  },

  faceless: {
    /** Own OpenAI(-compatible) key for the AI voice. Falls back to TRANSCRIBE_API_KEY. */
    ttsApiKey: env("TTS_API_KEY") ?? env("TRANSCRIBE_API_KEY"),
    ttsBaseUrl: (env("TTS_API_BASE") ?? "https://api.openai.com/v1").replace(/\/+$/, ""),
    ttsModel: env("TTS_MODEL") ?? "gpt-4o-mini-tts",
    voice: env("TTS_VOICE") ?? "marin",
    /** Free key from pexels.com/api for stock footage. */
    pexelsApiKey: env("PEXELS_API_KEY"),
  },

  media: {
    ffmpegPath: env("FFMPEG_PATH") ?? "ffmpeg",
    ffprobePath: env("FFPROBE_PATH") ?? "ffprobe",
    /** OpenAI-compatible transcription API (OpenAI, Groq, local whisper server …). */
    transcribeBaseUrl: (env("TRANSCRIBE_API_BASE") ?? "https://api.openai.com/v1").replace(/\/+$/, ""),
    transcribeApiKey: env("TRANSCRIBE_API_KEY"),
    transcribeModel: env("TRANSCRIBE_MODEL") ?? "whisper-1",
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

export function tiktokAppConfigured(): boolean {
  return Boolean(config.tiktok.clientKey && config.tiktok.clientSecret);
}
export function linkedinAppConfigured(): boolean {
  return Boolean((config.linkedin.clientId && config.linkedin.clientSecret) || config.linkedin.accessToken);
}
