# MM-Terminal — US stocks AI market making, inventory & options hedging

* `cloudflare/` — the dashboard (single `index.html`) + a Pages Function that serves the engine feed at `/feed/*.json`.
* `engine/` — data engine (GitHub Actions): Nasdaq option book → Yahoo/Cboe fallbacks (same code as the QuantSignal portal),
  GEX score (net/gross dealer $Γ), MAP gamma terrain (walls, flip, pinned/amplified), GAI ignitions, same-slot RVOL, signed tape, VWAP,
  optional Unusual Whales flow alerts. Publishes to branch `feed` (one force-pushed commit — the repo does not grow) and logs
  15-minute feature rows to `history/` for future ML training.
* `src/` — terminal source (`core.js` = quant/ML engine, tested by `node test/core.test.js`); `python3 build.py` rebuilds `cloudflare/index.html`.

## Setup (once)
1. Push this folder to a **public** GitHub repo (public = free Actions minutes for the market-hours loop).
2. GitHub → Actions → enable workflows → **mm-engine** → *Run workflow* (once = 1). This creates the `feed` branch.
   Optional: repo Settings → Secrets → Actions → `UW_API_KEY` for Unusual Whales flow alerts.
3. Cloudflare → Workers & Pages → Create → Pages → **Connect to Git** → this repo. Build command: *(none)*. Output directory: `cloudflare`.
   Environment variables: `FEED_REPO` = `owner/repo`; `GITHUB_TOKEN` = fine-grained token with read-only *Contents* on this repo (recommended).
4. Open `https://<project>.pages.dev` — the terminal reads `/feed` from the same site automatically.

Engine schedule: two loops cover the US session (EST and EDT), refresh ≈ every 90 s + the time to poll all tickers; tickers in `engine/tickers.txt`.
Paper/analytics only — no live orders anywhere.
