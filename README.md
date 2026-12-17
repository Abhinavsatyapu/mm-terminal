# MM-Terminal — US stocks AI market making, inventory & options hedging

* `cloudflare/` — Cloudflare Worker (`worker.js`) serving the dashboard (`public/index.html`) and the engine feed at `/feed/*.json`; config in `wrangler.jsonc`.
* `engine/` — data engine (GitHub Actions): Nasdaq option book → Yahoo/Cboe fallbacks (same code as the QuantSignal portal),
  GEX score (net/gross dealer $Γ), MAP gamma terrain (walls, flip, pinned/amplified), GAI ignitions, same-slot RVOL, signed tape, VWAP,
  optional Unusual Whales flow alerts. Publishes to branch `feed` (one force-pushed commit — the repo does not grow) and logs
  15-minute feature rows to `history/` for future ML training.
* `src/` — terminal source (`core.js` = quant/ML engine, tested by `node test/core.test.js`); `python3 build.py` rebuilds `cloudflare/index.html`.

## Setup (once)
1. Push this folder to a **public** GitHub repo (public = free Actions minutes for the market-hours loop).
2. GitHub → Actions → enable workflows → **mm-engine** → *Run workflow* (once = 1). This creates the `feed` branch.
   Optional: repo Settings → Secrets → Actions → `UW_API_KEY` for Unusual Whales flow alerts.
3. Cloudflare → Workers & Pages → Create application → **From Git repository → Connect GitHub** → pick this repo → keep the defaults (deploy command `npx wrangler deploy`) → Deploy.
   Optional: Worker → Settings → Variables and Secrets → secret `GITHUB_TOKEN` (fine-grained, read-only *Contents* on this repo) to avoid GitHub's 60 req/h anonymous limit.
4. Open `https://mm-terminal.<your-subdomain>.workers.dev` — the terminal reads `/feed` from the same site automatically.

Engine schedule: two loops cover the US session (EST and EDT), refresh ≈ every 90 s + the time to poll all tickers; tickers in `engine/tickers.txt`.
Paper/analytics only — no live orders anywhere.
