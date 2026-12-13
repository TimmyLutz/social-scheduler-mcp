# CLAUDE.md – Anleitung für Claude

Dieses Repo ist ein MCP-Server (Claude-Connector) für Social Media: Posten und Planen auf Instagram, Facebook, YouTube, TikTok und LinkedIn, dazu Statistiken, Kommentare, Videoaufbereitung (ffmpeg) und optional KI-Videos.

## Wenn jemand sagt «Richte das für mich ein» (oft nur mit dem GitHub-Link)

Arbeite die Schritte der Reihe nach ab. Sprich mit der Person in ihrer Sprache (meist Deutsch) und in einfachen Worten. Erkläre bei jedem Schritt, was sie selbst klicken muss und warum.

1. **Installieren und prüfen**
   - `npm ci && npm run build && npm test`
   - `npm run doctor` zeigt, was schon eingerichtet ist.
   - ffmpeg fehlt? Unter macOS `brew install ffmpeg`, unter Debian/Ubuntu `sudo apt install ffmpeg`. Docker bringt ffmpeg mit.
2. **Fragen, was gebraucht wird.** Welche Plattformen? Soll der Server remote laufen (für Claude.ai und zuverlässige Planung, empfohlen) oder lokal (stdio)? Werden Untertitel oder KI-Videos gewünscht?
3. **Hosting (bei remote).** Docker auf einem VPS, Railway, Render oder Fly.io. Dafür braucht es ein Volume auf `/data`, HTTPS, und die Instanz darf nicht schlafen. Die öffentliche URL kommt in `PUBLIC_BASE_URL`.
4. **Zugangsdaten pro Plattform.** Die Person muss die Developer-Apps unter **ihrem eigenen Konto** anlegen und sich selbst anmelden. Das kannst du nicht für sie tun. Führe sie Schritt für Schritt durch die README-Abschnitte:
   - Meta (Instagram + Facebook): README Abschnitt 1, danach `npm run auth:meta -- <USER_TOKEN>`
   - YouTube: Abschnitt 2, danach `npm run auth:youtube`
   - TikTok und LinkedIn: Abschnitt «TikTok» bzw. «LinkedIn». Nach dem Deployment öffnet die Person `PUBLIC_BASE_URL/oauth/<tiktok|linkedin>/start?key=<MCP_AUTH_TOKEN>`.
   - Untertitel: eigener `TRANSCRIBE_API_KEY` (OpenAI oder Groq)
   - KI-Video: eigener `GEMINI_API_KEY`. Das ist kostenpflichtig, also vorher auf die Kosten hinweisen.
   - Faceless-Videos: eigener `TTS_API_KEY` (OpenAI, für die Stimme) und kostenloser `PEXELS_API_KEY` (Stockvideos)
5. **`.env` schreiben** mit `npm run setup` (interaktiv) oder indem du die Werte direkt einträgst. Beim Hoster gehören die Werte in die Secrets bzw. Environment Variables.
6. **Verbinden.** In Claude unter Einstellungen → Connectors → Custom Connector die URL `PUBLIC_BASE_URL/mcp/<MCP_AUTH_TOKEN>` eintragen. Für Claude Code: `claude mcp add --transport http social <PUBLIC_BASE_URL>/mcp --header "Authorization: Bearer <MCP_AUTH_TOKEN>"`.
7. **Testen.** Das Tool `account_status` aufrufen. Danach zum Beispiel eine private Test-Story bzw. einen `SELF_ONLY`-TikTok-Post nur nach Zustimmung der Person.

## Regeln

- **Niemals Secrets committen.** `.env`, `data/` und `media/` stehen in `.gitignore`. Tokens und Keys gehören nicht in Commits, Issues oder Logs.
- Jede Person nutzt **ihre eigenen** API-Schlüssel und Apps. Es gibt keine geteilten Keys.
- `publish_now`, `reply_to_comment`, `hide_comment`, `generate_video` und `create_faceless_video` wirken nach aussen bzw. kosten Geld. Vorher immer die Bestätigung der Person einholen.
- Code-Änderungen: `npm run build && npm test` müssen grün sein. TypeScript ist strikt, ESM, Node ≥ 20.

## Aufbau

- `src/index.ts`: Einstieg, stdio oder http (`MCP_TRANSPORT`)
- `src/http.ts`: Streamable HTTP, Auth, `/upload`, `/media`, `/oauth/*` (`src/oauth.ts`)
- `src/server.ts`: alle MCP-Tools
- `src/platforms/*`: Instagram, Facebook, YouTube, TikTok, LinkedIn
- `src/scheduler.ts` + `src/store.ts`: geplante Posts (`DATA_DIR/jobs.json`)
- `src/analytics.ts`, `src/comments.ts`: Statistiken und Kommentare
- `src/mediatools.ts`: ffmpeg und Untertitel; `src/videogen.ts`: KI-Video und Hintergrund-Jobs; `src/faceless.ts`: Faceless-Videos
- `scripts/`: Setup-Assistent und Token-Helfer
