// Auto Trader (PAPER ONLY). Every engine cycle: score each ticker from all dashboard data, open simulated futures longs/shorts
// with a stop loss and target, and manage them on 1-minute Hyperliquid candles. There is no order-sending code in this file.
"use strict";
const fs = require("fs"), path = require("path");
const Q = require("../src/core.js"); const AD = require("./accdist");
const HL = "https://api.hyperliquid.xyz/info";
const fin = Number.isFinite, clamp = (x, a = -1, b = 1) => Math.max(a, Math.min(b, x));
const r4 = x => x == null || !fin(x) ? null : Math.round(x * 1e4) / 1e4;
const RULES = { minScore: 35, minAgree: 4, start: 600, lastEntry: 915, flat: 955, stopMove: 0.5, targetR: 2, minR: 1.5, maxSpreadBp: 10, feePct: 0.05, flip: 20, maxPerDay: 2, cooldownMin: 30, staleMin: 10 };
const NAMES = { gex: "GEX", tape: "Order flow (day)", tape15: "Order flow (15 min)", opt: "Options flow", vwap: "VWAP", odds: "ML break odds", pat: "Patterns", mkt: "Market breadth", book: "Futures order book" };
const W = { gex: 20, tape: 15, tape15: 12, opt: 15, vwap: 10, odds: 8, pat: 8, mkt: 7, book: 5 };

/* inputs → score −100…+100. A few missing inputs are re-weighted; with less than 70 of 100 weight available the score shrinks instead of looking certain. */
function score(x) {
  const v = {};
  if (fin(x.gex)) v.gex = Math.abs(x.gex) >= 0.1 ? clamp(x.gex / 0.4) : 0;
  if (fin(x.sigRatio)) v.tape = clamp(x.sigRatio * 3);
  if (fin(x.sig15)) v.tape15 = clamp(x.sig15 * 2);
  if (fin(x.optNet) && x.optGross > 5e4) v.opt = clamp(x.optNet / x.optGross * 2);
  if (fin(x.vwap) && x.vwap > 0 && x.move > 0) v.vwap = clamp((x.spot - x.vwap) / (0.3 * x.move));
  if (x.odds && fin(x.odds.hi) && fin(x.odds.lo)) v.odds = clamp((x.odds.hi - x.odds.lo) * 2);
  if (fin(x.pat)) v.pat = clamp(x.pat);
  if (fin(x.breadth)) v.mkt = clamp((x.breadth - 0.5) * 2.5);
  if (fin(x.book)) v.book = clamp(x.book);
  const ks = Object.keys(v), have = ks.reduce((a, k) => a + W[k], 0), tw = Math.max(70, have); if (!have) return { score: 0, agree: 0, v };
  const s = Math.round(ks.reduce((a, k) => a + W[k] * v[k], 0) / tw * 100);
  return { score: s, agree: ks.filter(k => Math.abs(v[k]) > 0.15 && Math.sign(v[k]) === Math.sign(s)).length, v: Object.fromEntries(ks.map(k => [k, r4(v[k])])) };
}
/* stop = half of the expected daily move; target = 2R, pulled in front of an options wall when that still leaves ≥1.5R */
function levels(side, entry, move, map = {}) {
  const risk = RULES.stopMove * move; let target = entry + side * RULES.targetR * risk, why = "2 × risk";
  const wall = side > 0 ? map.callWall : map.putWall;
  if (fin(wall)) { const d = (wall - entry) * side; if (d >= RULES.minR * risk && d < RULES.targetR * risk) { target = wall; why = side > 0 ? "call wall" : "put wall"; } }
  return { stop: r4(entry - side * risk), target: r4(target), risk: r4(risk), rr: r4(Math.abs(target - entry) / risk), why };
}
/* walk 1-min candles {t,o,h,l,c}; stop is assumed first when both are touched in one candle */
function walk(p, candles) {
  for (const c of candles) { if (c.t < p.checked) continue; p.checked = c.t + 1;
    const f = p.side > 0 ? (c.h - p.entry) / p.risk : (p.entry - c.l) / p.risk, a = p.side > 0 ? (c.l - p.entry) / p.risk : (p.entry - c.h) / p.risk;
    p.mfe = r4(Math.max(p.mfe || 0, f)); p.mae = r4(Math.min(p.mae || 0, a));
    if (p.side > 0 ? c.l <= p.stop : c.h >= p.stop) return { px: p.side > 0 ? Math.min(p.stop, c.o) : Math.max(p.stop, c.o), why: "stop", at: c.t };
    if (p.side > 0 ? c.h >= p.target : c.l <= p.target) return { px: p.target, why: "target", at: c.t }; }
  return null;
}
// two separate paper books: AD = confirmed accumulation / distribution, ALL = every dashboard signal combined
const BOOKS = { AD: "Accumulation / Distribution", ALL: "All signals" };
function adOf(bars, np) { if (!bars) return null; const done = bars.filter(b => b.day < np.day || (b.day === np.day && b.mins + 5 <= np.mins)); if (done.length < 1000) return null; const d = AD.prep(done), last = d.B[d.B.length - 1]; const a = AD.detect(d); return { ...a, day: last.day, mins: last.mins, fresh: last.day === np.day && np.mins - last.mins <= 15 }; }
const adOut = a => a && { phase: a.phase, side: a.side, age: a.age ?? null, z: r4(a.z), px: r4(a.px), lo: r4(a.lo), hi: r4(a.hi), trigger: r4(a.trigger), confirmed: !!a.confirmed, mins: a.mins, day: a.day };
function close(p, px, why, at) { const gross = (px - p.entry) * p.side, fee = (px + p.entry) * RULES.feePct / 100; return { ...p, exit: r4(px), exitAt: new Date(at).toISOString(), why, pnl: r4(gross - fee), r: r4((gross - fee) / p.risk), pct: r4((gross - fee) / p.entry * 100) }; }
function stats(T) {
  const f = X => { if (!X.length) return { n: 0 }; const w = X.filter(t => t.r > 0), gp = w.reduce((a, t) => a + t.r, 0), gl = -X.filter(t => t.r <= 0).reduce((a, t) => a + t.r, 0); return { n: X.length, win: r4(w.length / X.length), sumR: r4(gp - gl), avgR: r4((gp - gl) / X.length), pf: gl > 0 ? r4(gp / gl) : null, stop: X.filter(t => t.why === "stop").length, target: X.filter(t => t.why === "target").length }; };
  const days = [...new Set(T.map(t => t.day))].sort(); let cum = 0, pk = 0, dd = 0; const curve = days.map(d => { const s = T.filter(t => t.day === d).reduce((a, t) => a + t.r, 0); cum += s; pk = Math.max(pk, cum); dd = Math.min(dd, cum - pk); return [d, r4(s), r4(cum)]; });
  return { all: f(T), long: f(T.filter(t => t.side > 0)), short: f(T.filter(t => t.side < 0)), days: days.length, curve: curve.slice(-90), maxDD: r4(dd) };
}

/* ---------- live data ---------- */
async function hl(body) { const r = await fetch(HL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error("HL " + r.status); return r.json(); }
async function book(t) { const b = await hl({ type: "l2Book", coin: "xyz:" + t }); if (!b || !b.levels) return null; const [B, A] = b.levels.map(s => s.map(l => [+l.px, +l.sz])); if (!B.length || !A.length) return null;
  const d = s => s.slice(0, 10).reduce((a, l) => a + l[0] * l[1], 0), x = d(B), y = d(A); return { bid: B[0][0], ask: A[0][0], mid: (B[0][0] + A[0][0]) / 2, spr: (A[0][0] / B[0][0] - 1) * 1e4, imb: (x - y) / (x + y), t: b.time }; }
async function candles(t, from, to) { const c = await hl({ type: "candleSnapshot", req: { coin: "xyz:" + t, interval: "1m", startTime: from, endTime: to } }); return (c || []).map(k => ({ t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c })).sort((a, b) => a.t - b.t); }
async function pool(list, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) { const x = list[i++]; try { await fn(x); } catch { } } })); }

/* ---------- state: newest of history file and the last published feed (survives engine restarts) ---------- */
let ST = null;
async function load(dir) {
  if (ST) return ST; let a = null, b = null; try { a = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")); } catch { }
  if (process.env.GITHUB_REPOSITORY && process.env.GITHUB_TOKEN) {
    const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/contents/feed/autotrade-state.json?ref=feed`, { headers: { Authorization: "Bearer " + process.env.GITHUB_TOKEN, Accept: "application/vnd.github.raw", "User-Agent": "mm-engine" }, signal: AbortSignal.timeout(15000) });
    if (r.ok) b = await r.json(); else if (r.status !== 404) throw new Error("state restore HTTP " + r.status); } // do not trade on a possibly outdated state
  ST = [a, b].filter(Boolean).sort((x, y) => x.at < y.at ? 1 : -1)[0] || { at: new Date().toISOString(), since: new Date().toISOString(), open: [], closed: [] }; return ST;
}
function priorOutlook(HIST, today) { try { const d = path.join(HIST, "outlook"), f = fs.readdirSync(d).filter(x => /^\d{4}-\d{2}-\d{2}\.json$/.test(x) && x.slice(0, 10) < today).sort().pop(); return new Map(JSON.parse(fs.readFileSync(path.join(d, f), "utf8")).items.map(i => [i.t, i])); } catch { return new Map(); } }
function inputs(o, ol, bk, mkt) {
  const fl = o.flow || {}, od = o.optFlow?.day; const move = ol?.em?.move || (o.cycles?.profile?.all?.p50 ? o.spot * o.cycles.profile.all.p50 / 100 : null);
  let pat = null; try { const rows = fl.rows || []; if (rows.length > 3) { const B = rows.map((r, i) => ({ mins: r[0], c: r[1], v: r[2], rvol: r[3], sig: r[4], h: r[6] ?? r[1], l: r[7] ?? r[1], o: r[8] ?? (i ? rows[i - 1][1] : r[1]) })); pat = Q.detectPatterns(B, { pdh: fl.pdh, pdl: fl.pdl, vwap: fl.vwap }).filter(e => e.mins >= B[B.length - 1].mins - 60).reduce((a, e) => a + e.bias * e.strength, 0) / 1.5; } } catch { }
  return { gex: o.gex?.norm, sigRatio: fl.sigRatio, sig15: fl.sig15Ratio, optNet: od?.net, optGross: od ? od.callAsk + od.callBid + od.putAsk + od.putBid : 0, spot: fl.last ?? o.spot, vwap: fl.vwap, move, odds: ol?.odds, pat, breadth: mkt?.breadth?.aboveVwap, book: bk?.imb };
}

async function run({ outs, b5 = new Map(), tickers, np, OUT, HIST, mkt, now = Date.now(), io = { book, candles } }) {
  const dir = path.join(HIST, "autotrade"); fs.mkdirSync(dir, { recursive: true }); const st = await load(dir); const ol = priorOutlook(HIST, np.day), R = RULES;
  const books = new Map(); if (np.trading && np.mins >= 240 && np.mins < 965 || st.open.length) await pool(tickers, 8, async t => { const b = await io.book(t); if (b && Math.abs(now - b.t) < 120e3) books.set(t, b); });
  // 1) manage open positions on every 1-min candle since the last check
  const keep = [], opened = [], closed = []; const sig = new Map(), ads = new Map(); for (const t of tickers) { try { const a = adOf(b5.get(t), np); if (a) ads.set(t, a); } catch { } }
  for (const t of tickers) { const o = outs.get(t); if (!o) continue; const x = inputs(o, ol.get(t), books.get(t), mkt); sig.set(t, { x, s: score(x) }); }
  await pool(st.open.slice(), 6, async p => { let done = null; const stale = p.day !== np.day;
    const cutoff = stale ? p.flatBy : now; let C = []; try { C = await io.candles(p.t, p.checked - 60e3, Math.min(now, p.flatBy)); } catch { keep.push(p); return; }
    done = walk(p, C.filter(c => c.t < cutoff && c.t + 60e3 <= now)); const b = books.get(p.t); const lastC = C[C.length - 1]; const px = !stale && b ? (p.side > 0 ? b.bid : b.ask) : lastC?.c;
    if (!done && (stale || np.mins >= R.flat) && px) done = { px, why: "session end", at: stale ? p.flatBy : now };
    const s = sig.get(p.t)?.s; const fresh = outs.get(p.t) && now - Date.parse(outs.get(p.t).at) < R.staleMin * 60e3;
    if (!done && !stale && b && fresh && s && (p.book === "AD" ? ads.get(p.t)?.fresh && ads.get(p.t).side === -p.side && ads.get(p.t).confirmed : s.score * p.side <= -R.flip)) done = { px, why: "signal reversed", at: now };
    if (done) closed.push(close(p, done.px, done.why, done.at)); else { if (px) { p.last = r4(px); p.openR = r4((px - p.entry) * p.side / p.risk); } keep.push(p); } });
  st.open = keep; st.closed.push(...closed); st.closed.sort((a, b) => a.exitAt < b.exitAt ? -1 : 1);
  // 2) look at every ticker, once per book, and open new positions
  const table = [];
  const gate = (bk, t, o, b, side, lv) => { // reasons that apply to both books; "" = clear to trade
    const today = st.closed.filter(c => c.t === t && c.day === np.day && c.book === bk), lastEx = Math.max(0, ...today.map(c => Date.parse(c.exitAt))); const stage = o.cycles?.live;
    if (!b) return "No futures price"; if (now - Date.parse(o.at) > R.staleMin * 60e3 || !o.flow?.rows?.length) return "Data not fresh"; if (b.spr > R.maxSpreadBp) return "Spread too wide"; if (!lv || lv.rr < R.minR) return "Reward too small";
    if (stage && stage.dir === side && ["EXHAUSTION", "EXTREME"].includes(stage.stage)) return "Move is stretched"; if (today.length >= R.maxPerDay) return "Daily limit reached"; if (now - lastEx < R.cooldownMin * 60e3) return "Cooling down"; return ""; };
  const clock = !np.trading ? "Market closed" : np.mins < R.start ? "Waits for 10:00 ET" : np.mins > R.lastEntry ? "Too late today" : "";
  const open = (bk, t, side, px, b, lv, s, x, a) => { const p = { id: `${bk}-${t}-${now}`, book: bk, t, side, day: np.day, at: new Date(now).toISOString(), entry: r4(px), ...lv, score: s.score, agree: s.agree, v: s.v, ad: adOut(a), spr: r4(b.spr), move: r4(x.move), checked: Math.ceil(now / 60e3) * 60e3, flatBy: now + (R.flat - np.mins) * 60e3, last: r4(side > 0 ? b.bid : b.ask), openR: r4(((side > 0 ? b.bid : b.ask) - px) * side / lv.risk), mfe: 0, mae: 0 }; st.open.push(p); opened.push(p); return side > 0 ? "In long" : "In short"; };
  for (const t of tickers) { const o = outs.get(t), g = sig.get(t), b = books.get(t), a = ads.get(t); if (!o || !g) { table.push({ t, ALL: { status: "No engine data" }, AD: { status: "No engine data" } }); continue; }
    const { x, s } = g, row = { t, px: r4(b ? b.mid : o.spot), live: !!b, spr: b ? r4(b.spr) : null, score: s.score, agree: s.agree, v: s.v, ad: adOut(a) }; const at = side => b ? (side > 0 ? b.ask : b.bid) : o.spot;
    for (const bk of ["AD", "ALL"]) { const pos = st.open.find(p => p.t === t && p.book === bk); const side = pos ? pos.side : bk === "AD" ? a?.side || 0 : s.score >= 0 ? 1 : -1; const px = side ? at(side) : null; let lv = null;
      if (side && px && x.move) { if (bk === "ALL") lv = levels(side, px, x.move, o.map); else { const risk = AD.stopFor(a?.side ? a : { side, lo: px, hi: px }, px, x.move); lv = { stop: r4(px - side * risk), target: r4(px + side * R.targetR * risk), risk: r4(risk), rr: R.targetR, why: "2 × risk" }; } }
      let status = pos ? (side > 0 ? "In long" : "In short") : clock; if (pos) lv = pos;
      if (!status && bk === "AD") status = !a ? "Not enough history" : !a.fresh ? "Data not fresh" : !a.side ? "No clear phase" : !a.confirmed ? "Waiting for price to confirm" : s.score * a.side < 0 ? "Other signals disagree" : "";
      if (!status && bk === "ALL") status = Math.abs(s.score) < R.minScore ? "Signal too weak" : s.agree < R.minAgree ? "Too few signals agree" : "";
      if (!status) status = gate(bk, t, o, b, side, lv) || open(bk, t, side, px, b, lv, s, x, a);
      row[bk] = { side, entry: r4(pos ? pos.entry : px), stop: lv?.stop ?? null, target: lv?.target ?? null, rr: lv?.rr ?? null, status }; }
    table.push(row); }
  st.at = new Date(now).toISOString(); st.closed = st.closed.slice(-5000);
  const feed = path.join(OUT, "feed"); fs.mkdirSync(feed, { recursive: true }); const js = JSON.stringify(st); fs.writeFileSync(path.join(dir, "state.json"), js); fs.writeFileSync(path.join(feed, "autotrade-state.json"), js);
  fs.writeFileSync(path.join(feed, "autotrade.json"), JSON.stringify({ at: st.at, since: st.since, paper: true, rules: R, names: NAMES, weights: W, session: np, open: st.open, closed: st.closed.slice(-400).reverse(), books: BOOKS, stats: Object.fromEntries(Object.keys(BOOKS).map(k => [k, stats(st.closed.filter(c => c.book === k))])), table: table.sort((a, b) => Math.abs(b.score || 0) - Math.abs(a.score || 0)) }));
  return { opened: opened.length, closed: closed.length, open: st.open.length };
}
module.exports = { run, score, levels, walk, close, stats, inputs, priorOutlook, pool, book, candles, RULES, W, _reset: () => { ST = null; } };
