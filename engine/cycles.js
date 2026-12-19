// Swing cycles (pop-up / push-down legs), grid-profit ML and market regime & breadth.
// Everything is computed from the same free data the engine already pulls (Yahoo 5-min bars, option chains,
// Hyperliquid-independent), validated out-of-sample, and published as feed/cycles.json, feed/gridml.json, feed/market.json.
"use strict";
const fs = require("fs"), path = require("path");
const Q = require("../src/core.js");
const r4 = x => x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4;
const fin = Number.isFinite;
const q = (arr, p) => arr.length ? Q.quantileSorted([...arr].sort((a, b) => a - b), p) : null;

/* ---------------- sessions & zigzag ---------------- */
function sessions(b5) { const m = new Map(); for (const b of b5) { if (!(b.mins >= 570 && b.mins < 960) || !(b.close > 0)) continue; if (!m.has(b.day)) m.set(b.day, []); m.get(b.day).push(b); }
  for (const a of m.values()) a.sort((x, y) => x.mins - y.mins); return [...m.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1); }
const dayRange = bars => { const hi = Math.max(...bars.map(b => b.high)), lo = Math.min(...bars.map(b => b.low)); return (hi / lo - 1); };

// Volatility-scaled zigzag inside one session: a leg ends when price reverses by theta from its extreme.
function zigzag(bars, theta) {
  const piv = []; if (!bars.length) return { piv, dir: 0, ext: null };
  let dir = 0, hi = bars[0].high, hiI = 0, lo = bars[0].low, loI = 0;
  piv.push({ i: 0, px: bars[0].open, mins: bars[0].mins, start: true });
  for (let i = 0; i < bars.length; i++) { const b = bars[i];
    if (dir >= 0 && b.high > hi) { hi = b.high; hiI = i; } if (dir <= 0 && b.low < lo) { lo = b.low; loI = i; }
    if (dir === 0) { if (hi / bars[0].open - 1 >= theta && hiI >= loI) { dir = 1; } else if (1 - lo / bars[0].open >= theta && loI >= hiI) { dir = -1; } if (dir === 1) { lo = Infinity; } if (dir === -1) { hi = -Infinity; } continue; }
    if (dir === 1 && b.low <= hi * (1 - theta)) { piv.push({ i: hiI, px: hi, mins: bars[hiI].mins, type: "H" }); dir = -1; lo = b.low; loI = i; hi = -Infinity; }
    else if (dir === -1 && b.high >= lo * (1 + theta)) { piv.push({ i: loI, px: lo, mins: bars[loI].mins, type: "L" }); dir = 1; hi = b.high; hiI = i; lo = Infinity; }
  }
  const ext = dir === 1 ? { i: hiI, px: hi, mins: bars[hiI].mins } : dir === -1 ? { i: loI, px: lo, mins: bars[loI].mins } : null;
  return { piv, dir, ext };
}
function legsOf(bars, z) { // completed legs between confirmed pivots (the first leg starts at the open)
  const L = [];
  for (let k = 1; k < z.piv.length; k++) { const a = z.piv[k - 1], b = z.piv[k]; const seg = bars.slice(a.i, b.i + 1); if (!seg.length) continue;
    const v = seg.reduce((s, x) => s + x.volume, 0), sv = seg.reduce((s, x) => s + Math.sign(x.close - x.open) * x.volume, 0);
    L.push({ dir: b.px > a.px ? 1 : -1, amp: Math.abs(b.px / a.px - 1), bars: Math.max(1, b.i - a.i), from: a.px, to: b.px, m0: a.mins, m1: b.mins, vol: v, sig: v ? sv / v : 0, first: !!a.start }); }
  for (let k = 1; k < L.length; k++) L[k].retr = L[k].amp / L[k - 1].amp;
  return L;
}
function thetaFor(prior) { const rng = prior.slice(-20).map(([, b]) => dayRange(b)).filter(fin); const m = q(rng, 0.5) || 0.02; return Math.min(0.03, Math.max(0.0012, m * 0.25)); }

/* ---------------- per-ticker cycle profile, live phase, validation ---------------- */
function profileOf(legSets) { // legSets = [[day, legs]]
  const all = legSets.flatMap(([, L]) => L.filter(l => !l.first)); const up = all.filter(l => l.dir > 0).map(l => l.amp), dn = all.filter(l => l.dir < 0).map(l => l.amp);
  const st = a => ({ n: a.length, p50: r4(q(a, 0.5)), p80: r4(q(a, 0.8)), p90: r4(q(a, 0.9)) });
  return { up: st(up), dn: st(dn), all: st(all.map(l => l.amp)), durMin: r4((q(all.map(l => l.bars), 0.5) || 0) * 5), retr: r4(q(all.filter(l => l.retr != null).map(l => l.retr), 0.5)) };
}
function analyseTicker(t, b5, today) {
  const S = sessions(b5); const prior = S.filter(([d]) => d < today), cur = S.find(([d]) => d === today);
  if (prior.length < 15) return null;
  const theta = thetaFor(prior);
  const legSets = prior.map(([d, bars]) => [d, legsOf(bars, zigzag(bars, theta)), bars]);
  const P = profileOf(legSets);
  const perDay = legSets.map(([d, L, bars]) => { const rng = dayRange(bars); const path = L.reduce((s, l) => s + l.amp, 0); return { n: L.length, osc: rng > 0 ? path / rng : 0 }; });
  const swingsDay = Q.mean(perDay.map(x => x.n)), osc = Q.mean(perDay.map(x => x.osc));
  // hour profile: legs that END in each hour
  const hours = [10, 11, 12, 13, 14, 15].map(h => { const lg = legSets.flatMap(([, L]) => L.filter(l => Math.floor(l.m1 / 60) === h || (h === 10 && l.m1 < 600))); return [h, r4(lg.length / legSets.length), r4(q(lg.map(l => l.amp), 0.5))]; });
  // out-of-sample exhaustion test: thresholds from the first 2/3 of days, measured on the last 1/3
  const cut = Math.floor(legSets.length * 2 / 3); const trP = profileOf(legSets.slice(0, cut)); const te = legSets.slice(cut).flatMap(([, L]) => L.filter(l => !l.first));
  const surv = (T, mult) => { const r = te.filter(l => l.amp >= T); return r.length >= 8 ? { n: r.length, endBefore: r4(r.filter(l => l.amp < T * mult).length / r.length) } : { n: r.length }; };
  const val = trP.all.p80 ? { atP80: surv(trP.all.p80, 1.5), atP50: surv(trP.all.p50, 1.5), p80: trP.all.p80, p50: trP.all.p50, nTest: te.length,
    retrHalf: (() => { const L = legSets.slice(cut).flatMap(([, L]) => L); let n = 0, h = 0; for (let k = 1; k < L.length; k++) if (!L[k].first && L[k - 1].amp >= trP.all.p80) { n++; if (L[k].retr >= 0.5) h++; } return n >= 8 ? { n, hit: r4(h / n) } : { n }; })() } : null;
  // grid suggestion from the swing profile
  const med = P.all.p50 || theta, step = Math.max(0.0005, med * 0.45), levels = Math.min(12, Math.max(2, Math.ceil((P.all.p90 || med * 2) / step)));
  const cross = Q.mean(legSets.map(([, L]) => L.reduce((s, l) => s + Math.floor(l.amp / step), 0)));
  const score = Math.round(Math.max(0, Math.min(100, (Math.min(swingsDay, 8) / 8) * 55 + (Math.min(osc, 5) / 5) * 45)));
  // live phase (today)
  let live = null, todayLegs = [], todayBars = [];
  if (cur && cur[1].length >= 2) { const bars = cur[1]; const z = zigzag(bars, theta); todayLegs = legsOf(bars, z).map(l => [l.m0, r4(l.from), l.m1, r4(l.to), l.dir]); todayBars = bars.map(b => [b.mins, r4(b.close)]);
    const last = z.piv[z.piv.length - 1], px = bars[bars.length - 1].close;
    if (z.dir && z.ext) { const ext = Math.abs(z.ext.px / last.px - 1), ref = z.dir > 0 ? P.up : P.dn; const arr = legSets.flatMap(([, L]) => L.filter(l => !l.first && l.dir === z.dir).map(l => l.amp)).sort((a, b) => a - b);
      const pct = arr.length ? arr.filter(a => a <= ext).length / arr.length : null; const pull = Math.abs(px / z.ext.px - 1);
      const stage = pct == null ? "—" : pct >= 0.9 ? "EXTREME" : pct >= 0.8 ? "EXHAUSTION" : pct >= 0.5 ? "MATURE" : "EARLY";
      live = { dir: z.dir, phase: z.dir > 0 ? "POP-UP" : "PUSH-DOWN", from: r4(last.px), fromMins: last.mins, ext: r4(z.ext.px), extMins: z.ext.mins, extPct: r4(ext * 100), pctile: r4(pct), stage, pull: r4(pull * 100), px: r4(px),
        confirmAt: r4(z.dir > 0 ? z.ext.px * (1 - theta) : z.ext.px * (1 + theta)), zone80: r4(ref.p80 ? last.px * (1 + z.dir * ref.p80) : null), zone90: r4(ref.p90 ? last.px * (1 + z.dir * ref.p90) : null),
        retrTarget: r4(P.retr ? z.ext.px * (1 - z.dir * Math.min(1.5, P.retr) * ext) : null), legsToday: todayLegs.length }; }
    else live = { dir: 0, phase: "NO LEG YET", px: r4(px), legsToday: 0, stage: "—" };
  }
  return { t, theta: r4(theta * 100), profile: { ...P, up: { ...P.up, p50: pc(P.up.p50), p80: pc(P.up.p80), p90: pc(P.up.p90) }, dn: { ...P.dn, p50: pc(P.dn.p50), p80: pc(P.dn.p80), p90: pc(P.dn.p90) }, all: { ...P.all, p50: pc(P.all.p50), p80: pc(P.all.p80), p90: pc(P.all.p90) } },
    swingsDay: r4(swingsDay), osc: r4(osc), score, hours, days: prior.length, val: val && { ...val, p80: pc(val.p80), p50: pc(val.p50) },
    grid: { step: r4(step * 100), target: r4(step * 100), levels, crossDay: r4(cross) }, live, todayLegs, todayBars, histUp: hist(legSets, 1), histDn: hist(legSets, -1) };
}
const pc = x => x == null ? null : r4(x * 100);
function hist(legSets, d) { const a = legSets.flatMap(([, L]) => L.filter(l => !l.first && l.dir === d).map(l => l.amp * 100)); if (a.length < 5) return null; const mx = q(a, 0.97); const nb = 12, w = mx / nb; const h = Array(nb).fill(0); for (const v of a) h[Math.min(nb - 1, Math.floor(v / w))]++; return { w: r4(w), h }; }

/* ---------------- grid-profit ML ---------------- */
const GF = ["tod", "retSoFar", "rangeSoFar", "er12", "er24", "rvRatio", "swingsSoFar", "legExt", "posRange", "vwapDist", "volRatio", "gap", "prevRange", "spyEr12", "spyRet", "breadthVwap", "vixLvl", "vixChg"];
const STARTS = [600, 630, 660, 690, 720, 750, 780, 810], H = 24, NLV = 4, COST = 0.00015;
function simGrid(bars, k, s) { // symmetric grid from close of bar k, 4 levels/side, round-trip = one step; fills on trade-through of the bar path
  const P0 = bars[k].close; let lv = 0, qn = 0, cash = 0, fills = 0; const L = j => P0 * (1 + j * s);
  const walk = px => { while (lv < NLV && px >= L(lv + 1)) { lv++; qn--; cash += L(lv) * (1 - COST); fills++; } while (lv > -NLV && px <= L(lv - 1)) { lv--; qn++; cash -= L(lv) * (1 + COST); fills++; } };
  const end = Math.min(bars.length - 1, k + H); for (let i = k + 1; i <= end; i++) { const b = bars[i]; if (b.close >= b.open) { walk(b.low); walk(b.high); } else { walk(b.high); walk(b.low); } walk(b.close); }
  const pnl = cash + qn * bars[end].close; return { bps: pnl / P0 * 1e4, fills, inv: qn };
}
function featsAt(bars, k, ctx) { // ctx: avgRange (fraction), avg5mStd, avg5mVol, prevClose, prevRange, theta, spyBars(Map mins→bar idx info), breadth(mins→frac), vix(mins→[lvl,chg])
  const P = bars[k].close, o = bars[0].open, seg = bars.slice(0, k + 1); const hi = Math.max(...seg.map(b => b.high)), lo = Math.min(...seg.map(b => b.low));
  const er = n => { if (k < n) return NaN; let d = 0; for (let i = k - n + 1; i <= k; i++) d += Math.abs(bars[i].close - bars[i - 1].close); return d > 0 ? Math.abs(bars[k].close - bars[k - n].close) / d : 0; };
  const rets = []; for (let i = Math.max(1, k - 11); i <= k; i++) rets.push(Math.log(bars[i].close / bars[i - 1].close)); const rv = Math.sqrt(Q.mean(rets.map(r => r * r)) || 0);
  let pv = 0, vv = 0; for (const b of seg) { const tp = (b.high + b.low + b.close) / 3; pv += tp * b.volume; vv += b.volume; } const vw = vv ? pv / vv : P;
  const z = zigzag(seg, ctx.theta); const lastP = z.piv[z.piv.length - 1]; const legExt = z.ext ? Math.abs(z.ext.px / lastP.px - 1) / ctx.theta * z.dir : 0;
  const v6 = bars.slice(Math.max(0, k - 5), k + 1).reduce((s, b) => s + b.volume, 0);
  const m = bars[k].mins, sp = ctx.spy?.get(m), vx = ctx.vix?.get(m);
  return [m, Math.log(P / o) / ctx.avgRange, (hi / lo - 1) / ctx.avgRange, er(12), er(24), ctx.avg5mStd > 0 ? rv / ctx.avg5mStd : NaN, z.piv.length - 1, legExt, hi > lo ? (P - lo) / (hi - lo) : 0.5,
    (P - vw) / (P * ctx.avgRange), ctx.avg5mVol > 0 ? v6 / (ctx.avg5mVol * 6) : NaN, ctx.prevClose ? Math.log(o / ctx.prevClose) / ctx.avgRange : NaN, ctx.prevRange != null ? ctx.prevRange / ctx.avgRange : NaN,
    sp ? sp[0] : NaN, sp ? sp[1] : NaN, ctx.breadth?.get(m) ?? NaN, vx ? vx[0] : NaN, vx ? vx[1] : NaN];
}
function dayCtx(prior, bars, theta) { const last10 = prior.slice(-10); const rngs = last10.map(([, b]) => dayRange(b)); const avgRange = Q.mean(rngs) || 0.02;
  const r5 = [], v5 = []; for (const [, b] of last10) for (let i = 1; i < b.length; i++) { r5.push(Math.log(b[i].close / b[i - 1].close)); v5.push(b[i].volume); }
  const pd = prior[prior.length - 1]?.[1]; return { avgRange, avg5mStd: Math.sqrt(Q.mean(r5.map(r => r * r)) || 0), avg5mVol: Q.mean(v5) || 0, prevClose: pd ? pd[pd.length - 1].close : null, prevRange: pd ? dayRange(pd) : null, theta, step: Math.max(0.0005, avgRange * 0.12) }; }
function spyMapFor(bars) { const m = new Map(); if (!bars) return m; const o = bars[0].open; for (let k = 0; k < bars.length; k++) { let d = 0, e = 0; if (k >= 12) { for (let i = k - 11; i <= k; i++) d += Math.abs(bars[i].close - bars[i - 1].close); e = d > 0 ? Math.abs(bars[k].close - bars[k - 12].close) / d : 0; } m.set(bars[k].mins, [e, Math.log(bars[k].close / o) * 100]); } return m; }
function breadthMaps(sessByT) { // day → (mins → fraction of tickers above their running VWAP)
  const out = new Map();
  for (const [, S] of sessByT) for (const [d, bars] of S) { if (!out.has(d)) out.set(d, new Map()); const M = out.get(d); let pv = 0, vv = 0;
    for (const b of bars) { const tp = (b.high + b.low + b.close) / 3; pv += tp * b.volume; vv += b.volume; const a = M.get(b.mins) || [0, 0]; a[1]++; if (vv && b.close > pv / vv) a[0]++; M.set(b.mins, a); } }
  for (const M of out.values()) for (const [m, a] of M) M.set(m, a[1] >= 10 ? a[0] / a[1] : NaN); return out;
}
function vixMaps(vixB5) { const out = new Map(); if (!vixB5) return out; for (const [d, bars] of sessions(vixB5)) { const M = new Map(), o = bars[0].open; for (const b of bars) M.set(b.mins, [b.close, (b.close / o - 1) * 100]); out.set(d, M); } return out; }
function trainGrid(B5, vixB5, today) {
  const sessByT = new Map(); for (const [t, b] of B5) if (b && b.length) sessByT.set(t, sessions(b));
  const spyS = new Map(sessByT.get("SPY") || []); const br = breadthMaps(sessByT), vx = vixMaps(vixB5);
  const X = [], Y = [], R = [], D = [];
  for (const [t, S] of sessByT) { const days = S.filter(([d]) => d < today);
    for (let di = 10; di < days.length; di++) { const [d, bars] = days[di]; if (bars.length < 70) continue; const prior = days.slice(Math.max(0, di - 20), di); const ctx = { ...dayCtx(prior, bars, thetaFor(prior)), spy: spyMapFor(spyS.get(d)), breadth: br.get(d), vix: vx.get(d) };
      for (const m of STARTS) { const k = bars.findIndex(b => b.mins === m); if (k < 6 || k + H >= bars.length) continue; const f = featsAt(bars, k, ctx); const g = simGrid(bars, k, ctx.step); X.push(f); Y.push(g.bps > 0 ? 1 : 0); R.push(g.bps); D.push(d); } } }
  if (X.length < 3000) return { error: "not enough intraday history (" + X.length + " grid samples)" };
  const days = [...new Set(D)].sort(), cutDay = days[Math.floor(days.length * 0.75)]; const tr = [], te = []; D.forEach((d, i) => (d < cutDay ? tr : te).push(i));
  const opt = { loss: "logistic", nTrees: 80, depth: 3, lr: 0.06, minLeaf: 150, subsample: 0.7, nBins: 16, seed: 5 };
  const m1 = Q.gbmFit(tr.map(i => X[i]), tr.map(i => Y[i]), opt); const p = te.map(i => m1.predict(X[i])), y = te.map(i => Y[i]), r = te.map(i => R[i]);
  const ix = p.map((v, i) => i).sort((a, b) => p[a] - p[b]); const n = ix.length, qn = Math.floor(n / 5);
  const quint = [0, 1, 2, 3, 4].map(k => { const g = ix.slice(k * qn, k === 4 ? n : (k + 1) * qn); return { p: r4(Q.mean(g.map(i => p[i]))), win: r4(Q.mean(g.map(i => y[i]))), bps: r4(Q.mean(g.map(i => r[i]))), medBps: r4(q(g.map(i => r[i]), 0.5)) }; });
  const model = Q.gbmFit(X, Y, opt);
  return { model, quint, info: { n: X.length, nTest: te.length, testFrom: cutDay, auc: r4(Q.auc(p, y)), base: r4(Q.mean(y)), avgBps: r4(Q.mean(r)), testAvgBps: r4(Q.mean(r)), quint,
    importance: GF.map((f, j) => [f, r4(model.importance[j])]).sort((a, b) => b[1] - a[1]).slice(0, 8), setup: `symmetric grid, ${NLV} levels/side, step = 12% of the 10-day average daily range, round-trip = 1 step, ${H * 5} min horizon, ${(COST * 1e4 * 2).toFixed(1)}bp per round-trip costs, starts every 30 min 10:00–13:30 ET` } };
}

/* ---------------- grid-profit ML v2: step & levels sized from each ticker's own swings (leak-free) ---------------- */
const GF2 = [...GF, "stepRel", "swingsPrior", "oscPrior"];
function swingCtx(prior, theta) { const P20 = prior.slice(-20); const sets = P20.map(([d, b]) => [d, legsOf(b, zigzag(b, theta)), b]); const P = profileOf(sets);
  const med = P.all.p50 || theta, step = Math.max(0.0005, med * 0.45), levels = Math.min(8, Math.max(2, Math.ceil((P.all.p90 || med * 2) / step)));
  const per = sets.map(([, L, b]) => { const rng = dayRange(b); return [L.length, rng > 0 ? L.reduce((s2, l) => s2 + l.amp, 0) / rng : 0]; });
  return { step, levels, swingsPrior: Q.mean(per.map(x => x[0])), oscPrior: Q.mean(per.map(x => x[1])) }; }
function simGridN(bars, k, s, nlv) { const P0 = bars[k].close; let lv = 0, qn = 0, cash = 0, fills = 0; const L = j => P0 * (1 + j * s);
  const walk = px => { while (lv < nlv && px >= L(lv + 1)) { lv++; qn--; cash += L(lv) * (1 - COST); fills++; } while (lv > -nlv && px <= L(lv - 1)) { lv--; qn++; cash -= L(lv) * (1 + COST); fills++; } };
  const end = Math.min(bars.length - 1, k + H); for (let i = k + 1; i <= end; i++) { const b = bars[i]; if (b.close >= b.open) { walk(b.low); walk(b.high); } else { walk(b.high); walk(b.low); } walk(b.close); }
  return { bps: (cash + qn * bars[end].close) / P0 * 1e4, fills, inv: qn }; }
function trainGrid2(B5, vixB5, today) {
  const sessByT = new Map(); for (const [t, b] of B5) if (b && b.length) sessByT.set(t, sessions(b));
  const spyS = new Map(sessByT.get("SPY") || []); const br = breadthMaps(sessByT), vx = vixMaps(vixB5);
  const X = [], Y = [], R = [], D = [], F = [];
  for (const [t, S2] of sessByT) { const days = S2.filter(([d]) => d < today);
    for (let di = 15; di < days.length; di++) { const [d, bars] = days[di]; if (bars.length < 70) continue; const prior = days.slice(Math.max(0, di - 20), di); const theta = thetaFor(prior);
      const ctx = { ...dayCtx(prior, bars, theta), spy: spyMapFor(spyS.get(d)), breadth: br.get(d), vix: vx.get(d) }; const sw = swingCtx(prior, theta);
      for (const m of STARTS) { const k = bars.findIndex(b => b.mins === m); if (k < 6 || k + H >= bars.length) continue;
        const f = featsAt(bars, k, ctx).concat([sw.step / ctx.avgRange, sw.swingsPrior, sw.oscPrior]); const g = simGridN(bars, k, sw.step, sw.levels); X.push(f); Y.push(g.bps > 0 ? 1 : 0); R.push(g.bps); D.push(d); F.push(g.fills); } } }
  if (X.length < 3000) return { error: "not enough intraday history (" + X.length + " grid samples)" };
  const days = [...new Set(D)].sort(), cutDay = days[Math.floor(days.length * 0.75)]; const tr = [], te = []; D.forEach((d, i) => (d < cutDay ? tr : te).push(i));
  const opt = { loss: "logistic", nTrees: 90, depth: 3, lr: 0.05, minLeaf: 150, subsample: 0.7, nBins: 16, seed: 6 };
  const m1 = Q.gbmFit(tr.map(i => X[i]), tr.map(i => Y[i]), opt); const p = te.map(i => m1.predict(X[i])), y = te.map(i => Y[i]), r = te.map(i => R[i]);
  const ix = p.map((v, i) => i).sort((a, b) => p[a] - p[b]); const n = ix.length, qn = Math.floor(n / 5);
  const quint = [0, 1, 2, 3, 4].map(k => { const g = ix.slice(k * qn, k === 4 ? n : (k + 1) * qn); return { p: r4(Q.mean(g.map(i => p[i]))), win: r4(Q.mean(g.map(i => y[i]))), bps: r4(Q.mean(g.map(i => r[i]))), medBps: r4(q(g.map(i => r[i]), 0.5)) }; });
  const model = Q.gbmFit(X, Y, opt);
  return { model, quint, info: { n: X.length, nTest: te.length, testFrom: cutDay, auc: r4(Q.auc(p, y)), base: r4(Q.mean(y)), avgBps: r4(Q.mean(R)), testAvgBps: r4(Q.mean(r)), avgFills: r4(Q.mean(F)), quint,
    importance: GF2.map((f, j) => [f, r4(model.importance[j])]).sort((a, b) => b[1] - a[1]).slice(0, 8), setup: `symmetric grid, step = 45% of the ticker's median swing leg over the prior 20 days, levels/side cover its 90th-percentile leg (2–8), round-trip = 1 step, ${H * 5} min horizon, ${(COST * 1e4 * 2).toFixed(1)}bp per round-trip costs, starts every 30 min 10:00–13:30 ET` } };
}

/* ---------------- market regime & breadth ---------------- */
const SECTORS = ["XLK", "XLF", "XLE", "XLV", "XLY", "XLP", "XLI", "XLU", "XLB", "XLRE", "XLC", "SMH"];
const MKT = { at: 0, sect: null, vix: null, vix3m: null, vixD: null };
async function marketData(yahoo) {
  if (Date.now() - MKT.at < 4 * 60e3 && MKT.vix) return MKT; MKT.at = Date.now();
  const g = async (s, rg, iv) => { try { return await yahoo(s, rg, iv); } catch { return null; } };
  const [vix, vix3m, vixD, ...sect] = await Promise.all([g("^VIX", "60d", "5m"), g("^VIX3M", "5d", "1d"), g("^VIX", "1y", "1d"), ...SECTORS.map(s => g(s, "5d", "5m"))]);
  if (vix) MKT.vix = vix; if (vix3m) MKT.vix3m = vix3m; if (vixD) MKT.vixD = vixD; MKT.sect = SECTORS.map((s, i) => [s, sect[i]]); return MKT;
}
function corrAvg(series) { // average pairwise correlation of 5-min returns (today)
  const R = series.map(s => { const r = []; for (let i = 1; i < s.length; i++) r.push(Math.log(s[i] / s[i - 1])); return r; }).filter(r => r.length >= 12);
  const n = Math.min(...R.map(r => r.length)); if (R.length < 10 || !fin(n) || n < 12) return null; const Z = R.map(r => { const a = r.slice(-n), m = Q.mean(a), sd = Math.sqrt(Q.mean(a.map(x => (x - m) ** 2))) || 1; return a.map(x => (x - m) / sd); });
  let s = 0, c = 0; for (let i = 0; i < Z.length; i++) for (let j = i + 1; j < Z.length; j++) { let d = 0; for (let k = 0; k < n; k++) d += Z[i][k] * Z[j][k]; s += d / n; c++; } return c ? s / c : null;
}
function regime(outs, mk, np) {
  const L = [...outs.values()].filter(o => o.flow && o.flow.open && o.flow.pdc);
  const frac = f => L.length ? L.filter(f).length / L.length : null;
  const up = frac(o => o.spot > o.flow.pdc), aboveVw = frac(o => o.flow.vwap && o.spot > o.flow.vwap), buyFlow = frac(o => (o.flow.sigRatio || 0) > 0), posG = frac(o => (o.gex?.norm ?? 0) >= 0.1), negG = frac(o => (o.gex?.norm ?? 0) <= -0.1);
  const nearH = frac(o => o.flow.hod && o.spot >= o.flow.hod * 0.997), nearL = frac(o => o.flow.lod && o.spot <= o.flow.lod * 1.003);
  const rets = L.map(o => (o.spot / o.flow.pdc - 1) * 100); const disp = rets.length ? Math.sqrt(Q.mean(rets.map(r => (r - Q.mean(rets)) ** 2))) : null;
  const rv = L.map(o => o.flow.stack).filter(fin); const corr = corrAvg(L.map(o => (o.flow.rows || []).map(r => r[1])));
  // intraday breadth line: share of tickers above their running VWAP per 5-min slot
  const slots = new Map(); for (const o of L) { let pv = 0, vv = 0; for (const r of o.flow.rows || []) { pv += r[1] * r[2]; vv += r[2]; const a = slots.get(r[0]) || [0, 0, 0]; a[1]++; if (vv && r[1] > pv / vv) a[0]++; if (r[1] > o.flow.pdc) a[2]++; slots.set(r[0], a); } }
  const line = [...slots.entries()].sort((a, b) => a[0] - b[0]).filter(([, a]) => a[1] >= 10).map(([m, a]) => [m, r4(a[0] / a[1]), r4(a[2] / a[1])]);
  const vb = mk.vix ? sessions(mk.vix) : []; const vt = vb.length ? vb[vb.length - 1][1] : null, vprev = vb.length > 1 ? vb[vb.length - 2][1] : null;
  const vix = vt ? vt[vt.length - 1].close : null, vixPrev = vprev ? vprev[vprev.length - 1].close : null; const v3 = mk.vix3m && mk.vix3m.length ? mk.vix3m[mk.vix3m.length - 1].close : null;
  const vd = (mk.vixD || []).map(b => b.close).filter(fin); const vixPct = vix && vd.length > 50 ? vd.filter(x => x <= vix).length / vd.length : null;
  const spy = outs.get("SPY"); const spyRet = spy?.flow?.pdc ? (spy.spot / spy.flow.pdc - 1) * 100 : null;
  const sect = (mk.sect || []).map(([s, b]) => { if (!b || !b.length) return null; const S2 = sessions(b); if (S2.length < 2) return null; const t = S2[S2.length - 1][1], p = S2[S2.length - 2][1]; const ch = (t[t.length - 1].close / p[p.length - 1].close - 1) * 100; return [s, r4(ch), spyRet != null ? r4(ch - spyRet) : null]; }).filter(Boolean).sort((a, b) => b[1] - a[1]);
  const vixChg = vix && vixPrev ? (vix / vixPrev - 1) * 100 : null, term = vix && v3 ? vix / v3 : null;
  let label, tone, implication;
  const stress = (vixPct ?? 0.5) >= 0.8 || (term ?? 0) > 1 || (corr ?? 0) > 0.6;
  if (stress && (up ?? 0.5) < 0.45) { label = "STRESSED / RISK-OFF"; tone = "bear"; implication = "Correlated selling and elevated fear. Grids get run over by one-way moves: cut size, widen steps, hedge, or stand aside."; }
  else if ((up ?? 0) >= 0.65 && (spyRet ?? 0) > 0.3 && (vixChg ?? 0) <= 0) { label = "RISK-ON TREND"; tone = "bull"; implication = "Broad buying, falling fear. Trend days are common — favour NET-LONG grids and wider upside spacing; mean-reversion grids get tested."; }
  else if ((up ?? 1) <= 0.35 && (spyRet ?? 0) < -0.3) { label = "RISK-OFF"; tone = "bear"; implication = "Broad selling. Favour NET-SHORT / hedged grids, smaller size; don't fade strong down-moves early."; }
  else if ((vixPct ?? 1) < 0.4 && Math.abs(spyRet ?? 1) < 0.5 && (corr ?? 1) < 0.35) { label = "CALM RANGE"; tone = "bull"; implication = "Low fear, low correlation, small index move — the best backdrop for market-making grids. Normal size, tighter steps."; }
  else { label = "MIXED / ROTATIONAL"; tone = "neu"; implication = "No dominant market force; stock-specific. Use each ticker's own cycle profile and GEX."; }
  return { at: new Date().toISOString(), session: np.trading ? "RTH" : "closed", label, tone, implication, n: L.length,
    breadth: { up: r4(up), aboveVwap: r4(aboveVw), buyFlow: r4(buyFlow), posGex: r4(posG), negGex: r4(negG), nearHigh: r4(nearH), nearLow: r4(nearL), dispersion: r4(disp), avgRvol: r4(rv.length ? Q.mean(rv) : null), corr: r4(corr) },
    vix: { level: r4(vix), chg: r4(vixChg), pct1y: r4(vixPct), vix3m: r4(v3), term: r4(term) }, spyRet: r4(spyRet), sectors: sect, line,
    leaders: L.map(o => [o.symbol, r4((o.spot / o.flow.pdc - 1) * 100)]).sort((a, b) => b[1] - a[1]).slice(0, 5), laggards: L.map(o => [o.symbol, r4((o.spot / o.flow.pdc - 1) * 100)]).sort((a, b) => a[1] - b[1]).slice(0, 5) };
}

/* ---------------- orchestration ---------------- */
const GRID = { day: null, m: null }, GRID2 = { day: null, m: null };
async function run({ B5, outs, tickers, yahoo, np, OUT }) {
  const today = np.day; const feed = path.join(OUT, "feed");
  // 1) cycles
  const items = []; for (const t of tickers) { const b = B5.get(t); if (!b) continue; try { const a = analyseTicker(t, b, today); if (a) { items.push(a); const o = outs.get(t); if (o) { o.cycles = a; fs.writeFileSync(path.join(feed, t + ".cycles.json"), JSON.stringify(a)); } } } catch (e) { } }
  const pool = items.filter(i => i.val && i.val.atP80?.endBefore != null); const pv = k => { const a = pool.map(i => i.val[k]).filter(x => x && x.endBefore != null); const n = a.reduce((s, x) => s + x.n, 0); return n ? { n, endBefore: r4(a.reduce((s, x) => s + x.endBefore * x.n, 0) / n) } : null; };
  const rh = items.map(i => i.val?.retrHalf).filter(x => x && x.hit != null); const rhn = rh.reduce((s, x) => s + x.n, 0);
  // 3) regime (needed by grid-ML live features)
  let mk = MKT; try { mk = await marketData(yahoo); } catch { }
  let reg = null; try { reg = regime(outs, mk, np); fs.writeFileSync(path.join(feed, "market.json"), JSON.stringify(reg)); } catch (e) { console.error("regime", e.message); }
  // 2) grid-profit ML (trained once per run per day on all tickers' 60-day 5-min history)
  if (GRID.day !== today) { GRID.day = today; try { const t0 = Date.now(); GRID.m = trainGrid(B5, mk.vix, today); console.log(`grid-ML trained ${Date.now() - t0}ms`, GRID.m.info ? `AUC ${GRID.m.info.auc}` : GRID.m.error); } catch (e) { GRID.m = { error: e.message }; } }
  const live = [];
  if (GRID.m?.model) { const sessByT = new Map(); for (const [t, b] of B5) if (b) sessByT.set(t, sessions(b));
    const spyT = (sessByT.get("SPY") || []).find(([d]) => d === today); const br = breadthMaps(new Map([...sessByT].map(([t, S]) => [t, S.filter(([d]) => d === today)]))).get(today); const vx = vixMaps(mk.vix).get(today);
    for (const t of tickers) { const S = sessByT.get(t); if (!S) continue; const prior = S.filter(([d]) => d < today), cur = S.find(([d]) => d === today); if (!cur || cur[1].length < 7 || prior.length < 10) continue;
      const bars = cur[1], ctx = { ...dayCtx(prior.slice(-20), bars, thetaFor(prior)), spy: spyMapFor(spyT?.[1]), breadth: br, vix: vx }; const k = bars.length - 1; const f = featsAt(bars, k, ctx); const p = GRID.m.model.predict(f);
      const qn = GRID.m.quint.reduce((best, x) => Math.abs(x.p - p) < Math.abs(best.p - p) ? x : best, GRID.m.quint[0]);
      const ci = items.find(i => i.t === t);
      live.push({ t, p: r4(p), expBps: qn.bps, winHist: qn.win, step: r4(ctx.step * 100), px: r4(bars[k].close), mins: bars[k].mins, inWindow: bars[k].mins >= 600 && bars[k].mins <= 810,
        er12: r4(f[3]), rvRatio: r4(f[5]), posRange: r4(f[8]), swings: f[6], cycleStep: ci?.grid.step ?? null, cycleScore: ci?.score ?? null, stage: ci?.live?.stage || null }); } }
  fs.writeFileSync(path.join(feed, "gridml.json"), JSON.stringify({ at: new Date().toISOString(), model: GRID.m?.info || { error: GRID.m?.error || "not trained" }, live: live.sort((a, b) => b.p - a.p) }));
  if (GRID2.day !== today) { GRID2.day = today; try { const t0 = Date.now(); GRID2.m = trainGrid2(B5, mk.vix, today); console.log(`grid-ML v2 (swing step) trained ${Date.now() - t0}ms`, GRID2.m.info ? `AUC ${GRID2.m.info.auc}` : GRID2.m.error); } catch (e) { GRID2.m = { error: e.message }; } }
  const live2 = [];
  if (GRID2.m?.model) { const sessByT = new Map(); for (const [t, b] of B5) if (b) sessByT.set(t, sessions(b));
    const spyT = (sessByT.get("SPY") || []).find(([d]) => d === today); const br = breadthMaps(new Map([...sessByT].map(([t, S2]) => [t, S2.filter(([d]) => d === today)]))).get(today); const vx = vixMaps(mk.vix).get(today);
    for (const t of tickers) { const S2 = sessByT.get(t); if (!S2) continue; const prior = S2.filter(([d]) => d < today), cur = S2.find(([d]) => d === today); if (!cur || cur[1].length < 7 || prior.length < 15) continue;
      const bars = cur[1], theta = thetaFor(prior), ctx = { ...dayCtx(prior.slice(-20), bars, theta), spy: spyMapFor(spyT?.[1]), breadth: br, vix: vx }; const sw = swingCtx(prior, theta); const k = bars.length - 1;
      const f = featsAt(bars, k, ctx).concat([sw.step / ctx.avgRange, sw.swingsPrior, sw.oscPrior]); const p = GRID2.m.model.predict(f);
      const qn = GRID2.m.quint.reduce((best, x) => Math.abs(x.p - p) < Math.abs(best.p - p) ? x : best, GRID2.m.quint[0]); const ci = items.find(i => i.t === t); const v1 = live.find(x => x.t === t);
      live2.push({ t, p: r4(p), expBps: qn.bps, winHist: qn.win, step: r4(sw.step * 100), levels: sw.levels, px: r4(bars[k].close), mins: bars[k].mins, inWindow: bars[k].mins >= 600 && bars[k].mins <= 810,
        er12: r4(f[3]), swingsPrior: r4(sw.swingsPrior), stage: ci?.live?.stage || null, pV1: v1 ? v1.p : null, stepV1: v1 ? v1.step : null }); } }
  fs.writeFileSync(path.join(feed, "gridml2.json"), JSON.stringify({ at: new Date().toISOString(), model: GRID2.m?.info || { error: GRID2.m?.error || "not trained" }, v1: GRID.m?.info ? { auc: GRID.m.info.auc, base: GRID.m.info.base, avgBps: GRID.m.info.avgBps, quint: GRID.m.info.quint } : null, live: live2.sort((a, b) => b.p - a.p) }));
  fs.writeFileSync(path.join(feed, "cycles.json"), JSON.stringify({ at: new Date().toISOString(), method: "volatility-scaled zigzag on 60 days of 5-min bars: a leg ends when price reverses by θ = 25% of the ticker's median daily range; legs never span overnight",
    pooled: { atP80: pv("atP80"), atP50: pv("atP50"), retrHalf: rhn ? { n: rhn, hit: r4(rh.reduce((s, x) => s + x.hit * x.n, 0) / rhn) } : null },
    items: items.map(i => ({ t: i.t, theta: i.theta, swingsDay: i.swingsDay, osc: i.osc, score: i.score, up: i.profile.up, dn: i.profile.dn, durMin: i.profile.durMin, retr: i.profile.retr, grid: i.grid, live: i.live, val: i.val })) }));
  return { reg, gridInfo: GRID.m?.info };
}
module.exports = { trainGrid2, swingCtx, run, zigzag, legsOf, analyseTicker, simGrid, trainGrid, regime, sessions };
