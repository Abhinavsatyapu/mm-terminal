// Tops & Bottoms (PAPER ONLY). Finds strong bottoms / tops (turns.js), then asks every other data source whether it agrees.
// Two books are kept so the filter itself can be judged: YES = data agreed, NO = same setups that the data rejected. No order-sending code here.
"use strict";
const fs = require("fs"), path = require("path"); const T = require("./turns"), A = require("./autotrade"), LR = require("./lr");
const fin = Number.isFinite, r4 = x => x == null || !fin(x) ? null : Math.round(x * 1e4) / 1e4;
const RULES = { minSigns: 2, minAgree: 5, minLead: 3, must: ["tape15", "opt"], start: 600, lastEntry: 915, flat: 955, targetR: 2, maxSpreadBp: 10, maxPerDay: 2, cooldownMin: 60, staleMin: 10, feePct: A.RULES.feePct };
const NAMES = { tape15: "Order flow, last 15 min", tape: "Order flow, today", opt: "Options flow, last 30 min, 0DTE to 45 days", far: "Options flow, later expiries", book: "Futures order book", gex: "GEX direction", wall: "Options wall nearby", mkt: "Market breadth", odds: "ML break odds", vwap: "VWAP side", pat: "Live patterns", swing: "Opposite swing is stretched", push: "First-hour push (GAI)" };
/* each source: +1 agrees with the side, -1 disagrees, 0 unclear, null no data. Small readings count as unclear, not as agreement. */
function votes(side, x) {
  const v = {}, q = (k, val, th) => { v[k] = !fin(val) ? null : Math.abs(val) < th ? 0 : Math.sign(val) * side; };
  q("tape15", x.sig15, 0.1); q("tape", x.sigRatio, 0.05); q("opt", x.optGross30 >= 25e3 ? x.optNet30 / x.optGross30 : NaN, 0.15); q("book", x.bookAvg, 0.1); q("gex", x.gex, 0.1); q("mkt", fin(x.breadth) ? x.breadth - 0.5 : NaN, 0.1); q("odds", x.odds && fin(x.odds.hi) && fin(x.odds.lo) ? x.odds.hi - x.odds.lo : NaN, 0.1);
  q("far", x.far && x.far.gross >= 25e3 ? x.far.net / x.far.gross : NaN, 0.15); q("vwap", x.vwap > 0 && x.move > 0 ? (x.spot - x.vwap) / x.move : NaN, 0.05); q("pat", x.pat == null ? NaN : x.pat, 0.3);
  v.swing = !x.swing || !x.swing.dir ? null : !["EXHAUSTION", "EXTREME"].includes(x.swing.stage) ? 0 : x.swing.dir === -side ? 1 : -1; const up = ["HELD", "BUILT"].includes(x.gai?.up?.state), dn = ["HELD", "BUILT"].includes(x.gai?.down?.state); v.push = !x.gai ? null : up === dn ? 0 : (up ? 1 : -1) * side;
  const own = side > 0 ? x.putWall : x.callWall, opp = side > 0 ? x.callWall : x.putWall, d = w => fin(w) && x.move > 0 ? (x.spot - w) * side / x.move : NaN; const a = d(own), b = -d(opp);
  v.wall = !fin(a) && !fin(b) ? null : fin(a) && a >= -0.1 && a <= 0.4 ? 1 : fin(b) && b >= -0.1 && b <= 0.3 ? -1 : 0;
  const ks = Object.values(v); return { v, agree: ks.filter(k => k > 0).length, against: ks.filter(k => k < 0).length, have: ks.filter(k => k != null).length };
}
function verdict(z, V, R = RULES) { // "" = everything agrees
  if (z.n < R.minSigns) return "Too few signs"; if (!z.confirmed) return "Waiting for price to turn";
  for (const k of R.must) if (V.v[k] == null) return `No ${k === "opt" ? "options" : "order"} flow yet`; for (const k of R.must) if (V.v[k] <= 0) return `${k === "opt" ? "Options" : "Order"} flow does not agree`;
  if (V.agree < R.minAgree) return "Too few sources agree"; if (V.agree - V.against < R.minLead) return "Too many sources disagree"; return "";
}
function find(bars, np) { if (!bars) return null; const done = bars.filter(b => b.day < np.day || (b.day === np.day && b.mins + 5 <= np.mins)).filter(b => b.mins >= 570 && b.mins < 960); if (done.length < 1000) return null;
  const d = T.prep(done), i = d.B.length - 1, L = [1, -1].map(s => T.look(d, i, s)).filter(Boolean).sort((a, b) => (b.confirmed - a.confirmed) || b.n - a.n); const b = d.B[i]; return { z: L[0] || null, last: b.close, fresh: b.day === np.day && np.mins - b.mins <= 15 }; }
/* daily learner: once enough setups have closed (traded and skipped), learn which sources really mattered. It may only tighten the filter, and only
   after its picks beat the rest on later trades it had not seen. */
const LEARN = { need: 300 }; const vec = c => [...Object.keys(NAMES).map(k => c.v?.[k] || 0), ...Object.keys(T.EV).map(k => c.ev?.includes(k) ? 1 : 0), c.side];
function learn(closed) { const L = closed.filter(c => c.v && c.ev).sort((a, b) => a.at < b.at ? -1 : 1), o = { have: L.length, need: LEARN.need, on: false }; if (L.length < LEARN.need) return o;
  const days = [...new Set(L.map(c => c.day))], cut = [0.5, 0.6, 0.7, 0.8, 0.9, 1].map(q => days[Math.min(days.length - 1, Math.floor(q * days.length))]); const hit = [], rest = []; const fit = X => LR.fit(X.map(vec), X.map(c => +(c.r > 0)), 0.05);
  for (let i = 0; i < 5; i++) { const tr = L.filter(c => c.day < cut[i]), te = L.filter(c => c.day >= cut[i] && (i === 4 || c.day < cut[i + 1])); if (tr.length < 100 || !te.length) continue; const m = fit(tr), th = LR.quant(tr.map(c => LR.prob(m, vec(c))), 0.7); for (const c of te) (LR.prob(m, vec(c)) >= th ? hit : rest).push(c.r); }
  const s = a => ({ n: a.length, win: r4(a.filter(x => x > 0).length / (a.length || 1)), avgR: r4(a.reduce((x, y) => x + y, 0) / (a.length || 1)) }); const m = fit(L); Object.assign(o, { pick: s(hit), rest: s(rest), th: LR.quant(L.map(c => LR.prob(m, vec(c))), 0.7), m }); o.on = hit.length >= 40 && o.pick.avgR > 0 && o.pick.avgR > o.rest.avgR && o.pick.win > o.rest.win; return o; }
let LN = { day: null, o: null };
let ST = null;
async function load(dir) { if (ST) return ST; let a = null, b = null; try { a = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")); } catch { }
  if (process.env.GITHUB_REPOSITORY && process.env.GITHUB_TOKEN) { const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/contents/feed/turns-state.json?ref=feed`, { headers: { Authorization: "Bearer " + process.env.GITHUB_TOKEN, Accept: "application/vnd.github.raw", "User-Agent": "mm-engine" }, signal: AbortSignal.timeout(15000) });
    if (r.ok) b = await r.json(); else if (r.status !== 404) throw new Error("state restore HTTP " + r.status); }
  const now = new Date().toISOString(); ST = [a, b].filter(Boolean).sort((x, y) => x.at < y.at ? 1 : -1)[0] || { at: now, since: now, open: [], closed: [], mem: {} }; return ST; }

async function run({ outs, b5 = new Map(), tickers, np, OUT, HIST, mkt, now = Date.now(), io = { book: A.book, candles: A.candles } }) {
  const dir = path.join(HIST, "turns"); fs.mkdirSync(dir, { recursive: true }); const st = await load(dir), ol = A.priorOutlook(HIST, np.day), R = RULES; st.mem ||= {};
  const books = new Map(); if (np.trading && np.mins >= 570 && np.mins < 965 || st.open.length) await A.pool(tickers, 8, async t => { const b = await io.book(t); if (b && Math.abs(now - b.t) < 120e3) books.set(t, b); });
  const keep = [], opened = [], closed = [];
  await A.pool(st.open.slice(), 6, async p => { const stale = p.day !== np.day, cut = stale ? p.flatBy : now; let C = []; try { C = await io.candles(p.t, p.checked - 60e3, Math.min(now, p.flatBy)); } catch { keep.push(p); return; }
    let done = A.walk(p, C.filter(c => c.t < cut && c.t + 60e3 <= now)); const b = books.get(p.t), px = !stale && b ? (p.side > 0 ? b.bid : b.ask) : C[C.length - 1]?.c;
    if (!done && (stale || np.mins >= R.flat) && px) done = { px, why: "session end", at: stale ? p.flatBy : now };
    if (done) closed.push(A.close(p, done.px, done.why, done.at)); else { if (px) { p.last = r4(px); p.openR = r4((px - p.entry) * p.side / p.risk); } keep.push(p); } });
  for (const p of st.open) if (!keep.includes(p) && !closed.some(c => c.id === p.id)) keep.push(p);
  st.open = keep; st.closed.push(...closed); st.closed.sort((a, b) => a.exitAt < b.exitAt ? -1 : 1);
  if (LN.day !== np.day) { try { LN = { day: np.day, o: learn(st.closed) }; } catch (e) { LN = { day: np.day, o: { have: st.closed.length, need: LEARN.need, on: false } }; } } const ln = LN.o;
  const clock = !np.trading ? "Market closed" : np.mins < R.start ? "Waits for 10:00 ET" : np.mins > R.lastEntry ? "Too late today" : ""; const table = [];
  for (const t of tickers) { const o = outs.get(t); if (!o) { table.push({ t, status: "No engine data" }); continue; } let f = null; try { f = find(b5.get(t), np); } catch { }
    const b = books.get(t), M = st.mem[t] && st.mem[t].day === np.day ? st.mem[t] : (st.mem[t] = { day: np.day, opt: [], bk: [] }); const od = o.optFlow?.day, gross = od ? od.callAsk + od.callBid + od.putAsk + od.putBid : null;
    if (od) { const ex = o.optFlow.exp || {}; M.opt.push([now, Math.round(od.net), Math.round(gross), ...["d0", "d7", "d45"].flatMap(k => ex[k] || [0, 0])]); M.opt = M.opt.filter(e => e.length === 9 && now - e[0] <= 35 * 60e3); } if (b) { M.bk.push([now, r4(b.imb)]); M.bk = M.bk.filter(e => now - e[0] <= 10 * 60e3); }
    const x = A.inputs(o, ol.get(t), b, mkt), o0 = M.opt[0], o1 = M.opt[M.opt.length - 1]; // options flow = change over the last 30 minutes; order book = average of the last 10 minutes, so one flash quote cannot decide
    if (!(x.move > 0) && f?.z) x.move = f.z.move; Object.assign(x, { optNet30: o1 ? o1[1] - o0[1] : NaN, optGross30: o1 ? o1[2] - o0[2] : NaN, bookAvg: M.bk.length >= 2 ? M.bk.reduce((a, e) => a + e[1], 0) / M.bk.length : NaN, callWall: o.map?.callWall, putWall: o.map?.putWall, far: o.far, swing: o.cycles?.live, gai: o.gai });
    const by = o1 ? { d0: [o1[3] - o0[3], o1[4] - o0[4]], d7: [o1[5] - o0[5], o1[6] - o0[6]], d45: [o1[7] - o0[7], o1[8] - o0[8]], far: o.far ? [o.far.net, o.far.gross] : null } : null;
    if (by) { const E = new Set((o.expTab || []).map(e => e.dte <= 0 ? "d0" : e.dte <= 7 ? "d7" : "d45")); by.none = o.expTab?.length ? ["d0", "d7", "d45"].filter(k => !E.has(k)) : []; by.farN = o.far?.sweeps || 0; }
    const z = f?.z, V = z ? votes(z.side, x) : null, pos = st.open.filter(p => p.t === t); const row = { t, px: r4(b ? b.mid : o.spot), spr: b ? r4(b.spr) : null };
    if (!z) { table.push({ ...row, status: !f ? "Not enough history" : "No top or bottom" }); continue; }
    const px = b ? (z.side > 0 ? b.ask : b.bid) : o.spot, risk = T.stopFor(z, f.last), lv = { stop: r4(px - z.side * risk), target: r4(px + z.side * R.targetR * risk), risk: r4(risk), rr: R.targetR }; let why = verdict(z, V); if (!why && ln.on && LR.prob(ln.m, vec({ v: V.v, ev: z.ev, side: z.side })) < ln.th) why = "Learned filter says no"; let status = clock || (!f.fresh ? "Data not fresh" : why);
    if (!clock && f.fresh && z.confirmed && z.n >= R.minSigns) { const bk = why ? "NO" : "YES", today = st.closed.filter(c => c.t === t && c.day === np.day && c.book === bk), lastEx = Math.max(0, ...today.map(c => Date.parse(c.exitAt)));
      const block = pos.some(p => p.book === bk) ? "In trade" : !b ? "No futures price" : now - Date.parse(o.at) > R.staleMin * 60e3 || !o.flow?.rows?.length ? "Data not fresh" : b.spr > R.maxSpreadBp ? "Spread too wide" : today.length >= R.maxPerDay ? "Daily limit reached" : now - lastEx < R.cooldownMin * 60e3 ? "Cooling down" : "";
      if (!block) { const p = { id: `${bk}-${t}-${now}`, book: bk, t, side: z.side, day: np.day, at: new Date(now).toISOString(), entry: r4(px), ...lv, ev: z.ev, v: V.v, agree: V.agree, against: V.against, reject: why || null, inp: { sig15: r4(x.sig15), day: r4(x.sigRatio), on: r4(x.optNet30), og: r4(x.optGross30), bk: r4(x.bookAvg), gex: r4(x.gex), br: r4(x.breadth), pat: r4(x.pat), vw: r4((x.spot - x.vwap) / x.move), swing: x.swing?.stage, exp: by, cw: r4(x.callWall), pw: r4(x.putWall), spot: r4(x.spot), move: r4(x.move), odds: x.odds ? [x.odds.hi, x.odds.lo] : null, skew: r4(o.iv?.skew), ivf: r4(o.iv?.front), rvol: r4(o.flow?.rvol5), flow: r4(z.flow) }, spr: r4(b.spr), checked: Math.ceil(now / 60e3) * 60e3, flatBy: now + (R.flat - np.mins) * 60e3, last: r4(z.side > 0 ? b.bid : b.ask), openR: r4(((z.side > 0 ? b.bid : b.ask) - px) * z.side / risk), mfe: 0, mae: 0 }; st.open.push(p); opened.push(p); }
      else if (!why) status = block; }
    const mine = st.open.find(p => p.t === t && p.book === "YES"); if (mine) status = mine.side > 0 ? "In long" : "In short";
    table.push({ ...row, side: z.side, ev: z.ev, n: z.n, confirmed: z.confirmed, trigger: r4(z.trigger), edge: r4(z.edge), v: V.v, exp: by, agree: V.agree, against: V.against, ...(mine ? { entry: mine.entry, stop: mine.stop, target: mine.target } : { entry: r4(px), stop: lv.stop, target: lv.target }), status }); }
  st.at = new Date(now).toISOString(); st.closed = st.closed.slice(-5000); const feed = path.join(OUT, "feed"); fs.mkdirSync(feed, { recursive: true }); const js = JSON.stringify(st); fs.writeFileSync(path.join(dir, "state.json"), js); fs.writeFileSync(path.join(feed, "turns-state.json"), js);
  const by = k => st.closed.filter(c => c.book === k); fs.writeFileSync(path.join(feed, "turns.json"), JSON.stringify({ at: st.at, since: st.since, paper: true, rules: R, names: NAMES, signs: T.EV, learn: { have: st.closed.length, need: ln.need, on: ln.on, pick: ln.pick, rest: ln.rest }, session: np, open: st.open, closed: st.closed.slice(-300).reverse(), stats: { YES: A.stats(by("YES")), NO: A.stats(by("NO")) }, table }));
  return { opened: opened.length, closed: closed.length, open: st.open.length };
}
module.exports = { run, learn, votes, verdict, find, RULES, NAMES, _reset: () => { ST = null; } };
