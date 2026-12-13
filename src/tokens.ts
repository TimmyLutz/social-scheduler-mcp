import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

/**
 * Persistent store for OAuth tokens obtained through the server's own
 * /oauth/... flow (TikTok, LinkedIn). TikTok rotates refresh tokens, so they
 * must be persisted. Values here take precedence over environment variables.
 * File: DATA_DIR/tokens.json (keep DATA_DIR private!).
 */
export interface StoredToken {
  accessToken: string;
  /** epoch ms */
  expiresAt?: number;
  refreshToken?: string;
  refreshExpiresAt?: number;
  /** e.g. TikTok open_id, LinkedIn person URN */
  subject?: string;
  scope?: string;
  updatedAt: string;
}

type Provider = "tiktok" | "linkedin";

function file() {
  return path.join(config.dataDir, "tokens.json");
}

function readAll(): Partial<Record<Provider, StoredToken>> {
  try {
    return JSON.parse(fs.readFileSync(file(), "utf8"));
  } catch {
    return {};
  }
}

export function getToken(p: Provider): StoredToken | undefined {
  return readAll()[p];
}

export function saveToken(p: Provider, t: Omit<StoredToken, "updatedAt">): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const all = readAll();
  all[p] = { ...t, updatedAt: new Date().toISOString() };
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file());
}
