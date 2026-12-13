/**
 * Interactive setup wizard: creates/updates .env step by step.
 *
 *   npm run setup            interactive
 *   npm run setup -- --check only show what is configured / missing
 *
 * Every user enters THEIR OWN credentials and API keys. Nothing is shared.
 */
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import readline from "node:readline/promises";

const ENV_FILE = ".env";
const checkOnly = process.argv.includes("--check");

function readEnv(): Map<string, string> {
  const m = new Map<string, string>();
  const src = fs.existsSync(ENV_FILE) ? ENV_FILE : ".env.example";
  for (const line of fs.readFileSync(src, "utf8").split("\n")) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match) m.set(match[1], match[2]);
  }
  return m;
}

function writeEnv(values: Map<string, string>) {
  const template = fs.readFileSync(".env.example", "utf8").split("\n");
  const seen = new Set<string>();
  const out = template.map((line) => {
    const match = line.match(/^([A-Z0-9_]+)=/);
    if (!match) return line;
    seen.add(match[1]);
    return `${match[1]}=${values.get(match[1]) ?? ""}`;
  });
  for (const [k, v] of values) if (!seen.has(k)) out.push(`${k}=${v}`);
  fs.writeFileSync(ENV_FILE, out.join("\n"), { mode: 0o600 });
}

const SECTIONS: { name: string; keys: string[]; optional?: boolean; help: string }[] = [
  { name: "Server", keys: ["MCP_AUTH_TOKEN", "PUBLIC_BASE_URL", "DEFAULT_TIMEZONE"], help: "README → Abschnitt 3/4" },
  { name: "Instagram", keys: ["INSTAGRAM_USER_ID", "INSTAGRAM_ACCESS_TOKEN"], optional: true, help: "README → 1. Meta-App (npm run auth:meta)" },
  { name: "Facebook", keys: ["FACEBOOK_PAGE_ID", "FACEBOOK_PAGE_ACCESS_TOKEN"], optional: true, help: "README → 1. Meta-App (npm run auth:meta)" },
  { name: "YouTube", keys: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REFRESH_TOKEN"], optional: true, help: "README → 2. YouTube (npm run auth:youtube)" },
  { name: "TikTok", keys: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"], optional: true, help: "README → TikTok; danach /oauth/tiktok/start öffnen" },
  { name: "LinkedIn", keys: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"], optional: true, help: "README → LinkedIn; danach /oauth/linkedin/start öffnen" },
  { name: "Untertitel (Transkription)", keys: ["TRANSCRIBE_API_KEY"], optional: true, help: "eigener OpenAI- oder Groq-API-Key" },
  { name: "KI-Video", keys: ["GEMINI_API_KEY"], optional: true, help: "eigener Google-AI-Studio-API-Key (kostenpflichtig)" },
  { name: "Faceless-Videos", keys: ["TTS_API_KEY", "PEXELS_API_KEY"], optional: true, help: "eigener OpenAI-Key (Stimme) + kostenloser Pexels-Key (Stockvideos)" },
];

const SECRET = /TOKEN|SECRET|KEY/;
const show = (k: string, v: string) => (v ? (SECRET.test(k) ? `${v.slice(0, 4)}…(${v.length} Zeichen)` : v) : "—");

function ffmpegOk(): boolean {
  try {
    execFileSync(process.env.FFMPEG_PATH ?? "ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function report(env: Map<string, string>) {
  console.log("\nKonfiguration:");
  for (const s of SECTIONS) {
    const missing = s.keys.filter((k) => !env.get(k));
    const state = missing.length === 0 ? "✓ eingerichtet" : missing.length === s.keys.length ? "○ nicht eingerichtet" : `⚠️ unvollständig (fehlt: ${missing.join(", ")})`;
    console.log(`  ${s.name.padEnd(28)} ${state}`);
  }
  console.log(`  ${"ffmpeg (Videoaufbereitung)".padEnd(28)} ${ffmpegOk() ? "✓ gefunden" : "○ nicht installiert"}`);
}

const env = readEnv();
if (checkOnly) {
  report(env);
  process.exit(0);
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
console.log("social-scheduler-mcp – Einrichtung\nEnter übernimmt den aktuellen Wert, '-' löscht ihn.\n");

if (!env.get("MCP_AUTH_TOKEN")) {
  env.set("MCP_AUTH_TOKEN", randomBytes(32).toString("hex"));
  console.log("✓ MCP_AUTH_TOKEN wurde zufällig erzeugt.");
}
if (!env.get("DEFAULT_TIMEZONE")) env.set("DEFAULT_TIMEZONE", "Europe/Zurich");

for (const s of SECTIONS) {
  if (s.optional) {
    const configured = s.keys.every((k) => env.get(k));
    const a = (await rl.question(`\n${s.name} ${configured ? "(bereits eingerichtet) bearbeiten" : "einrichten"}? [j/N] `)).trim().toLowerCase();
    if (a !== "j" && a !== "y") continue;
    console.log(`  Hilfe: ${s.help}`);
  } else {
    console.log(`\n${s.name}  (Hilfe: ${s.help})`);
  }
  for (const k of s.keys) {
    const cur = env.get(k) ?? "";
    const v = (await rl.question(`  ${k} [${show(k, cur)}]: `)).trim();
    if (v === "-") env.set(k, "");
    else if (v) env.set(k, v);
  }
}
rl.close();
writeEnv(env);
console.log(`\n✓ ${ENV_FILE} gespeichert (nicht committen – steht in .gitignore).`);
report(env);
if (env.get("PUBLIC_BASE_URL")) {
  console.log(`\nConnector-URL für Claude:\n  ${env.get("PUBLIC_BASE_URL")}/mcp/${env.get("MCP_AUTH_TOKEN")}`);
}
