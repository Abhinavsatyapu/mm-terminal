// Runs engine cycles during the US session and publishes ./out to the `feed` branch (single force-pushed
// commit, so the repo never grows). ML history + state are committed to the default branch every ~30 min.
"use strict";
const { execSync } = require("child_process");
const { cycle } = require("./run");
const { nyParts } = require("./vendor/simbroker");
const MAX_MS = (+process.env.MAX_MINUTES || 340) * 60e3, GAP = (+process.env.GAP_SECONDS || 90) * 1000, t0 = Date.now();
const sh = c => execSync(c, { stdio: "inherit", shell: "/bin/bash" });
const publish = () => sh(`cd out && rm -rf .git && git init -q -b feed && git add -A && git -c user.name=mm-engine -c user.email=mm-engine@users.noreply.github.com commit -qm "feed $(date -u +%FT%TZ)" && git push -qf "https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY.git" feed`);
const saveHistory = () => { try { sh(`git add history state && (git diff --cached --quiet || (git -c user.name=mm-engine -c user.email=mm-engine@users.noreply.github.com commit -qm "engine history $(date -u +%FT%TZ)" && git pull -q --rebase && git push -q))`); } catch (e) { console.error("history push failed", e.message); } };
(async () => {
  let lastHist = 0;
  for (;;) {
    const n = nyParts(Date.now()), live = n.trading && n.mins >= 540 && n.mins <= 965;
    const started = Date.now();
    try { await cycle(); publish(); } catch (e) { console.error("cycle failed", e.message); }
    if (Date.now() - lastHist > 30 * 60e3) { saveHistory(); lastHist = Date.now(); }
    if (process.env.ONCE === "1" || !live && Date.now() - t0 > 60e3 || Date.now() - t0 > MAX_MS || (n.trading && n.mins > 965)) break;
    await new Promise(r => setTimeout(r, Math.max(5e3, GAP - (Date.now() - started))));
  }
  saveHistory();
})();
