import fs from "node:fs";
import path from "node:path";
import { timingSafeEqual } from "node:crypto";
import { pipeline } from "node:stream/promises";
import express, { type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { config } from "./config.js";
import { safeMediaName } from "./media.js";
import { registerOAuthRoutes } from "./oauth.js";
import type { Scheduler } from "./scheduler.js";
import { createServer } from "./server.js";
import type { JobStore } from "./store.js";

function tokenMatches(given: string | undefined): boolean {
  const expected = config.authToken;
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Accepts either "Authorization: Bearer <token>" (Claude Code, curl, …) or the
 * token as the last path segment, e.g. https://host/mcp/<token> – handy for the
 * Claude.ai "custom connector" dialog, which only takes a URL.
 */
function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.header("authorization");
  const bearer = header?.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : undefined;
  const pathToken = typeof req.params.token === "string" ? req.params.token : undefined;
  if (tokenMatches(bearer) || tokenMatches(pathToken)) return next();
  res.status(401).json({ error: "unauthorized" });
}

export async function startHttp(store: JobStore, scheduler: Scheduler): Promise<void> {
  if (!config.authToken || config.authToken.length < 24) {
    throw new Error(
      "MCP_AUTH_TOKEN fehlt oder ist zu kurz (min. 24 Zeichen). Erzeuge z.B. mit: openssl rand -hex 32",
    );
  }

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);

  app.get("/health", (_req, res) => {
    res.json({ ok: true, scheduled: store.list({ status: "scheduled" }).length });
  });

  // Media files must be publicly readable: Instagram/Facebook download them from here.
  fs.mkdirSync(config.mediaDir, { recursive: true });
  app.use("/media", express.static(config.mediaDir, { index: false, dotfiles: "deny", maxAge: "1h" }));

  // Upload media: curl -T video.mp4 -H "Authorization: Bearer $TOKEN" https://host/upload/video.mp4
  app.put("/upload/:name", requireAuth, async (req, res) => {
    try {
      const name = safeMediaName(String(req.params.name));
      const dest = path.join(config.mediaDir, name);
      await pipeline(req, fs.createWriteStream(dest));
      res.json({ ok: true, ref: `media://${name}`, url: config.publicBaseUrl ? `${config.publicBaseUrl}/media/${name}` : null });
    } catch (e) {
      res.status(400).json({ ok: false, error: (e as Error).message });
    }
  });

  registerOAuthRoutes(app, tokenMatches);

  // Stateless Streamable HTTP: a fresh MCP server + transport per request.
  const handleMcp = async (req: Request, res: Response) => {
    const server = createServer(store, scheduler);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error("[http] MCP-Fehler", e);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  };
  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed (stateless server)." },
      id: null,
    });
  };

  const json = express.json({ limit: "4mb" });
  for (const route of ["/mcp", "/mcp/:token"]) {
    app.post(route, requireAuth, json, handleMcp);
    app.get(route, requireAuth, methodNotAllowed);
    app.delete(route, requireAuth, methodNotAllowed);
  }

  await new Promise<void>((resolve) => {
    app.listen(config.port, config.host, () => resolve());
  });
  console.error(`[http] MCP-Server läuft auf http://${config.host}:${config.port}/mcp`);
  if (config.publicBaseUrl) console.error(`[http] Öffentliche URL: ${config.publicBaseUrl}/mcp/<MCP_AUTH_TOKEN>`);
}
