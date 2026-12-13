import { config } from "../config.js";

export class GraphError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: number,
    public readonly subcode?: number,
  ) {
    super(message);
  }
}

type Params = Record<string, string | number | boolean | undefined>;

/** Minimal Meta Graph API client (graph.facebook.com / graph.instagram.com). */
export async function graph<T = any>(
  host: string,
  method: "GET" | "POST",
  pathname: string,
  params: Params,
  accessToken: string,
): Promise<T> {
  const url = new URL(`https://${host}/${config.meta.graphVersion}/${pathname.replace(/^\//, "")}`);
  const body = new URLSearchParams();
  // access_token as parameter works on both graph.facebook.com and graph.instagram.com
  for (const [k, v] of Object.entries({ ...params, access_token: accessToken })) {
    if (v === undefined) continue;
    if (method === "GET") url.searchParams.set(k, String(v));
    else body.set(k, String(v));
  }
  const res = await fetch(url, {
    method,
    headers: method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {},
    body: method === "POST" ? body : undefined,
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || json.error) {
    const e = json.error ?? {};
    const detail = [e.message, e.error_user_msg].filter(Boolean).join(" – ");
    throw new GraphError(
      `Graph API ${method} ${pathname} fehlgeschlagen (${res.status}): ${detail || JSON.stringify(json)}`,
      res.status,
      e.code,
      e.error_subcode,
    );
  }
  return json as T;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
