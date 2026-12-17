// Cloudflare Worker: serves the MM-Terminal dashboard (static assets) and /feed/<FILE>.json,
// the latest data-engine output from this repo's `feed` branch (written by the mm-engine GitHub Action).
// Vars: FEED_REPO (set in wrangler.jsonc). Optional secret GITHUB_TOKEN (read-only) lifts GitHub's anonymous rate limit.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/feed/")) {
      const file = url.pathname.slice(6);
      if (!/^[A-Za-z0-9._-]+\.json$/.test(file)) return new Response("bad path", { status: 400 });
      const hdr = { "content-type": "application/json", "cache-control": "public, max-age=20", "access-control-allow-origin": "*" };
      const api = await fetch(`https://api.github.com/repos/${env.FEED_REPO}/contents/feed/${file}?ref=feed`, {
        headers: { Accept: "application/vnd.github.raw", "User-Agent": "mm-terminal", ...(env.GITHUB_TOKEN ? { Authorization: "Bearer " + env.GITHUB_TOKEN } : {}) },
        cf: { cacheTtl: 20, cacheEverything: true } });
      if (api.ok) return new Response(api.body, { status: 200, headers: hdr });
      const raw = await fetch(`https://raw.githubusercontent.com/${env.FEED_REPO}/feed/feed/${file}`, { cf: { cacheTtl: 20 } });
      if (raw.ok) return new Response(raw.body, { status: 200, headers: hdr });
      return new Response(JSON.stringify({ error: `feed not available yet (GitHub ${api.status}/${raw.status}) — run the mm-engine workflow once` }), { status: 503, headers: hdr });
    }
    return env.ASSETS.fetch(request);
  },
};
