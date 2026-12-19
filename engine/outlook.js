// Next-Day Outlook: per-ticker bias for the next session from the whole day's data
// (options flow, order flow / tape, closing strength, VWAP, patterns, dealer gamma map, pooled daily ML model),
// expected move from the option chain, key levels for tomorrow. Frozen once per day at 15:45 ET and
// scored against the real next-day close, so the track record builds up automatically.
"use strict";
const fs = require("fs"), path = require("path");
const Q = require("../src/core.js");

const FREEZE_MIN = 15 * 60 + 45; // 15:45 ET
const clamp = (x, a = -1, b = 1) => Math.max(a, Math.min(b, x));
const r4 = x => x == null || !isFinite(x) ? null : Math.round(x * 1e4) / 1e4;
const fin = Number.isFinite;

/* ---------------- daily history cache (Yahoo 2y daily, once per run per day) ---------------- */
const DAILY = { day: null, data: new Map(), model: null };
async function loadDaily(tickers, yahoo, today) {
  if (DAILY.day !== today) { DAILY.day = today; DAILY.data = new Map(); DAILY.model = null; }
  const need = ["SPY", ...tickers].filter((t, i, a) => a.indexOf(t) === i && !DAILY.data.has(t));
  let qi = 0;
  await Promise.all(Array.from({ length: 6 }, async () => { while (qi < need.length) { const t = need[qi++];
    try { const b = await yahoo(t, "2y", "1d"); DAILY.data.set(t, b.filter(x => x.open > 0 && x.high > 0 && x.low > 0 && x.close > 0)); } catch { DAILY.data.set(t, null); } } }));
}

/* features: volatility-normalised so one pooled model works across all tickers */
const FEATS = ["r1z", "gapz", "intraz", "clv", "rngN", "volR", "r5z", "r20z", "ma20z", "spyR1z", "relz", "dow", "absR1z", "sd5r", "rng5N", "hiGapz", "loGapz", "hi20z", "lo20z", "absGapz"];
function featAt(o, h, l, c, v, prev, i0, spyR1, dowN) { // prev = completed daily bars before this day (oldest→newest)
  const n = prev.length; if (n < 21) return null;
  const pc = prev[n - 1].close; const rets = []; for (let k = n - 20; k < n; k++) rets.push(Math.log(prev[k].close / prev[k - 1].close));
  const sd = Math.sqrt(Q.mean(rets.map(r => r * r))) || 0.02, sd5 = Math.sqrt(Q.mean(rets.slice(-5).map(r => r * r))) || sd;
  const rngP = prev.slice(-20).map((b, k, a) => (b.high - b.low) / (k ? a[k - 1].close : b.open)); const atr = Q.mean(rngP) || sd;
  const vAvg = Q.mean(prev.slice(-20).map(b => b.volume)) || 1; const ma20 = Q.mean(prev.slice(-20).map(b => b.close));
  const hi20 = Math.max(h, ...prev.slice(-20).map(b => b.high)), lo20 = Math.min(l, ...prev.slice(-20).map(b => b.low));
  const r1 = Math.log(c / pc), gap = Math.log(o / pc);
  return { x: [r1 / sd, gap / sd, Math.log(c / o) / sd, h > l ? (c - l) / (h - l) : 0.5, ((h - l) / pc) / atr, v / vAvg,
    Math.log(c / prev[n - 5].close) / (sd * Math.sqrt(5)), Math.log(c / prev[n - 20].close) / (sd * Math.sqrt(20)), Math.log(c / ma20) / sd,
    spyR1 != null ? spyR1 / sd : NaN, spyR1 != null ? (r1 - spyR1) / sd : NaN, dowN,
    Math.abs(r1) / sd, sd5 / sd, Q.mean(rngP.slice(-5)) / atr, Math.log(h / c) / sd, Math.log(c / l) / sd, Math.log(hi20 / c) / sd, Math.log(c / lo20) / sd, Math.abs(gap) / sd], sd };
}
/* pooled daily models (all tickers, volatility-normalised), walk-forward tested on the last 20% of dates:
   dir = next close > today's close · hi = next high > today's high · lo = next low < today's low · big = |next return| > 20-day σ */
const TARGETS = { dir: "Next close higher", hi: "Breaks today's high", lo: "Breaks today's low", big: "Moves more than 1σ" };
function evalBuckets(p, y, base) { // calibration: how often it actually happened when the model was most / least sure
  const ix = p.map((v, i) => i).sort((a, b) => p[a] - p[b]); const n = ix.length, q = Math.max(1, Math.floor(n * 0.2));
  const rate = arr => arr.length ? Q.mean(arr.map(i => y[i])) : null, pm = arr => arr.length ? Q.mean(arr.map(i => p[i])) : null;
  const top = ix.slice(-q), bot = ix.slice(0, q), t10 = ix.slice(-Math.max(1, Math.floor(n * 0.1)));
  const conf = ix.slice().sort((a, b) => Math.abs(p[b] - 0.5) - Math.abs(p[a] - 0.5)).slice(0, q); // most decisive 20% (direction)
  const quint = []; for (let k = 0; k < 5; k++) { const g = ix.slice(Math.floor(n * k / 5), Math.floor(n * (k + 1) / 5)); quint.push([r4(pm(g)), r4(rate(g))]); }
  return { top20: r4(rate(top)), top20p: r4(pm(top)), top10: r4(rate(t10)), bot20: r4(rate(bot)), bot20p: r4(pm(bot)), conf20Hit: r4(Q.mean(conf.map(i => ((p[i] > 0.5) === !!y[i]) ? 1 : 0))), quint };
}
function trainDaily(tickers, today) {
  const spy = DAILY.data.get("SPY") || []; const spyR = new Map(); spy.forEach((b, k) => { if (k) spyR.set(b.day, Math.log(b.close / spy[k - 1].close)); });
  const S = [];
  for (const t of tickers) { const B = (DAILY.data.get(t) || []).filter(b => b.day < today); if (B.length < 60) continue;
    for (let i = 21; i < B.length - 1; i++) { const b = B[i], nx = B[i + 1]; const f = featAt(b.open, b.high, b.low, b.close, b.volume, B.slice(0, i), i, spyR.get(b.day) ?? null, new Date(b.day + "T12:00:00Z").getUTCDay());
      if (!f) continue; S.push({ day: b.day, x: f.x, y: { dir: nx.close > b.close ? 1 : 0, hi: nx.high > b.high ? 1 : 0, lo: nx.low < b.low ? 1 : 0, big: Math.abs(Math.log(nx.close / b.close)) > f.sd ? 1 : 0 } }); } }
  if (S.length < 2000) return { error: "not enough daily history (" + S.length + " samples)" };
  S.sort((a, b) => a.day < b.day ? -1 : 1); const cut = S[Math.floor(S.length * 0.8)].day;
  const tr = S.filter(s => s.day < cut), te = S.filter(s => s.day >= cut);
  const opt = { loss: "logistic", nTrees: 70, depth: 3, lr: 0.06, minLeaf: 200, subsample: 0.7, nBins: 16, seed: 9 };
  const models = {}, info = {};
  for (const k of Object.keys(TARGETS)) {
    const m1 = Q.gbmFit(tr.map(s => s.x), tr.map(s => s.y[k]), opt);
    const p = te.map(s => m1.predict(s.x)), y = te.map(s => s.y[k]); const base = Q.mean(tr.map(s => s.y[k]));
    const brier = Q.mean(p.map((v, j) => (v - y[j]) ** 2)), brier0 = Q.mean(y.map(v => (base - v) ** 2));
    const model = Q.gbmFit(S.map(s => s.x), S.map(s => s.y[k]), opt);
    models[k] = model;
    info[k] = { name: TARGETS[k], auc: r4(Q.auc(p, y)), skill: r4(1 - brier / brier0), base: r4(Q.mean(y)), hit: r4(Q.mean(p.map((v, j) => ((v > 0.5) === !!y[j]) ? 1 : 0))), ...evalBuckets(p, y, base),
      importance: FEATS.map((f, j) => [f, r4(model.importance[j])]).sort((a, b) => b[1] - a[1]).slice(0, 5) };
  }
  const d = info.dir; // top-level fields = direction model (backwards compatible with the page)
  return { models, model: models.dir, n: S.length, nTest: te.length, testFrom: cut, auc: d.auc, skill: d.skill, hit: d.hit, base: d.base, importance: d.importance, conf20Hit: d.conf20Hit, range: { hi: info.hi, lo: info.lo, big: info.big }, dirInfo: d };
}

/* ---------------- per-ticker outlook ---------------- */
const engineBars = rows => (rows || []).map((r, i) => ({ mins: r[0], c: r[1], v: r[2], rvol: r[3], sig: r[4], h: r[6] ?? r[1], l: r[7] ?? r[1], o: r[8] ?? (rows[i - 1] ? rows[i - 1][1] : r[1]) }));
function tradingDaysUntil(fromDay, toDay) { let n = 0; const d = new Date(fromDay + "T12:00:00Z"), e = new Date(toDay + "T12:00:00Z"); while (d < e) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w && w < 6) n++; } return n; }
function nextTradingDay(day) { const d = new Date(day + "T12:00:00Z"); do d.setUTCDate(d.getUTCDate() + 1); while (!(d.getUTCDay() % 6)); return d.toISOString().slice(0, 10); }

function expectedMove(out, today, histPct = null) {
  const S = out.spot, ch = (out.chain || []).filter(r => r[2] > today);
  const hist = () => histPct ? (() => { const sd = S * histPct / 100; return { move: r4(sd * 0.8), movePct: r4(histPct * 0.8), sd: r4(sd), pct: r4(histPct), lo1: r4(S - sd), hi1: r4(S + sd), lo80: r4(S - 1.2816 * sd), hi80: r4(S + 1.2816 * sd), exp: null, days: 1, straddle: null, K: null, iv: null, src: "realised 20d vol (no usable options)" }; })() : null;
  if (!ch.length) return hist();
  const exp = ch.map(r => r[2]).sort()[0]; const days = Math.max(1, tradingDaysUntil(today, exp));
  const rows = ch.filter(r => r[2] === exp); const Ks = [...new Set(rows.map(r => r[1]))].sort((a, b) => Math.abs(a - S) - Math.abs(b - S));
  let straddle = null, K = null;
  for (const k of Ks.slice(0, 3)) { const c = rows.find(r => r[0] === "C" && r[1] === k), p = rows.find(r => r[0] === "P" && r[1] === k);
    const mid = r => r && r[3] > 0 && r[4] >= r[3] ? (r[3] + r[4]) / 2 : null; if (mid(c) != null && mid(p) != null) { straddle = mid(c) + mid(p) - Math.abs(S - k) * 0.5; K = k; break; } }
  const atm = rows.filter(r => r[5] > 0).sort((a, b) => Math.abs(a[1] - S) - Math.abs(b[1] - S)).slice(0, 2); const iv = atm.length ? Q.mean(atm.map(r => r[5])) : null;
  const sdStr = straddle ? straddle / 0.8 / Math.sqrt(days) : null, sdIv = iv ? S * iv / Math.sqrt(252) : null;
  let sd = sdStr ?? sdIv; if (!sd || (histPct && sd / S * 100 < 0.35 * histPct)) return hist() || (sd ? null : null); // junk quotes / IV → realised vol
  const move = sd * 0.8; // average absolute move (≈ straddle per day); 1σ = move / 0.8
  return { move: r4(move), movePct: r4(move / S * 100), sd: r4(sd), pct: r4(sd / S * 100), lo1: r4(S - sd), hi1: r4(S + sd), lo80: r4(S - 1.2816 * sd), hi80: r4(S + 1.2816 * sd), exp, days, straddle: r4(straddle), K, iv: r4(iv), src: sdStr ? "ATM straddle" : "ATM IV" };
}

function build(out, ctx) {
  const fl = out.flow || {}, S = out.spot, rows = fl.rows || []; if (!rows.length || !fl.open) return null;
  const D = []; const add = (k, name, v, w, text) => { if (v != null && fin(v)) D.push({ k, name, v: r4(clamp(v)), w, text }); };
  const usd = x => (x < 0 ? "−$" : "+$") + Math.abs(x).toLocaleString("en-US", { maximumFractionDigits: 0 });
  const of = out.optFlow?.day; // 1 options flow (whole day)
  if (of && of.n > 3) { const gross = of.callAsk + of.callBid + of.putAsk + of.putBid; if (gross > 5e4) add("opt", "Options flow (day)", of.net / gross * 2, 20, `net ${of.net >= 0 ? "bullish" : "bearish"} premium ${usd(of.net)} — calls bought ${usd(of.callAsk).slice(1)}, puts bought ${usd(of.putAsk).slice(1)}`); }
  if (fl.sigRatio != null) add("tape", "Order flow (day tape)", fl.sigRatio * 3, 15, `signed volume ${(fl.sigRatio * 100).toFixed(1)}% of day volume (${fl.sigRatio >= 0 ? "buyers" : "sellers"} in control)`);
  const last12 = rows.slice(-12); const lv = last12.reduce((a, r) => a + r[2], 0), ls = last12.reduce((a, r) => a + r[4], 0);
  if (lv > 0) add("lasthr", "Last-hour tape", ls / lv * 3, 8, `last hour signed flow ${(ls / lv * 100).toFixed(1)}% of volume`);
  if (fl.hod > fl.lod) { const clv = (S - fl.lod) / (fl.hod - fl.lod); add("close", "Closing strength", 2 * clv - 1, 15, `price at ${(clv * 100).toFixed(0)}% of today's range (${fl.lod.toFixed(2)} – ${fl.hod.toFixed(2)})`); }
  if (fl.vwap && fl.hod > fl.lod) add("vwap", "vs VWAP", (S - fl.vwap) / ((fl.hod - fl.lod) / 2), 10, `${S >= fl.vwap ? "above" : "below"} VWAP ${fl.vwap.toFixed(2)} by ${((S / fl.vwap - 1) * 100).toFixed(2)}%`);
  const dayRet = fl.pdc ? S / fl.pdc - 1 : null;
  if (dayRet != null && ctx.spyRet != null && out.symbol !== "SPY") add("rel", "vs SPY", (dayRet - ctx.spyRet) / 0.02, 6, `${((dayRet - ctx.spyRet) * 100).toFixed(2)}% vs SPY today`);
  const ev = Q.detectPatterns(engineBars(rows), { pdh: fl.pdh, pdl: fl.pdl, vwap: fl.vwap }); const late = ev.filter(e => e.mins >= (rows[rows.length - 1][0] - 120));
  if (late.length) { const net = late.reduce((a, e) => a + e.bias * e.strength, 0); add("pat", "Patterns (last 2h)", net / 1.5, 10, late.slice(-3).map(e => `${e.name}`).join(" · ")); }
  const g = out.gex?.norm, m = out.map || {};
  if (g != null) { let v = 0; const bits = [];
    if (g <= -0.1 && dayRet != null) { v += Math.sign(dayRet) * 0.6; bits.push(`negative gamma (${g.toFixed(2)}) — moves tend to extend`); }
    else if (g >= 0.1) { if (m.flip && S > m.flip) { v += 0.3; bits.push(`positive gamma (${g.toFixed(2)}), above flip ${m.flip.toFixed(2)} — supported`); } else if (m.flip) { v -= 0.2; bits.push(`positive gamma, below flip ${m.flip.toFixed(2)} — pinned under`); } }
    else bits.push(`gamma neutral (${g.toFixed(2)}) — pin / chop likely`);
    if (m.callWall && Math.abs(S / m.callWall - 1) < 0.006) { v -= 0.35; bits.push(`at call wall ${m.callWall}`); }
    if (m.putWall && Math.abs(S / m.putWall - 1) < 0.006) { v += 0.35; bits.push(`at put wall ${m.putWall}`); }
    add("gamma", "Dealer gamma / walls", v, 10, bits.join("; ")); }
  const ml = ctx.ml?.[out.symbol]; const mi = ctx.mlInfo;
  if (ml != null && mi && !mi.error) { const gate = mi.auc >= 0.55 && mi.skill > 0 ? 1 : mi.auc >= 0.52 && mi.skill > 0 ? 0.5 : 0; if (gate) add("ml", "ML daily model", (ml - 0.5) * 4, 10 * gate, `P(up tomorrow) ${(ml * 100).toFixed(0)}% (pooled model, test AUC ${mi.auc})`); }
  const W = D.reduce((a, d) => a + d.w, 0) || 1; const scoreDefault = Math.round(D.reduce((a, d) => a + d.w * d.v, 0) / W * 100);
  const LW = ctx.learn?.active ? ctx.learn : null; let score = scoreDefault;
  if (LW) { const v = Object.fromEntries(D.map(d => [d.k, d.v])); const z = LW.bias + DKEYS.reduce((a, k) => a + (v[k] ?? 0) * (LW.weights[k] || 0), 0); score = Math.round((sigm(z) - 0.5) * 200); }
  const agree = D.filter(d => Math.sign(d.v) === Math.sign(score) && Math.abs(d.v) > 0.1).length;
  const label = score >= 45 ? "STRONG BULLISH" : score >= 20 ? "BULLISH" : score <= -45 ? "STRONG BEARISH" : score <= -20 ? "BEARISH" : "NEUTRAL";
  const conf = Math.abs(score) >= 45 && agree >= 5 ? "High" : Math.abs(score) >= 25 && agree >= 4 ? "Medium" : "Low";
  const B = (DAILY.data.get(out.symbol) || []).filter(b => b.day < ctx.today); const lr = []; for (let k = Math.max(1, B.length - 20); k < B.length; k++) lr.push(Math.log(B[k].close / B[k - 1].close));
  const em = expectedMove(out, ctx.today, lr.length >= 10 ? Math.sqrt(Q.mean(lr.map(r => r * r))) * 100 : null); const ar = []; for (let k = Math.max(1, B.length - 20); k < B.length; k++) ar.push(Math.abs(B[k].close / B[k - 1].close - 1) * 100);
  const levels = [["Put wall", m.putWall], ["Call wall", m.callWall], ["Gamma flip", m.flip], ["Today high (PDH tmrw)", fl.hod], ["Today low (PDL tmrw)", fl.lod], ["VWAP", fl.vwap], ["Prev close", fl.pdc],
    m.above && ["Next " + (m.above.kind === "CREST" ? "resistance" : "magnet") + " above", m.above.peak], m.below && ["Next " + (m.below.kind === "CREST" ? "support" : "magnet") + " below", m.below.peak]].filter(x => x && fin(x[1])).map(([n, v]) => [n, r4(v)]);
  const cy = out.cycles; const cyc = cy ? { score: cy.score, swingsDay: cy.swingsDay, medLeg: cy.profile.all.p50, step: cy.grid.step, phase: cy.live?.phase || null, stage: cy.live?.stage || null, extPct: cy.live?.extPct ?? null } : null;
  return { t: out.symbol, scoreDefault, scoring: LW ? "learned" : "default", cyc, spot: r4(S), dayChg: r4(dayRet != null ? dayRet * 100 : null), label, score, conf, agree, nDrivers: D.length, drivers: D.sort((a, b) => Math.abs(b.v * b.w) - Math.abs(a.v * a.w)),
    odds: ctx.rng?.[out.symbol] || null, sd20: lr.length >= 10 ? r4(Math.sqrt(Q.mean(lr.map(r => r * r))) * 100) : null, dayHi: r4(fl.hod), dayLo: r4(fl.lod), em, histMedAbs: ar.length ? r4(Q.quantileSorted([...ar].sort((a, b) => a - b), 0.5)) : null, pUp: ml != null ? r4(ml) : null, gex: g ?? null, terrain: m.terrain || null, loc: m.loc || null,
    rvolDay: fl.stack ?? null, levels, patterns: late.slice(-4).map(e => ({ name: e.name, bias: e.bias, mins: e.mins, s: r4(e.strength) })) };
}

/* ---------------- self-learning weights (activates on real outcomes) ---------------- */
const DKEYS = ["opt", "tape", "lasthr", "close", "vwap", "rel", "pat", "gamma", "ml"];
const DNAMES = { opt: "Options flow (day)", tape: "Order flow (day tape)", lasthr: "Last-hour tape", close: "Closing strength", vwap: "vs VWAP", rel: "vs SPY", pat: "Patterns (last 2h)", gamma: "Dealer gamma / walls", ml: "ML daily model" };
const DEFW = { opt: 20, tape: 15, lasthr: 8, close: 15, vwap: 10, rel: 6, pat: 10, gamma: 10, ml: 10 };
const NEED = { days: 20, n: 400 };
const sigm = z => 1 / (1 + Math.exp(-z));
function fitLogit(X, y, lam = 0.02, it = 400) { const d = X[0].length; let w = Array(d).fill(0), b = 0; const n = X.length;
  for (let k = 0; k < it; k++) { const gw = Array(d).fill(0); let gb = 0; for (let i = 0; i < n; i++) { const e = sigm(b + X[i].reduce((s, x, j) => s + x * w[j], 0)) - y[i]; gb += e; for (let j = 0; j < d; j++) gw[j] += e * X[i][j]; }
    const lr = 0.8; b -= lr * gb / n; for (let j = 0; j < d; j++) w[j] -= lr * (gw[j] / n + lam * w[j]); } return { w, b }; }
function learnFrom(dir) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort() : []; const S = [];
  for (const f of files) { let sn; try { sn = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch { continue; }
    for (const it of sn.items || []) if (it.outcome && it.drivers) { const v = Object.fromEntries(it.drivers.map(d => [d.k, d.v])); S.push({ day: sn.forDay, x: DKEYS.map(k => v[k] ?? 0), y: it.outcome.ret > 0 ? 1 : 0, ret: it.outcome.ret, score: it.scoreDefault ?? it.score }); } }
  const days = [...new Set(S.map(s => s.day))].sort();
  const per = DKEYS.map((k, j) => { const a = S.filter(s => Math.abs(s.x[j]) > 0.05); if (a.length < 30) return { k, name: DNAMES[k], n: a.length, defW: DEFW[k] };
    const pos = a.filter(s => s.x[j] > 0), neg = a.filter(s => s.x[j] < 0);
    return { k, name: DNAMES[k], n: a.length, defW: DEFW[k], auc: r4(Q.auc(a.map(s => s.x[j]), a.map(s => s.y))), hit: r4(Q.mean(a.map(s => (Math.sign(s.x[j]) === Math.sign(s.ret)) ? 1 : 0))),
      retPos: pos.length ? r4(Q.mean(pos.map(s => s.ret))) : null, retNeg: neg.length ? r4(Q.mean(neg.map(s => s.ret))) : null }; });
  const L = { days: days.length, n: S.length, need: NEED, perDriver: per, active: false, status: `collecting — ${days.length}/${NEED.days} scored days, ${S.length}/${NEED.n} outcomes` };
  if (days.length >= NEED.days && S.length >= NEED.n) {
    const cut = days[Math.floor(days.length * 0.75)]; const tr = S.filter(s => s.day < cut), va = S.filter(s => s.day >= cut);
    const m = fitLogit(tr.map(s => s.x), tr.map(s => s.y)); const pL = va.map(s => sigm(m.b + s.x.reduce((a, x, j) => a + x * m.w[j], 0)));
    const aucL = Q.auc(pL, va.map(s => s.y)), aucD = Q.auc(va.map(s => s.score), va.map(s => s.y));
    const full = fitLogit(S.map(s => s.x), S.map(s => s.y)); const tot = full.w.reduce((a, x) => a + Math.abs(x), 0) || 1;
    Object.assign(L, { aucLearned: r4(aucL), aucDefault: r4(aucD), valDays: days.filter(d => d >= cut).length, weights: Object.fromEntries(DKEYS.map((k, j) => [k, r4(full.w[j])])), bias: r4(full.b),
      learnedPct: Object.fromEntries(DKEYS.map((k, j) => [k, r4(full.w[j] / tot * 100)])), active: aucL >= aucD + 0.01 && aucL > 0.52,
      status: aucL >= aucD + 0.01 && aucL > 0.52 ? `ACTIVE — learned weights beat the defaults on unseen days (AUC ${r4(aucL)} vs ${r4(aucD)})` : `trained but not better than defaults yet (AUC ${r4(aucL)} vs ${r4(aucD)}) — keeping default weights` });
  }
  return L;
}

/* ---------------- orchestration: live file, 15:45 freeze, outcomes, stats ---------------- */
async function run({ outs, tickers, yahoo, np, OUT, HIST, mkt }) {
  const today = np.day, dir = path.join(HIST, "outlook"); fs.mkdirSync(dir, { recursive: true });
  let learn = null; try { learn = learnFrom(dir); } catch (e) { learn = { error: e.message }; }
  let froze = false;
  try { await loadDaily(tickers, yahoo, today); } catch { }
  if (!DAILY.model) { try { DAILY.model = trainDaily(tickers, today); } catch (e) { DAILY.model = { error: e.message }; } }
  const mi = DAILY.model; const mlInfo = mi && !mi.error ? { n: mi.n, nTest: mi.nTest, testFrom: mi.testFrom, auc: mi.auc, skill: mi.skill, hit: mi.hit, base: mi.base, importance: mi.importance, conf20Hit: mi.conf20Hit, dir: mi.dirInfo, range: mi.range } : { error: mi?.error || "no model" };
  // live: only once the session has run long enough to say something (≥ 11:00 ET)
  if (np.trading && np.mins >= 660) {
    const spyOut = outs.get("SPY"); const spyRet = spyOut?.flow?.pdc ? spyOut.spot / spyOut.flow.pdc - 1 : null;
    const spyD = DAILY.data.get("SPY") || []; const spyPrev = spyD.filter(b => b.day < today); const spyR1 = spyRet != null ? Math.log(1 + spyRet) : null;
    const ml = {}, rng = {};
    if (mi?.model) for (const [t, o] of outs) { const B = (DAILY.data.get(t) || []).filter(b => b.day < today), fl = o.flow || {};
      if (!fl.open || !fl.hod || B.length < 21) continue; const f = featAt(fl.open, fl.hod, fl.lod, o.spot, (fl.stack || 1) * Q.mean(B.slice(-20).map(b => b.volume)), B, 0, spyR1, new Date(today + "T12:00:00Z").getUTCDay());
      if (f) { ml[t] = mi.models.dir.predict(f.x); rng[t] = { hi: r4(mi.models.hi.predict(f.x)), lo: r4(mi.models.lo.predict(f.x)), big: r4(mi.models.big.predict(f.x)) }; } }
    const ctx = { today, spyRet, ml, rng, mlInfo, learn };
    const items = []; for (const t of tickers) { const o = outs.get(t); if (!o) continue; try { const it = build(o, ctx); if (it) items.push(it); } catch (e) { } }
    const live = { at: new Date().toISOString(), forDay: today, nextDay: nextTradingDay(today), final: false, freezeAt: "15:45 ET", ml: mlInfo, scoring: learn?.active ? "learned" : "default", market: mkt ? { label: mkt.label, tone: mkt.tone, implication: mkt.implication } : null, items };
    fs.writeFileSync(path.join(OUT, "feed", "outlook.json"), JSON.stringify(live));
    if (np.mins >= FREEZE_MIN && np.mins < 965 && !fs.existsSync(path.join(dir, today + ".json"))) {
      fs.writeFileSync(path.join(dir, today + ".json"), JSON.stringify({ ...live, final: true, frozenAt: live.at })); froze = true; }
  }
  // outcomes: score every frozen day against the next trading day's close
  const files = fs.readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort(); const summary = [];
  for (const f of files) { const fp = path.join(dir, f); let snap; try { snap = JSON.parse(fs.readFileSync(fp, "utf8")); } catch { continue; }
    if (!snap.scored) { let changed = false, all = true;
      for (const it of snap.items) { if (it.outcome) continue; const B = DAILY.data.get(it.t); const i0 = B ? B.findIndex(b => b.day === snap.forDay) : -1;
        if (!B || i0 < 0 || !B[i0 + 1] || B[i0 + 1].day === today && np.mins < 965) { all = false; continue; }
        const c0 = B[i0].close, c1 = B[i0 + 1].close, ret = (c1 / c0 - 1) * 100; const dir0 = it.score >= 20 ? 1 : it.score <= -20 ? -1 : 0;
        it.outcome = { day: B[i0 + 1].day, close0: r4(c0), close1: r4(c1), ret: r4(ret), hit: dir0 ? (Math.sign(ret) === dir0) : null, inRange: it.em ? Math.abs(c1 - c0) <= it.em.sd : null,
          brokeHi: B[i0 + 1].high > B[i0].high, brokeLo: B[i0 + 1].low < B[i0].low, big: it.sd20 ? Math.abs(ret) > it.sd20 : null }; changed = true; }
      if (all) snap.scored = true; if (changed || all) fs.writeFileSync(fp, JSON.stringify(snap)); }
    const sc = snap.items.filter(i => i.outcome); const dirn = sc.filter(i => i.outcome.hit != null);
    summary.push({ day: snap.forDay, next: snap.nextDay, n: snap.items.length, scored: sc.length, calls: dirn.length, hits: dirn.filter(i => i.outcome.hit).length,
      bull: snap.items.filter(i => i.score >= 20).length, bear: snap.items.filter(i => i.score <= -20).length, inRange: sc.filter(i => i.outcome.inRange).length,
      strongCalls: dirn.filter(i => Math.abs(i.score) >= 45).length, strongHits: dirn.filter(i => Math.abs(i.score) >= 45 && i.outcome.hit).length }); }
  // confidence buckets (live track record) + live calibration of the range models
  const bk = { strong: [0, 0], medium: [0, 0], weak: [0, 0] }; const cal = { hi: [], lo: [], big: [] };
  for (const f of files) { let sn; try { sn = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch { continue; }
    for (const it of sn.items || []) { const o = it.outcome; if (!o) continue;
      if (o.hit != null) { const a = Math.abs(it.score), b = a >= 45 ? "strong" : a >= 35 ? "medium" : "weak"; bk[b][1]++; if (o.hit) bk[b][0]++; }
      if (it.odds) { cal.hi.push([it.odds.hi, o.brokeHi ? 1 : 0]); cal.lo.push([it.odds.lo, o.brokeLo ? 1 : 0]); if (o.big != null) cal.big.push([it.odds.big, o.big ? 1 : 0]); } } }
  const calOut = Object.fromEntries(Object.entries(cal).map(([k, v]) => { if (v.length < 20) return [k, { n: v.length }]; const p = v.map(x => x[0]), y = v.map(x => x[1]);
    const hiC = v.filter(x => x[0] >= 0.65), loC = v.filter(x => x[0] <= 0.35); return [k, { n: v.length, auc: r4(Q.auc(p, y)), whenHigh: hiC.length ? [hiC.length, r4(Q.mean(hiC.map(x => x[1])))] : null, whenLow: loC.length ? [loC.length, r4(Q.mean(loC.map(x => x[1])))] : null }]; }));
  const tot = summary.reduce((a, s) => ({ calls: a.calls + s.calls, hits: a.hits + s.hits, scored: a.scored + s.scored, inRange: a.inRange + s.inRange, strongCalls: a.strongCalls + s.strongCalls, strongHits: a.strongHits + s.strongHits }), { calls: 0, hits: 0, scored: 0, inRange: 0, strongCalls: 0, strongHits: 0 });
  fs.writeFileSync(path.join(OUT, "feed", "outlook-stats.json"), JSON.stringify({ at: new Date().toISOString(), total: tot, buckets: bk, rangeLive: calOut, learn, days: summary.slice(-40).reverse(), ml: mlInfo }));
  if (files.length) fs.copyFileSync(path.join(dir, files[files.length - 1]), path.join(OUT, "feed", "outlook-final.json"));
  return { froze };
}
module.exports = { _learnFrom: learnFrom, TARGETS, run, build, expectedMove, trainDaily, featAt, DAILY, nextTradingDay };
