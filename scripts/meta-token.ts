/**
 * Meta token helper.
 *
 * Exchanges a short-lived Facebook *user* token (from the Graph API Explorer)
 * for a long-lived one and prints, for every Page you manage, a Page access
 * token (derived from a long-lived user token, it does not expire) plus the
 * linked Instagram Business/Creator account id.
 *
 * Usage:
 *   META_APP_ID=... META_APP_SECRET=... npm run auth:meta -- <SHORT_LIVED_USER_TOKEN>
 */
const version = process.env.META_GRAPH_VERSION ?? "v27.0";
const appId = process.env.META_APP_ID;
const appSecret = process.env.META_APP_SECRET;
const shortToken = process.argv[2];

if (!appId || !appSecret || !shortToken) {
  console.error("Usage: META_APP_ID=... META_APP_SECRET=... npm run auth:meta -- <SHORT_LIVED_USER_TOKEN>");
  process.exit(1);
}

async function get(path: string, params: Record<string, string>) {
  const url = new URL(`https://graph.facebook.com/${version}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url);
  const json: any = await res.json();
  if (!res.ok || json.error) throw new Error(JSON.stringify(json.error ?? json));
  return json;
}

const long = await get("oauth/access_token", {
  grant_type: "fb_exchange_token",
  client_id: appId,
  client_secret: appSecret,
  fb_exchange_token: shortToken,
});
console.log("\nLangfristiger User-Token erhalten (ca. 60 Tage gültig).\n");

const pages = await get("me/accounts", {
  access_token: long.access_token,
  fields: "id,name,access_token,instagram_business_account{id,username}",
});

if (!pages.data?.length) {
  console.log("Keine Facebook-Seiten gefunden. Hast du beim Login die Seite ausgewählt und pages_show_list erteilt?");
}
for (const p of pages.data ?? []) {
  console.log(`=== Seite: ${p.name} ===`);
  console.log(`FACEBOOK_PAGE_ID=${p.id}`);
  console.log(`FACEBOOK_PAGE_ACCESS_TOKEN=${p.access_token}`);
  if (p.instagram_business_account) {
    console.log(`# Instagram: @${p.instagram_business_account.username}`);
    console.log(`INSTAGRAM_USER_ID=${p.instagram_business_account.id}`);
    console.log(`INSTAGRAM_ACCESS_TOKEN=${p.access_token}`);
    console.log(`INSTAGRAM_GRAPH_HOST=graph.facebook.com`);
  } else {
    console.log("# Kein Instagram-Business/Creator-Konto mit dieser Seite verknüpft.");
  }
  console.log("");
}
console.log("Diese Werte in deine .env (bzw. die Secrets deines Hosters) kopieren – niemals committen!");
