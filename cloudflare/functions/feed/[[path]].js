// Cloudflare Pages Function: /feed/<FILE>.json -> latest engine output on the repo's `feed` branch.
// Env vars (Pages > Settings > Variables): FEED_REPO = "owner/repo" (required), GITHUB_TOKEN = read-only token (recommended, avoids GitHub's 60 req/h anonymous limit).
export async function onRequest({ params, env }) {
  const file = (params.path || []).join("/");
  if (!/^[A-Za-z0-9._-]+\.json$/.test(file)) return new Response("bad path", { status: 400 });
  if (!env.FEED_REPO) return new Response(JSON.stringify({ error: "FEED_REPO not set in Cloudflare Pages settings" }), { status: 500, headers: { "content-type": "application/json" } });
  const hdr = { "content-type": "application/json", "cache-control": "public, max-age=20", "access-control-allow-origin": "*" };
  const api = await fetch(`https://api.github.com/repos/${env.FEED_REPO}/contents/feed/${file}?ref=feed`, {
    headers: { Accept: "application/vnd.github.raw", "User-Agent": "mm-terminal", ...(env.GITHUB_TOKEN ? { Authorization: "Bearer " + env.GITHUB_TOKEN } : {}) }, cf: { cacheTtl: 20, cacheEverything: true } });
  if (api.ok) return new Response(api.body, { status: 200, headers: hdr });
  const raw = await fetch(`https://raw.githubusercontent.com/${env.FEED_REPO}/feed/feed/${file}`, { cf: { cacheTtl: 20 } }); // fallback (GitHub CDN may lag ~5 min)
  return new Response(raw.body, { status: raw.status, headers: hdr });
}
