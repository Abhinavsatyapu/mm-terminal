// Runs engine cycles and publishes ./out to the `feed` branch (one force-pushed commit — the repo never grows).
// GitHub's cron is often hours late, so each run re-dispatches itself when it ends (weekdays), keeping the feed continuous.
"use strict";
const { execSync } = require("child_process");
const { cycle } = require("./run");
const { nyParts } = require("./vendor/simbroker");
const MAX_MS = (+process.env.MAX_MINUTES || 330) * 60e3, t0 = Date.now();
const sh = c => execSync(c, { stdio: "inherit", shell: "/bin/bash" });
const publish = () => sh(`cd out && rm -rf .git && git init -q -b feed && git add -A && git -c user.name=mm-engine -c user.email=mm-engine@users.noreply.github.com commit -qm "feed $(date -u +%FT%TZ)" && git push -qf "https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY.git" feed`);
const saveHistory = () => { try { sh(`git config user.name mm-engine && git config user.email mm-engine@users.noreply.github.com && git add history state && (git diff --cached --quiet || (git -c user.name=mm-engine -c user.email=mm-engine@users.noreply.github.com commit -qm "engine history $(date -u +%FT%TZ)" && git pull -q --rebase -X theirs && git push -q))`); } catch (e) { console.error("history push failed", e.message); try { sh("git rebase --abort 2>/dev/null || true"); } catch { } } };
async function redispatch() { // workflow_dispatch from GITHUB_TOKEN is allowed to start a new run
  const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/actions/workflows/engine.yml/dispatches`, { method: "POST",
    headers: { Authorization: "Bearer " + process.env.GITHUB_TOKEN, Accept: "application/vnd.github+json", "User-Agent": "mm-engine" }, body: JSON.stringify({ ref: process.env.GITHUB_REF_NAME || "main" }) });
  console.log("re-dispatch", r.status);
}
(async () => {
  let lastHist = 0;
  for (;;) {
    const n = nyParts(Date.now()), rth = n.trading && n.mins >= 540 && n.mins <= 965; const started = Date.now();
    try { const ix = await cycle(); publish(); if (ix && ix.outlookFroze) { saveHistory(); lastHist = Date.now(); } } catch (e) { console.error("cycle failed", e.message); }
    if (Date.now() - lastHist > 30 * 60e3) { saveHistory(); lastHist = Date.now(); }
    if (process.env.ONCE === "1" || Date.now() - t0 > MAX_MS) break;
    try { const head = execSync(`git ls-remote https://github.com/${process.env.GITHUB_REPOSITORY}.git refs/heads/main`).toString().split(/\s/)[0]; if (head && process.env.GITHUB_SHA && head !== process.env.GITHUB_SHA && /^(engine\/|\.github\/workflows\/)/m.test(execSync(`git fetch -q --depth 2 origin main && git diff --name-only ${process.env.GITHUB_SHA} FETCH_HEAD || true`).toString())) { console.log("newer engine code on main — handing over"); break; } } catch { }
    const gap = rth ? 45e3 : n.trading ? 5 * 60e3 : 15 * 60e3; // RTH ≈ every 1–2 min incl. cycle time; pre/after-hours 5 min; nights 15 min
    await new Promise(r => setTimeout(r, Math.max(5e3, gap - (Date.now() - started))));
  }
  saveHistory();
  const d = new Date(), dow = d.getUTCDay(); // keep running Mon–Fri (UTC Sat 00:00 → stop; Monday cron restarts the chain)
  if (process.env.ONCE !== "1" && dow >= 1 && dow <= 5) await redispatch().catch(e => console.error("re-dispatch failed", e.message));
})();
