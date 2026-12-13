# social-scheduler-mcp

**Ein MCP-Server (Claude-Connector) für Social Media: Er veröffentlicht und plant Instagram-Reels und -Stories, Facebook-Reels und -Stories, YouTube-Shorts, TikTok- und LinkedIn-Videos. Dazu liefert er Statistiken und die besten Posting-Zeiten, verwaltet Kommentare, bereitet Videos auf (9:16, Kürzen, Untertitel) und erzeugt auf Wunsch KI-Videos.**

*English summary: An MCP server / Claude custom connector to publish and schedule content on Instagram, Facebook, YouTube, TikTok and LinkedIn via their official APIs, with analytics, best-time analysis, comment management, ffmpeg video preparation, Whisper subtitles and optional AI video generation (bring your own API keys). Runs remotely (Streamable HTTP) or locally (stdio).*

> 🚀 **Schnellstart mit Claude:** Gib Claude (z.B. in Claude Code) einfach den Link zu diesem Repo und sag «Richte das für mich ein». Claude folgt der Anleitung in [`CLAUDE.md`](CLAUDE.md), installiert und prüft alles und führt dich durch die Schritte, die deinen eigenen Login brauchen.

---

## Was kann der Server?

Du sagst Claude zum Beispiel:

> «Plane dieses Video als Instagram-Reel, Facebook-Reel und YouTube-Short für Freitag 18:00 mit der Caption ‹Wochenende! 🎉 #fun›.»

<p align="center"><img src="docs/images/1-post-planen.png" width="760" alt="Mockup: Post per Chat planen"></p>

<p align="center"><img src="docs/images/2-wochenuebersicht.png" width="760" alt="Mockup: Wochenübersicht geplanter Posts"></p>

<sub>Die Bilder sind Illustrationen (Mockups), keine echten Screenshots.</sub>

Claude ruft dann die Tools dieses Servers auf:

| Bereich | Tool | Zweck |
|---|---|---|
| Konto | `account_status` | Prüft alle Verbindungen und das Instagram-Postinglimit |
| Posten | `publish_now` | Veröffentlicht sofort auf einem oder mehreren Zielen |
| | `schedule_post` | Plant einen Post (ein Medium, mehrere Ziele = Cross-Posting) |
| | `list_scheduled` | Zeigt geplante, veröffentlichte oder fehlgeschlagene Posts |
| | `reschedule_post` | Verschiebt einen Post oder ändert die Caption bzw. das Medium |
| | `cancel_scheduled` | Bricht einen geplanten Post oder eine ganze Gruppe ab |
| | `run_scheduler_now` | Verarbeitet fällige Posts sofort |
| Statistiken | `get_analytics` | Aufrufe, Reichweite, Likes, Kommentare, Shares und Saves der letzten Posts sowie Konto-Kennzahlen |
| | `best_posting_times` | Zeigt, an welchen Wochentagen und Uhrzeiten deine Posts am besten laufen |
| Kommentare | `list_comments` | Holt (unbeantwortete) Kommentare von Instagram, Facebook und YouTube |
| | `reply_to_comment` | Antwortet auf einen Kommentar, **erst nach deiner Freigabe** |
| | `hide_comment` | Blendet einen Kommentar aus oder wieder ein (Instagram/Facebook) |
| Medien | `list_media` | Listet Dateien auf dem Server (`media://…`) |
| | `inspect_media` | Prüft Dauer, Format und Codec und ob die Datei für Reels, Stories, Shorts usw. passt |
| | `prepare_video` | Wandelt in 9:16, 1:1, 4:5 oder 16:9 um (zuschneiden oder mit unscharfem Hintergrund), kürzt, normalisiert den Ton und brennt Untertitel ein |
| | `generate_subtitles` | Erzeugt SRT-Untertitel aus der Tonspur (Whisper-kompatible API) |
| | `write_subtitles` | Speichert korrigierte oder übersetzte Untertitel |
| KI-Video | `create_faceless_video` | Erstellt ein komplettes Faceless-Video: Skript in Szenen, KI-Stimme, Stockvideos, Untertitel und Musik (nur mit eigenem Key sichtbar) |
| | `generate_video` | Erzeugt einen KI-Clip aus einer Beschreibung (nur mit eigenem API-Key sichtbar) |
| | `video_job_status` | Status von KI- und Faceless-Videos |

**Ziele (`targets`):** `instagram_reel`, `instagram_story`, `instagram_image`, `facebook_reel`, `facebook_story`, `facebook_photo`, `youtube_short`, `youtube_video`, `tiktok_video`, `linkedin_video`, `linkedin_image`

<p align="center"><img src="docs/images/4-statistiken.png" width="760" alt="Mockup: Statistiken und beste Posting-Zeiten"></p>

<p align="center"><img src="docs/images/5-kommentare.png" width="760" alt="Mockup: Kommentare beantworten"></p>

<p align="center"><img src="docs/images/6-video-aufbereiten.png" width="760" alt="Mockup: Video aufbereiten und KI-Video"></p>

<p align="center"><img src="docs/images/7-faceless-video.png" width="760" alt="Mockup: Faceless-Video erstellen"></p>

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
| **TikTok** | Eigene App auf developers.tiktok.com mit «Content Posting API» | **Ohne App-Audit durch TikTok sind nur private Posts (`SELF_ONLY`) möglich.** Für öffentliche Posts musst du ein Audit beantragen. Max. 6 Anfragen/min pro Nutzer |
| **LinkedIn** | Eigene App auf linkedin.com/developers mit «Share on LinkedIn» | Posts auf dem eigenen Profil. Für Unternehmensseiten braucht es die «Community Management API» (Freigabe durch LinkedIn). Token gilt 60 Tage |

Kommentare: Instagram, Facebook und YouTube. TikTok und LinkedIn bieten normalen Apps keine Kommentarverwaltung an. Statistiken: Instagram, Facebook, YouTube und TikTok.

Quellen: [TikTok Content Posting API](https://developers.tiktok.com/doc/content-posting-api-reference-direct-post), [LinkedIn Posts API](https://learn.microsoft.com/linkedin/marketing/community-management/shares/posts-api), [Instagram Content Publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/), [Facebook Reels Publishing](https://developers.facebook.com/docs/video-api/guides/reels-publishing), [Facebook Page Stories](https://developers.facebook.com/docs/page-stories-api), [YouTube videos.insert](https://developers.google.com/youtube/v3/docs/videos/insert), [YouTube Quota](https://developers.google.com/youtube/v3/determine_quota_cost)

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
   - für Statistiken: `instagram_manage_insights`, `read_insights`
   - für Kommentare: `instagram_manage_comments`, `pages_manage_engagement`, `pages_read_user_content`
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
   Das Skript fragt auch die Berechtigung zum Lesen und Beantworten von Kommentaren an (`youtube.force-ssl`). Wenn du schon einen älteren Refresh-Token hast, führe es für die Kommentarfunktion einfach noch einmal aus.

## 2b. TikTok einrichten (optional)

1. Auf [developers.tiktok.com](https://developers.tiktok.com/) eine App anlegen und die Produkte **Login Kit** und **Content Posting API** hinzufügen (Direct Post aktivieren).
2. Scopes: `user.info.basic`, `video.publish`, `video.list`.
3. Als Redirect-URI `https://<dein-server>/oauth/tiktok/callback` eintragen.
4. `TIKTOK_CLIENT_KEY` und `TIKTOK_CLIENT_SECRET` in die `.env` eintragen und den Server deployen.
5. Im Browser `https://<dein-server>/oauth/tiktok/start?key=<MCP_AUTH_TOKEN>` öffnen und dich anmelden. Der Token wird in `DATA_DIR/tokens.json` gespeichert und automatisch erneuert.

> ⚠️ Solange TikTok deine App nicht geprüft hat (Audit), sind Posts nur für dich sichtbar (`SELF_ONLY`). Das ist eine Vorgabe von TikTok.

## 2c. LinkedIn einrichten (optional)

1. Auf [linkedin.com/developers](https://www.linkedin.com/developers/apps) eine App anlegen. Dafür ist eine LinkedIn-Unternehmensseite nötig, eine eigene reicht.
2. Unter «Products» **Share on LinkedIn** und **Sign In with LinkedIn using OpenID Connect** hinzufügen.
3. Unter «Auth» als Redirect-URL `https://<dein-server>/oauth/linkedin/callback` eintragen.
4. `LINKEDIN_CLIENT_ID` und `LINKEDIN_CLIENT_SECRET` in die `.env` eintragen und deployen.
5. `https://<dein-server>/oauth/linkedin/start?key=<MCP_AUTH_TOKEN>` öffnen und anmelden. Der Token gilt 60 Tage, danach diesen Schritt wiederholen.

Für eine **Unternehmensseite** brauchst du die «Community Management API» (Antrag bei LinkedIn) und setzt `LINKEDIN_AUTHOR_URN=urn:li:organization:<ID>`.

## 2d. Untertitel und KI-Videos (optional, eigene API-Schlüssel)

**Videoaufbereitung** (`inspect_media`, `prepare_video`) braucht nur **ffmpeg**. Im Docker-Image ist es schon enthalten. Lokal installierst du es unter macOS mit `brew install ffmpeg`.

**Untertitel** (`generate_subtitles`) nutzen eine OpenAI-kompatible Transkriptions-API mit **deinem eigenen Schlüssel**:
- OpenAI: `TRANSCRIBE_API_KEY=sk-…`, Modell `whisper-1`
- Groq (günstig und schnell): `TRANSCRIBE_API_BASE=https://api.groq.com/openai/v1`, `TRANSCRIBE_MODEL=whisper-large-v3-turbo`

**KI-Videos** (`generate_video`) laufen über die Google Gemini API (Modell Gemini Omni Flash, Nachfolger von Veo) mit **deinem eigenen Schlüssel** aus [Google AI Studio](https://aistudio.google.com/apikey).
- **Ohne `GEMINI_API_KEY` ist das Tool ausgeschaltet** und für Claude unsichtbar.
- **Kosten:** Es gibt keine Gratis-Stufe. Laut [Preisliste](https://aistudio.google.com/docs/pricing) kostet es ca. 0.02 USD pro Sekunde bei 360p, ca. 0.07 USD bei 720p und ca. 0.10 USD bei 1080p. Ein 10-Sekunden-Clip in 720p kostet also etwa 0.70 USD. Abgerechnet wird über dein Google-Konto. Claude fragt vor jeder Erzeugung nach.
- Clips sind etwa 3–10 Sekunden lang, im Format 9:16 oder 16:9, optional mit Startbild.
- Kennzeichne KI-Videos beim Posten mit `ai_generated: true`.

### Faceless-Videos (wie Reelsta, aber mit eigenen Keys)

`create_faceless_video` baut ein komplettes Kurzvideo im Format 9:16, ohne dass du vor die Kamera musst:

1. Claude schreibt das Skript als **Szenen** (je 1–2 Sätze).
2. Eine **KI-Stimme** spricht jede Szene (OpenAI-kompatible Sprachausgabe, Standardstimme `marin`, Sprechstil einstellbar).
3. Pro Szene kommt ein **Bild oder Clip** dazu: ein passendes Stockvideo von **Pexels** (Suchbegriffe), eine eigene Datei (`media://…`) oder ein **KI-Clip** (`ai: <Beschreibung>`, braucht `GEMINI_API_KEY`).
4. ffmpeg schneidet alles zusammen, mit grossen **eingebrannten Untertiteln** und optional **Hintergrundmusik** (eigene, lizenzfreie Datei).

Benötigte Schlüssel (jeweils deine eigenen):
- `TTS_API_KEY`: OpenAI-API-Key für die Stimme. Ohne Key ist das Tool ausgeschaltet. Ist schon `TRANSCRIBE_API_KEY` gesetzt, wird dieser verwendet.
- `PEXELS_API_KEY`: kostenlos auf [pexels.com/api](https://www.pexels.com/api/). Nur nötig, wenn du Stockvideos nutzt.

**Kosten pro Video:** Die Stimme kostet bei `gpt-4o-mini-tts` laut [OpenAI](https://developers.openai.com/api/docs/models/gpt-4o-mini-tts) etwa 1–2 Rappen pro Minute Sprache. Pexels ist gratis. Nur `ai:`-Szenen kosten zusätzlich etwa 0.07 USD pro Sekunde. Zum Vergleich: Reelsta kostet 19–69 USD im Monat (etwa 1.15–1.50 USD pro Video) und hat keine API.

Hinweise: Nenne die Pexels-Urheber (stehen im Ergebnis unter `credits`) möglichst in der Caption. Laut den OpenAI-Richtlinien musst du kennzeichnen, dass die Stimme KI-generiert ist, zum Beispiel mit `ai_generated: true`. OpenAI markiert `gpt-4o-mini-tts` als veraltet. Über `TTS_MODEL` bzw. `TTS_API_BASE` kannst du ein anderes OpenAI-kompatibles Modell oder einen anderen Anbieter eintragen.

## 3. Konfiguration

```bash
cp .env.example .env
# Werte eintragen, MCP_AUTH_TOKEN erzeugen:
openssl rand -hex 32
```

Am einfachsten geht das mit dem Assistenten:

```bash
npm run setup    # fragt alle Werte Schritt für Schritt ab und erzeugt MCP_AUTH_TOKEN
npm run doctor   # zeigt, was eingerichtet ist und was noch fehlt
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
- «Welche meiner Reels liefen im letzten Monat am besten, und wann sollte ich posten?»
- «Zeig mir unbeantwortete Kommentare und schlag Antworten vor.»
- «Mach aus `media://interview.mp4` ein 9:16-Video mit Untertiteln, maximal 60 Sekunden, und poste es als TikTok und Short.»
- «Erzeuge ein 9:16-KI-Video: Drohnenflug über den Zürichsee bei Sonnenaufgang.»
- «Mach ein 30-Sekunden-Faceless-Video mit 5 überraschenden Fakten über die Schweiz und plane es morgen 18 Uhr auf TikTok, Reels und Shorts.»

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
  oauth.ts           Browser-Login für TikTok und LinkedIn
  scheduler.ts       Hintergrund-Veröffentlichung
  store.ts           Persistente Job-Queue (JSON)
  analytics.ts       Statistiken und beste Posting-Zeiten
  comments.ts        Kommentare lesen, beantworten, ausblenden
  mediatools.ts      ffmpeg-Aufbereitung und Untertitel
  videogen.ts        KI-Videos (Gemini) und Hintergrund-Jobs
  faceless.ts        Faceless-Videos (Stimme, Stockvideos, Untertitel, Musik)
  platforms/         Instagram, Facebook, YouTube, TikTok, LinkedIn
scripts/             Setup-Assistent und Token-Helfer
CLAUDE.md            Einrichtungsanleitung für Claude
```

## Sicherheit

- Der HTTP-Endpoint verlangt immer `MCP_AUTH_TOKEN` (Bearer-Header oder als letzter Pfadteil).
- Tokens nur als Umgebungsvariablen/Secrets setzen, nie ins Repo.
- Dateien unter `/media/` sind öffentlich lesbar, weil Instagram und Facebook sie herunterladen müssen. Lade dort nur Inhalte hoch, die ohnehin veröffentlicht werden sollen.
- `publish_now`, `reply_to_comment`, `hide_comment`, `generate_video` und `create_faceless_video` wirken nach aussen bzw. kosten Geld. Claude wird angewiesen, vorher nachzufragen.
- OAuth-Tokens von TikTok und LinkedIn liegen in `DATA_DIR/tokens.json` (Dateirechte 600). Halte das Volume privat.
- Jede Person nutzt ihre eigenen Apps und API-Schlüssel. Im Repo liegen keine Schlüssel.

## Fehlerbehebung

| Problem | Lösung |
|---|---|
| `Instagram-Container … ERROR` | Videoformat prüfen (MP4/H.264, 9:16, Länge), URL muss direkt die Datei liefern (kein HTML-Viewer wie Google Drive) |
| `(#10) Application does not have permission` | Fehlende Berechtigung beim Token, z.B. `instagram_content_publish`; Token neu erzeugen |
| `Error validating access token` | Token abgelaufen bzw. Passwort geändert → `npm run auth:meta` erneut ausführen |
| YouTube `invalid_grant` | Refresh-Token abgelaufen (App im Status «Testing»?) → `npm run auth:youtube` |
| TikTok `unaudited_client_can_only_post_to_private_accounts` | App ist nicht geprüft → `tiktok_privacy: SELF_ONLY` verwenden oder Audit beantragen |
| LinkedIn `401` / Token abgelaufen | `/oauth/linkedin/start?key=…` erneut öffnen (Token gilt 60 Tage) |
| Kommentare/Statistiken: `(#10)` oder `(#200)` | Berechtigungen für Insights/Kommentare fehlen → Token mit den zusätzlichen Berechtigungen neu erzeugen |
| `ffmpeg konnte nicht gestartet werden` | ffmpeg installieren oder `FFMPEG_PATH` setzen |
| YouTube `quotaExceeded` | Tageskontingent erschöpft, morgen erneut versuchen oder Erhöhung beantragen |

## Lizenz

MIT
