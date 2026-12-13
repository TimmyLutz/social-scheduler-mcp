# social-scheduler-mcp

**Ein MCP-Server (Claude-Connector), der Instagram-Reels und -Stories, Facebook-Reels und -Stories sowie YouTube-Shorts veröffentlicht, sofort oder zu einem geplanten Zeitpunkt.**

*English summary: An MCP server / Claude custom connector to publish and schedule Instagram Reels & Stories, Facebook Page Reels & Stories and YouTube Shorts via the official Meta Graph API and YouTube Data API v3. Runs remotely (Streamable HTTP) or locally (stdio). Scheduling uses a built-in persistent job queue.*

---

## Was kann der Server?

Du sagst Claude zum Beispiel:

> «Plane dieses Video als Instagram-Reel, Facebook-Reel und YouTube-Short für Freitag 18:00 mit der Caption ‹Wochenende! 🎉 #fun›.»

<p align="center"><img src="docs/images/1-post-planen.png" width="760" alt="Mockup: Post per Chat planen"></p>

<p align="center"><img src="docs/images/2-wochenuebersicht.png" width="760" alt="Mockup: Wochenübersicht geplanter Posts"></p>

<sub>Die Bilder sind Illustrationen (Mockups), keine echten Screenshots.</sub>

Claude ruft dann die Tools dieses Servers auf:

| Tool | Zweck |
|---|---|
| `account_status` | Prüft die Verbindung zu Instagram, Facebook und YouTube sowie das Instagram-Postinglimit |
| `publish_now` | Veröffentlicht sofort auf einem oder mehreren Zielen |
| `schedule_post` | Plant einen Post (ein Medium, mehrere Ziele = Cross-Posting) |
| `list_scheduled` | Zeigt geplante, veröffentlichte oder fehlgeschlagene Posts |
| `reschedule_post` | Verschiebt einen Post oder ändert die Caption bzw. das Medium |
| `cancel_scheduled` | Bricht einen geplanten Post oder eine ganze Gruppe ab |
| `run_scheduler_now` | Verarbeitet fällige Posts sofort |
| `list_media` | Listet hochgeladene Dateien auf dem Server (`media://…`) |

**Ziele (`targets`):** `instagram_reel`, `instagram_story`, `instagram_image`, `facebook_reel`, `facebook_story`, `facebook_photo`, `youtube_short`, `youtube_video`

### Wie funktioniert die Planung?

Die Instagram-API kann Posts nicht selbst planen. Deshalb hat dieser Server einen eingebauten **Scheduler**: Geplante Posts werden in `DATA_DIR/jobs.json` gespeichert, und der Server veröffentlicht sie zur geplanten Zeit. **Der Server muss dafür laufen**, am besten dauerhaft auf einem Server oder in der Cloud (siehe [Deployment](#4-deployment-remote)).

- Fehlgeschlagene Posts werden bis zu `MAX_PUBLISH_ATTEMPTS`-mal wiederholt (nach 5, 10, … Minuten).
- Wird der Server mitten in einer Veröffentlichung neu gestartet, wird der Post **nicht** automatisch wiederholt (kein Doppelpost). Er erscheint als `failed` und kann mit `reschedule_post` neu geplant werden.
- Für YouTube kannst du mit `youtube_native_schedule: true` auch die native Planung von YouTube nutzen: Das Video wird sofort als «privat» hochgeladen und von YouTube zur geplanten Zeit veröffentlicht.
- Zeiten ohne Zeitzone (z.B. `2026-12-24T18:00`) gelten in `DEFAULT_TIMEZONE` (Standard: `Europe/Zurich`).

---

## Voraussetzungen und Limits (Stand Dezember 2026)

| Plattform | Voraussetzungen | Wichtige Limits |
|---|---|---|
| **Instagram** | **Business- oder Creator-Konto**, verknüpft mit einer Facebook-Seite (bei Facebook-Login) | 100 API-Posts pro 24 h; Medien müssen über eine **öffentliche URL** erreichbar sein; Container verfallen nach 24 h; Stories haben über die API keine Caption |
| **Facebook** | Eine **Facebook-Seite** (kein Privatprofil), auf der du Inhalte erstellen darfst | Reels 3–90 s, 9:16; Stories max. 60 s, Fotos max. 10 MB; 30 Reels-Posts pro 24 h |
| **YouTube** | YouTube-Kanal und ein Google-Cloud-Projekt | `videos.insert` hat ein eigenes Kontingent (laut aktueller Doku 100 Uploads/Tag); Shorts sind vertikale Videos bis 3 min |

Quellen: [Instagram Content Publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/), [Facebook Reels Publishing](https://developers.facebook.com/docs/video-api/guides/reels-publishing), [Facebook Page Stories](https://developers.facebook.com/docs/page-stories-api), [YouTube videos.insert](https://developers.google.com/youtube/v3/docs/videos/insert), [YouTube Quota](https://developers.google.com/youtube/v3/determine_quota_cost)

> ℹ️ Private Instagram-Konten und normale Facebook-Profile werden von den offiziellen APIs **nicht** unterstützt.

### Medien bereitstellen

Instagram (und Facebook bei Fotos) laden die Datei **selbst** von einer URL herunter. Du hast zwei Möglichkeiten:

1. **Öffentliche https-URL** mit direktem Download (z.B. S3, Cloudflare R2, Cloudinary, eigener Webspace).
2. **Upload auf diesen Server**. Die Datei wird unter `PUBLIC_BASE_URL/media/<name>` ausgeliefert:
   ```bash
   curl -T reel.mp4 -H "Authorization: Bearer $MCP_AUTH_TOKEN" https://dein-server/upload/reel-2026-12-24.mp4
   # → { "ref": "media://reel-2026-12-24.mp4", ... }
   ```
   Danach sagst du Claude einfach «nimm `media://reel-2026-12-24.mp4`».

Empfohlenes Format: MP4 (H.264/AAC), 9:16, 1080×1920, für Stories max. 60 s.

---

## 1. Meta-App einrichten (Instagram + Facebook)

1. Auf [developers.facebook.com](https://developers.facebook.com/apps) → **App erstellen** → Typ/Use-Case **Business** bzw. «Inhalte auf Seite und Instagram verwalten».
2. Produkte hinzufügen: **Facebook Login for Business** und **Instagram** (API-Setup mit Facebook-Login).
3. Stelle sicher, dass dein Instagram-Konto ein **Business- oder Creator-Konto** ist und mit deiner **Facebook-Seite** verknüpft ist (Instagram-App → Einstellungen → Kontotyp und Tools, bzw. Meta Business Suite).
4. Öffne den [Graph API Explorer](https://developers.facebook.com/tools/explorer/), wähle deine App und erzeuge einen **User-Token** mit diesen Berechtigungen:
   - `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`
   - `instagram_basic`, `instagram_content_publish`
   - optional `business_management`
5. Langfristige Tokens erzeugen:
   ```bash
   npm install
   META_APP_ID=... META_APP_SECRET=... npm run auth:meta -- <USER_TOKEN_AUS_DEM_EXPLORER>
   ```
   Das Skript gibt `FACEBOOK_PAGE_ID`, `FACEBOOK_PAGE_ACCESS_TOKEN`, `INSTAGRAM_USER_ID` und `INSTAGRAM_ACCESS_TOKEN` aus. Ein Page-Token, der aus einem langfristigen User-Token abgeleitet wurde, läuft normalerweise nicht ab. Er wird ungültig, wenn du dein Passwort änderst oder der App die Berechtigung entziehst.

> **App Review?** Für die Nutzung mit **deinen eigenen Konten**, bei denen du Admin/Entwickler der App bist, reicht der Entwicklungsmodus (Standard Access). Eine App Review brauchst du erst, wenn fremde Personen ihre Konten verbinden sollen.

*Alternative:* «Instagram API with Instagram Login» (ohne Facebook-Seite). Dann `INSTAGRAM_GRAPH_HOST=graph.instagram.com` setzen und einen Instagram-User-Token mit `instagram_business_basic` und `instagram_business_content_publish` verwenden. Diese Tokens laufen nach 60 Tagen ab und müssen erneuert werden.

## 2. YouTube einrichten

1. In der [Google Cloud Console](https://console.cloud.google.com/) ein Projekt anlegen.
2. **APIs & Dienste → Bibliothek → YouTube Data API v3** aktivieren.
3. **OAuth-Zustimmungsbildschirm** einrichten (Typ «Extern», deine E-Mail als Testnutzer).
   ⚠️ Solange die App im Status **«Testing»** ist, laufen Refresh-Tokens nach **7 Tagen** ab. Für den Dauerbetrieb die App auf **«In Produktion»** stellen. Für den Eigengebrauch ist keine Verifizierung nötig, du siehst beim Login nur eine Warnung.
4. **Anmeldedaten → OAuth-Client-ID → Typ «Desktop-App»** erstellen.
5. Refresh-Token holen:
   ```bash
   YOUTUBE_CLIENT_ID=... YOUTUBE_CLIENT_SECRET=... npm run auth:youtube
   ```
   URL öffnen, mit dem YouTube-Konto anmelden. Danach `YOUTUBE_REFRESH_TOKEN` kopieren.

## 3. Konfiguration

```bash
cp .env.example .env
# Werte eintragen, MCP_AUTH_TOKEN erzeugen:
openssl rand -hex 32
```

Alle Variablen sind in [`.env.example`](.env.example) dokumentiert. **Die `.env`-Datei niemals committen** (sie steht in `.gitignore`).

## 4. Deployment (Remote)

Damit geplante Posts zuverlässig rausgehen und Claude.ai den Server erreicht, braucht es einen dauerhaft laufenden Server mit **HTTPS** und **persistentem Speicher** für `/data`.

### Docker / Docker Compose (z.B. auf einem VPS)

```bash
docker compose up -d --build
```

Davor einen Reverse-Proxy mit HTTPS setzen (z.B. Caddy: `social.deinedomain.ch { reverse_proxy localhost:3000 }`) und `PUBLIC_BASE_URL=https://social.deinedomain.ch` setzen.

### Railway / Render / Fly.io

- Aus diesem Repo deployen (Dockerfile wird erkannt).
- Ein **Volume** auf `/data` mounten (sonst gehen geplante Posts bei einem Neustart verloren).
- Umgebungsvariablen aus `.env.example` als Secrets setzen.
- Instanz **nicht schlafen lassen** (kein «scale to zero»), sonst läuft der Scheduler nicht.

Healthcheck: `GET /health`

## 5. Mit Claude verbinden

### Claude.ai / Claude Desktop als «Custom Connector» (remote)

**Einstellungen → Connectors → Custom Connector hinzufügen**, URL:

<p align="center"><img src="docs/images/3-connector-einrichten.png" width="680" alt="Mockup: Custom Connector hinzufügen"></p>


```
https://social.deinedomain.ch/mcp/<MCP_AUTH_TOKEN>
```

Der Token in der URL schützt den Server. Behandle diese URL wie ein Passwort.

### Claude Code (remote)

```bash
claude mcp add --transport http social https://social.deinedomain.ch/mcp \
  --header "Authorization: Bearer <MCP_AUTH_TOKEN>"
```

### Lokal per stdio (Claude Desktop, ohne Server)

```bash
npm install && npm run build
```

`claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "social": {
      "command": "node",
      "args": ["/pfad/zu/social-scheduler-mcp/dist/index.js"],
      "env": {
        "MCP_TRANSPORT": "stdio",
        "DATA_DIR": "/pfad/zu/social-scheduler-mcp/data",
        "INSTAGRAM_USER_ID": "...",
        "INSTAGRAM_ACCESS_TOKEN": "...",
        "FACEBOOK_PAGE_ID": "...",
        "FACEBOOK_PAGE_ACCESS_TOKEN": "...",
        "YOUTUBE_CLIENT_ID": "...",
        "YOUTUBE_CLIENT_SECRET": "...",
        "YOUTUBE_REFRESH_TOKEN": "..."
      }
    }
  }
}
```

> Im stdio-Modus laufen geplante Posts nur, **solange Claude Desktop offen ist**. Für zuverlässige Planung den Remote-Modus nutzen. Für Instagram brauchst du lokal öffentliche Medien-URLs.

## Beispiel-Prompts

- «Prüfe meinen Social-Media-Status.»
- «Poste `https://cdn.example.com/clip.mp4` jetzt als Instagram-Story.»
- «Plane `media://teaser.mp4` als Reel auf Instagram und Facebook und als YouTube-Short für morgen 19:30, Caption: …»
- «Zeig mir alle geplanten Posts dieser Woche.»
- «Verschiebe Post `a1b2c3d4` auf Sonntag 10:00.»

## Entwicklung

```bash
npm install
npm run dev        # HTTP-Modus mit Auto-Reload
npm test           # Unit-Tests
npm run build
```

Aufbau:

```
src/
  index.ts           Einstieg (stdio oder http)
  http.ts            Streamable-HTTP-Endpoint, Auth, Medien-Upload
  server.ts          MCP-Tools
  scheduler.ts       Hintergrund-Veröffentlichung
  store.ts           Persistente Job-Queue (JSON)
  platforms/         Instagram, Facebook, YouTube
scripts/             Token-Helfer für Meta und YouTube
```

## Sicherheit

- Der HTTP-Endpoint verlangt immer `MCP_AUTH_TOKEN` (Bearer-Header oder als letzter Pfadteil).
- Tokens nur als Umgebungsvariablen/Secrets setzen, nie ins Repo.
- Dateien unter `/media/` sind öffentlich lesbar, weil Instagram und Facebook sie herunterladen müssen. Lade dort nur Inhalte hoch, die ohnehin veröffentlicht werden sollen.
- `publish_now` ist sofort öffentlich. Claude wird angewiesen, vorher nachzufragen.

## Fehlerbehebung

| Problem | Lösung |
|---|---|
| `Instagram-Container … ERROR` | Videoformat prüfen (MP4/H.264, 9:16, Länge), URL muss direkt die Datei liefern (kein HTML-Viewer wie Google Drive) |
| `(#10) Application does not have permission` | Fehlende Berechtigung beim Token, z.B. `instagram_content_publish`; Token neu erzeugen |
| `Error validating access token` | Token abgelaufen bzw. Passwort geändert → `npm run auth:meta` erneut ausführen |
| YouTube `invalid_grant` | Refresh-Token abgelaufen (App im Status «Testing»?) → `npm run auth:youtube` |
| YouTube `quotaExceeded` | Tageskontingent erschöpft, morgen erneut versuchen oder Erhöhung beantragen |

## Lizenz

MIT
