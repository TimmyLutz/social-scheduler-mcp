import { randomBytes } from "node:crypto";
import type { Express, Request, Response } from "express";
import { config, linkedinAppConfigured, tiktokAppConfigured } from "./config.js";
import { LINKEDIN_SCOPES, linkedinExchangeCode } from "./platforms/linkedin.js";
import { TIKTOK_SCOPES, tiktokTokenRequest } from "./platforms/tiktok.js";

/**
 * Browser-based OAuth for TikTok and LinkedIn, handled by the server itself:
 *   1. open  PUBLIC_BASE_URL/oauth/<provider>/start?key=<MCP_AUTH_TOKEN>
 *   2. log in at the provider
 *   3. callback stores the token in DATA_DIR/tokens.json
 * Register PUBLIC_BASE_URL/oauth/<provider>/callback as redirect URI in the developer portal.
 */

const pending = new Map<string, { provider: string; expires: number }>();

function redirectUri(provider: string) {
  return `${config.publicBaseUrl}/oauth/${provider}/callback`;
}

function page(res: Response, status: number, title: string, msg: string) {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  res
    .status(status)
    .type("html")
    .send(`<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><body style="font-family:sans-serif;max-width:560px;margin:60px auto"><h2>${esc(title)}</h2><p>${esc(msg)}</p></body>`);
}

export function registerOAuthRoutes(app: Express, isAuthorized: (token: string | undefined) => boolean) {
  app.get("/oauth/:provider/start", (req: Request, res: Response) => {
    const provider = String(req.params.provider);
    if (!isAuthorized(typeof req.query.key === "string" ? req.query.key : undefined)) {
      return page(res, 401, "Nicht autorisiert", "Bitte ?key=<MCP_AUTH_TOKEN> an die URL anhängen.");
    }
    if (!config.publicBaseUrl) return page(res, 500, "Fehler", "PUBLIC_BASE_URL ist nicht gesetzt.");
    const state = randomBytes(16).toString("hex");
    pending.set(state, { provider, expires: Date.now() + 10 * 60_000 });

    if (provider === "tiktok") {
      if (!tiktokAppConfigured()) return page(res, 500, "Fehler", "TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET fehlen.");
      const u = new URL("https://www.tiktok.com/v2/auth/authorize/");
      u.search = new URLSearchParams({
        client_key: config.tiktok.clientKey!,
        scope: TIKTOK_SCOPES.join(","),
        response_type: "code",
        redirect_uri: redirectUri("tiktok"),
        state,
      }).toString();
      return res.redirect(u.toString());
    }
    if (provider === "linkedin") {
      if (!linkedinAppConfigured() || !config.linkedin.clientId) return page(res, 500, "Fehler", "LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET fehlen.");
      const u = new URL("https://www.linkedin.com/oauth/v2/authorization");
      u.search = new URLSearchParams({
        response_type: "code",
        client_id: config.linkedin.clientId,
        redirect_uri: redirectUri("linkedin"),
        scope: LINKEDIN_SCOPES.join(" "),
        state,
      }).toString();
      return res.redirect(u.toString());
    }
    return page(res, 404, "Unbekannt", `Unbekannter Anbieter: ${provider}`);
  });

  app.get("/oauth/:provider/callback", async (req: Request, res: Response) => {
    const provider = String(req.params.provider);
    const state = String(req.query.state ?? "");
    const entry = pending.get(state);
    pending.delete(state);
    if (!entry || entry.provider !== provider || entry.expires < Date.now()) {
      return page(res, 400, "Ungültig", "Ungültiger oder abgelaufener Login-Vorgang. Bitte neu starten.");
    }
    if (req.query.error) return page(res, 400, "Abgebrochen", String(req.query.error_description ?? req.query.error));
    const code = String(req.query.code ?? "");
    try {
      if (provider === "tiktok") {
        const t = await tiktokTokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri("tiktok") });
        return page(res, 200, "TikTok verbunden ✓", `Berechtigungen: ${t.scope}. Du kannst dieses Fenster schliessen.`);
      }
      if (provider === "linkedin") {
        const r = await linkedinExchangeCode(code, redirectUri("linkedin"));
        return page(res, 200, "LinkedIn verbunden ✓", `Angemeldet als ${r.name ?? "?"}. Token gilt ${r.expiresInDays} Tage.`);
      }
      return page(res, 404, "Unbekannt", provider);
    } catch (e) {
      return page(res, 500, "Fehler", (e as Error).message);
    }
  });
}
