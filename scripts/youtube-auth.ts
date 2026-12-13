/**
 * YouTube OAuth helper: obtains a refresh token via the loopback flow.
 *
 * Usage:
 *   YOUTUBE_CLIENT_ID=... YOUTUBE_CLIENT_SECRET=... npm run auth:youtube
 *
 * Requires an OAuth client of type "Desktop app" in Google Cloud Console.
 */
import http from "node:http";
import { randomBytes } from "node:crypto";

const clientId = process.env.YOUTUBE_CLIENT_ID;
const clientSecret = process.env.YOUTUBE_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error("YOUTUBE_CLIENT_ID und YOUTUBE_CLIENT_SECRET setzen.");
  process.exit(1);
}

const SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  // needed to read and reply to comments
  "https://www.googleapis.com/auth/youtube.force-ssl",
  "https://www.googleapis.com/auth/youtube.readonly",
];
const state = randomBytes(16).toString("hex");

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== "/callback") return void res.writeHead(404).end();
  const code = url.searchParams.get("code");
  if (!code || url.searchParams.get("state") !== state) {
    res.writeHead(400).end("Ungültige Antwort");
    return;
  }
  const port = (server.address() as { port: number }).port;
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: `http://127.0.0.1:${port}/callback`,
      grant_type: "authorization_code",
    }),
  });
  const json: any = await tokenRes.json();
  if (!tokenRes.ok || !json.refresh_token) {
    res.writeHead(500).end("Fehler – siehe Terminal");
    console.error("Token-Austausch fehlgeschlagen:", json);
  } else {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end("Fertig! Du kannst dieses Fenster schliessen.");
    console.log("\nIn deine .env übernehmen (niemals committen):\n");
    console.log(`YOUTUBE_REFRESH_TOKEN=${json.refresh_token}\n`);
  }
  server.close();
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  auth.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `http://127.0.0.1:${port}/callback`,
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    state,
  }).toString();
  console.log("Öffne diese URL im Browser und melde dich mit dem YouTube-Konto an:\n");
  console.log(auth.toString());
});
