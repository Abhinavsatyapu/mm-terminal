// MM-Terminal data engine (runs on GitHub Actions).
// Same sources as the QuantSignal portal: Nasdaq option book (primary) -> Yahoo options (fallback),
// Yahoo 1-min / 5-min bars for RVOL, signed tape, VWAP and GAI ignitions. GEX / MAP math is the
// portal's own terrain-math.js. Output: one JSON per ticker in ./out/feed, read by the terminal.
"use strict";
const fs = require("fs"), path = require("path");
const keyless = require("./vendor/keyless");
const M = require("./vendor/terrain-math");
const { nyParts } = require("./vendor/simbroker");
const outlook = require("./outlook");
const cycles = require("./cycles");
const autotrade = require("./autotrade");
const indexdip = require("./indexdip");
const turntrade = require("./turntrade");
const mldip = require("./mldip"); const FUNDS = new Set("SPY QQQ IWM SMH XLE XBI KRE TLT EWY EWZ EWJ EWT MAGS URNM DRAM SOXL SOXS KORU MUU TQQQ".split(" "));
const farexp = require("./farexp"); const FAR_DATES = new Map();
const OUTS = new Map(), B5 = new Map();

const OUT = process.env.OUT_DIR || path.join(__dirname, "..", "out");
const HIST = process.env.HIST_DIR || path.join(__dirname, "..", "history");
const STATE = process.env.STATE_DIR || path.join(__dirname, "..", "state");
const TICKERS = (process.env.MM_TICKERS || fs.readFileSync(path.join(__dirname, "tickers.txt"), "utf8")).split(/[\s,]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
const UA = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36", Accept: "application/json" };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// a damaged state file must never stop a ticker: it is ignored and rewritten
const readJ = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const r4 = x => x == null || !isFinite(x) ? null : Math.round(x * 1e4) / 1e4;
fs.mkdirSync(path.join(OUT, "feed"), { recursive: true }); fs.mkdirSync(HIST, { recursive: true }); fs.mkdirSync(STATE, { recursive: true });

async function yahoo(sym, range, interval) {
  let last;
  for (const host of ["query1", "query2"]) for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=${range}&interval=${interval}&includePrePost=false`, { headers: UA, signal: AbortSignal.timeout(15000) });
      if (r.status === 429) { await sleep(2000 * (i + 1)); last = new Error("Yahoo 429"); continue; }
      if (!r.ok) throw new Error("Yahoo HTTP " + r.status);
      const j = await r.json(), res = j.chart && j.chart.result && j.chart.result[0];
      if (!res || !res.timestamp) throw new Error("Yahoo empty " + sym + " " + interval);
      const q = res.indicators.quote[0];
      return res.timestamp.map((t, k) => { const p = nyParts(t * 1000); return { t: t * 1000, day: p.day, mins: p.mins, open: q.open[k], high: q.high[k], low: q.low[k], close: q.close[k], volume: q.volume[k] || 0 }; })
        .filter(b => b.close > 0 && (interval === "1d" || (b.mins >= 570 && b.mins < 960)));
    } catch (e) { last = e; }
  }
  throw last;
}
const bsGamma = (S, K, T, iv) => { if (!(S > 0 && K > 0 && T > 0 && iv > 0)) return 0; const d1 = (Math.log(S / K) + (0.04 + iv * iv / 2) * T) / (iv * Math.sqrt(T)); return Math.exp(-d1 * d1 / 2) / Math.sqrt(2 * Math.PI) / (S * iv * Math.sqrt(T)); };

/* Yahoo v7 option chain with Yahoo's normal cookie + crumb session (the flow your OSIT backend uses from GitHub Actions) */
const YH = { cookie: null, crumb: null, at: 0 };
async function yahooSession(force = false) {
  if (!force && YH.crumb && Date.now() - YH.at < 30 * 60e3) return YH;
  const r1 = await fetch("https://fc.yahoo.com/", { headers: { "User-Agent": UA["User-Agent"], Accept: "text/html,*/*" }, redirect: "manual", signal: AbortSignal.timeout(10000) }).catch(() => null);
  const sc = r1 && (r1.headers.getSetCookie ? r1.headers.getSetCookie() : [r1.headers.get("set-cookie")]).filter(Boolean).map(c => c.split(";")[0]).join("; ");
  const r2 = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", { headers: { "User-Agent": UA["User-Agent"], Accept: "*/*", Cookie: sc || "" }, signal: AbortSignal.timeout(10000) });
  const crumb = (await r2.text()).trim(); if (r2.status !== 200 || !crumb || crumb.length > 40 || crumb.includes("<")) throw new Error("Yahoo crumb HTTP " + r2.status);
  Object.assign(YH, { cookie: sc, crumb, at: Date.now() }); return YH;
}
async function yahooOpt(t, date) {
  for (let i = 0; i < 2; i++) { const s2 = await yahooSession(i > 0);
    const r = await fetch(`https://query2.finance.yahoo.com/v7/finance/options/${encodeURIComponent(t)}?crumb=${encodeURIComponent(s2.crumb)}${date ? "&date=" + date : ""}`, { headers: { "User-Agent": UA["User-Agent"], Accept: "*/*", Cookie: s2.cookie || "" }, signal: AbortSignal.timeout(12000) });
    if (r.status === 401 || r.status === 403) continue; if (r.status === 429) { await sleep(1500); continue; } if (!r.ok) throw new Error("Yahoo options HTTP " + r.status);
    const j = await r.json(); const res = j.optionChain && j.optionChain.result && j.optionChain.result[0]; if (!res) throw new Error("Yahoo: empty chain"); return res; }
  throw new Error("Yahoo options refused");
}
async function yahooChain(t) {
  const first = await yahooOpt(t); const S = first.quote && (first.quote.regularMarketPrice || first.quote.postMarketPrice); if (!(S > 0)) throw new Error("Yahoo: no price");
  const now = Date.now(), lim = now + 45 * 864e5; const dates = (first.expirationDates || []).filter(d => d * 1000 + 20 * 36e5 > now && d * 1000 <= lim).slice(0, 4);
  FAR_DATES.set(t, (first.expirationDates || []).filter(d => d * 1000 + 20 * 36e5 > now && !dates.includes(d)));
  const blocks = []; for (const d of dates) { try { const res = d === (first.expirationDates || [])[0] && first.options && first.options[0] ? first : await yahooOpt(t, d); if (res.options && res.options[0]) blocks.push([d, res.options[0]]); } catch (e) { if (!blocks.length) throw e; } }
  const legs = blocks.flatMap(([d, b]) => yahooLegs(d, b));
  if (legs.length < 20) throw new Error("Yahoo: chain too small (" + legs.length + ")");
  return { spot: S, source: `Yahoo options (~15 min delayed) · ${blocks.length} expiries ≤45d`, legs };
}
function yahooLegs(d, b) { const legs = []; { const expIso = new Date(d * 1000).toISOString().slice(0, 10), exp = Date.parse(expIso + "T21:00:00Z");
    for (const [cp, rows] of [["C", b.calls || []], ["P", b.puts || []]]) for (const o of rows) { const bid = +o.bid || 0, ask = +o.ask || 0;
      legs.push({ cp, K: +o.strike, exp, expIso, oi: +o.openInterest || 0, vol: +o.volume || 0, bid, ask, last: +o.lastPrice || 0, lastAt: (+o.lastTradeDate || 0) * 1000, mid: bid > 0 && ask >= bid ? (bid + ask) / 2 : +o.lastPrice || 0, iv: +o.impliedVolatility || null }); } }
  return legs;
}
async function cboeChain(t) { // Cboe delayed quotes: full chain incl. greeks, ~15 min delayed, CDN (works from GitHub runners)
  const r = await fetch(`https://cdn.cboe.com/api/global/delayed_quotes/options/${t}.json`, { headers: UA, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error("Cboe HTTP " + r.status); const j = await r.json(), d = j.data || {}; const S = +d.current_price || +d.close; if (!(S > 0)) throw new Error("Cboe: no price");
  const lim = Date.now() + 45 * 864e5, legs = [];
  for (const o of d.options || []) { const m = /^([A-Z.]+?)(\d{6})([CP])(\d{8})$/.exec(o.option || ""); if (!m) continue;
    const expIso = `20${m[2].slice(0, 2)}-${m[2].slice(2, 4)}-${m[2].slice(4, 6)}`, exp = Date.parse(expIso + "T21:00:00Z"); if (exp > lim || exp < Date.now()) continue;
    const bid = +o.bid || 0, ask = +o.ask || 0; legs.push({ cp: m[3], K: +m[4] / 1000, exp, expIso, oi: +o.open_interest || 0, vol: +o.volume || 0, bid, ask, mid: bid > 0 && ask >= bid ? (bid + ask) / 2 : +o.last_trade_price || 0, iv: +o.iv || null }); }
  if (legs.length < 20) throw new Error("Cboe: chain too small (" + legs.length + ")");
  return { spot: S, source: "Cboe delayed quotes (~15 min) · full chain ≤45d", legs };
}
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rj) => setTimeout(() => rj(new Error(what + " timeout " + ms / 1000 + "s")), ms))]);
async function chainOf(t, diag) {
  try { return await yahooChain(t); } catch (e) { diag.push("yahoo: " + e.message); }
  try { return await cboeChain(t); } catch (e) { diag.push("cboe: " + e.message); }
  try {
    const b = await withTimeout(keyless.optionsBook(t, 45), 20000, "Nasdaq book");
    return { spot: b.spot, source: b.source + (diag.length ? " (" + diag.join("; ") + ")" : ""), legs: b.legs.map(l => ({ cp: l.cp, K: l.strike, exp: l.exp, expIso: new Date(l.exp).toISOString().slice(0, 10), oi: l.oi || 0, vol: l.vol || 0, bid: l.bid, ask: l.ask, mid: l.bid > 0 && l.ask >= l.bid ? (l.bid + l.ask) / 2 : l.last, iv: l.iv })) };
  } catch (e) { diag.push("nasdaq: " + e.message); throw new Error(diag.join(" | ")); }
}
function gexOf(chain, now) { // portal convention: dealers long calls / short puts; norm = net / gross ∈ [−1, 1]
  let call = 0, put = 0; const S = chain.spot;
  for (const o of chain.legs) { if (!(o.oi > 0) || o.exp < now) continue; const T = Math.max((o.exp - now) / 365 / 864e5, 1 / 365); const d = bsGamma(S, o.K, T, o.iv) * o.oi * 100 * S * S * 0.01; if (o.cp === "C") call += d; else put += d; }
  const gross = call + put; return gross > 0 ? { net: call - put, call, put, norm: (call - put) / gross } : null;
}
function slotStats(bars5, today) {
  const prior = bars5.filter(b => b.day < today); const days = [...new Set(prior.map(b => b.day))].sort().slice(-20); const keep = new Set(days);
  const bySlot = new Map(), byDay = new Map();
  for (const b of prior) { if (!keep.has(b.day)) continue; (bySlot.get(b.mins) || bySlot.set(b.mins, []).get(b.mins)).push(b.volume);
    const d = byDay.get(b.day) || { v: 0, hi: -Infinity, lo: Infinity, c: null }; d.v += b.volume; d.hi = Math.max(d.hi, b.high); d.lo = Math.min(d.lo, b.low); d.c = b.close; byDay.set(b.day, d); }
  const slots = new Map(); for (const [m, vs] of bySlot) { const mu = vs.reduce((a, b) => a + b, 0) / vs.length, sd = Math.sqrt(vs.reduce((a, b) => a + (b - mu) ** 2, 0) / Math.max(1, vs.length - 1)); slots.set(m, { mean: mu, sd }); }
  const last = byDay.get(days[days.length - 1]);
  return { slots, sessions: days.length, pdh: last && last.hi, pdl: last && last.lo, pdc: last && last.c, avgDay: byDay.size ? [...byDay.values()].reduce((a, d) => a + d.v, 0) / byDay.size : null };
}
function tape(bars1, prevClose) { let last = prevClose, sign = 0; return bars1.map(b => { const s = last == null ? 0 : Math.sign(b.close - last); if (s) sign = s; last = b.close; return { ...b, sig: sign * b.volume }; }); }
function fives(b1) { const m = new Map(); for (const b of b1) { const k = Math.floor(b.mins / 5) * 5; const o = m.get(k) || { mins: k, open: b.open, high: -Infinity, low: Infinity, close: null, volume: 0, sig: 0, n: 0 }; o.high = Math.max(o.high, b.high); o.low = Math.min(o.low, b.low); o.close = b.close; o.volume += b.volume; o.sig += b.sig || 0; o.n++; m.set(k, o); } return [...m.values()].sort((a, b) => a.mins - b.mins); }
const mirror = (bars, open) => bars.map(b => ({ ...b, close: open * open / b.close, high: open * open / b.low, low: open * open / b.high, open: open * open / b.open }));

async function one(t, ctxSpy, now, uw) {
  const np = nyParts(now), today = np.day;
  const diag = []; let chain; try { chain = await chainOf(t, diag); } catch (e) { chain = { spot: null, source: "no option chain — " + e.message, legs: [] }; }
  if (!chain.spot) { try { const q = await yahoo(t, "1d", "1m"); chain.spot = q.length ? q[q.length - 1].close : null; } catch { } }
  if (!chain.spot) throw new Error("no price for " + t + " — " + chain.source); const S = chain.spot;
  const rows = M.ladderOf(chain, now), flipInfo = M.flipOf(chain, now), terr = M.readTerrain(rows, S, flipInfo), gex = gexOf(chain, now);
  // morning ladder baseline for customer-flow (portal's flowOf)
  const bf = path.join(STATE, `ladder-${today}-${t}.json`); let base = null;
  if (np.mins >= 575) { base = readJ(bf, null); if (!base) fs.writeFileSync(bf, JSON.stringify(rows)); }
  const cflow = base ? M.flowOf(base, rows, S) : null;
  let fl = null, gai = null, bars5c = null, err = null;
  try {
    const [b5, b1] = await Promise.all([yahoo(t, "60d", "5m"), yahoo(t, "1d", "1m")]); B5.set(t, b5);
    const st = slotStats(b5, today); const tb = b1.filter(b => b.day === today); const tp = tape(tb, st.pdc);
    const done = tp.filter(b => b.mins < np.mins); const f5 = fives(done).filter(x => x.n >= 5 || x.mins + 5 <= np.mins); const l5 = f5[f5.length - 1];
    const sl = l5 && st.slots.get(l5.mins); const rvol = sl && sl.mean > 0 ? l5.volume / sl.mean : null, z = sl && sl.sd > 0 ? (l5.volume - sl.mean) / sl.sd : null;
    const cumVol = done.reduce((a, b) => a + b.volume, 0), cumSig = done.reduce((a, b) => a + b.sig, 0), sig15 = done.slice(-15).reduce((a, b) => a + b.sig, 0), vol15 = done.slice(-15).reduce((a, b) => a + b.volume, 0);
    const cumAvg = [...st.slots.entries()].filter(([m]) => l5 && m <= l5.mins).reduce((a, [, s]) => a + s.mean, 0);
    const open = tb.length ? tb[0].open : null, vw = done.length ? M.vwap(done, np.mins) : null;
    const rowsF = f5.map(x => { const s2 = st.slots.get(x.mins); return { x, rv: s2 && s2.mean > 0 ? x.volume / s2.mean : null }; }); let run = 0;
    const rows5 = rowsF.map(({ x, rv }) => { run += x.sig; return [x.mins, r4(x.close), x.volume, r4(rv), x.sig, run, r4(x.high), r4(x.low), r4(x.open)]; });
    fl = { hod: done.length ? Math.max(...done.map(b => b.high)) : null, lod: done.length ? Math.min(...done.map(b => b.low)) : null, rows: rows5, rvol5: r4(rvol), z5: r4(z), slot: l5 ? l5.mins : null, stack: cumAvg > 0 ? r4(cumVol / cumAvg) : null, cumVol, cumSig, sigRatio: cumVol ? r4(cumSig / cumVol) : null, sig15Ratio: vol15 ? r4(sig15 / vol15) : null,
      vwap: r4(vw), open, last: done.length ? done[done.length - 1].close : null, pdh: st.pdh, pdl: st.pdl, pdc: st.pdc, gapPct: open && st.pdc ? r4((open / st.pdc - 1) * 100) : null, avgDay: st.avgDay, sessions: st.sessions,
      read: cumSig > 0 && done.length && done[done.length - 1].close > open ? "buyers lifting, price up — demand" : cumSig < 0 && done.length && done[done.length - 1].close < open ? "sellers hitting, price down — supply" : cumSig > 0 ? "buying absorbed — supply resting above" : cumSig < 0 ? "selling absorbed — demand resting below" : "flat",
      fives: f5.slice(-24).map(x => [x.mins, r4(x.close), x.volume, x.sig]) };
    // GAI — the portal's first-hour ignition (+1.5 % by 10:30, volume pace, above VWAP, beats SPY), plus a mirrored downside version
    if (open) {
      const ctx = { avgVol: st.avgDay, spyAt: ctxSpy ? m => ctxSpy(m) : null };
      const verdictFor = (bars, spyFlip) => { const c2 = { ...ctx, spyAt: ctx.spyAt ? m => (spyFlip ? -1 : 1) * ctx.spyAt(m) : null }; const push = M.findPush(bars, open, c2); if (!push) return { verdict: np.mins > M.PUSH_BY ? "NO PUSH" : "WAITING", push: null };
        push.open = open; const dec = bars.find(b => b.mins >= push.mins + M.DECIDE_AFTER); const decision = dec ? { px: dec.close, vwap: M.vwap(bars, dec.mins) } : null;
        return { ...M.verdictOf(push, decision, terr, cflow), push: { mins: push.mins, pct: r4(push.pct), pace: r4(push.pace), rel: r4(push.rel), aboveVwap: push.aboveVwap } }; };
      gai = { up: verdictFor(done, false), down: verdictFor(mirror(done, open), true), note: "down-side = mirrored rule (terminal extension; the portal's GAI is upside only)" };
    }
    bars5c = b5.map(b => [b.t, r4(b.open), r4(b.high), r4(b.low), r4(b.close), b.volume]);
  } catch (e) { err = "intraday: " + e.message; }
  const now2 = Date.now();
  const chainOut = chain.legs.filter(o => o.exp > now2 && Math.abs(o.K / S - 1) <= 0.2 && (o.bid > 0 || o.ask > 0 || o.mid > 0)).map(o => [o.cp, o.K, o.expIso, o.bid, o.ask, r4(o.iv), o.oi, o.vol]);
  // expiries: net dealer $Γ per 1% move, biggest OI strike, ATM IV, 1-σ expected range (portal 'Expiries' table)
  const expTab = [...new Set(chain.legs.map(o => o.expIso))].sort().slice(0, 8).map(e => { const xs = chain.legs.filter(o => o.expIso === e); const T = Math.max((xs[0].exp - now) / 365 / 864e5, 1 / 365);
    let net = 0; const byK = new Map(); for (const o of xs) { net += (o.cp === "C" ? 1 : -1) * bsGamma(S, o.K, T, o.iv) * (o.oi || 0) * 100 * S * S * 0.01; const k = byK.get(o.K) || { K: o.K, c: 0, p: 0 }; if (o.cp === "C") k.c += o.oi || 0; else k.p += o.oi || 0; byK.set(o.K, k); }
    const big = [...byK.values()].sort((a, b) => (b.c + b.p) - (a.c + a.p))[0]; const atm = xs.filter(o => o.iv > 0).sort((a, b) => Math.abs(a.K - S) - Math.abs(b.K - S))[0];
    const em = atm ? S * atm.iv * Math.sqrt(T) : null; return { exp: e, dte: Math.max(0, Math.round((Date.parse(e) - Date.parse(today)) / 864e5)), net: Math.round(net), strike: big ? { K: big.K, c: big.c, p: big.p, dist: r4((big.K / S - 1) * 100) } : null, atmIv: atm ? r4(atm.iv) : null, lo: em ? r4(S - em) : null, hi: em ? r4(S + em) : null }; });
  // intraday GEX log (for $Γ-at-spot per interval) + gamma sign by session
  const glf = path.join(STATE, `gexlog-${today}-${t}.json`); const glog = readJ(glf, []);
  if (gex) { glog.push([np.mins, r4(gex.norm), Math.round(gex.net), terr.callWall, terr.putWall]); fs.writeFileSync(glf, JSON.stringify(glog.slice(-200))); }
  const gsf = path.join(STATE, `gamma-sessions-${t}.json`); let gs = readJ(gsf, []);
  if (gex && np.trading) { gs = gs.filter(x => x.day !== today); gs.push({ day: today, norm: r4(gex.norm) }); gs = gs.slice(-20); fs.writeFileSync(gsf, JSON.stringify(gs)); }
  // free options flow: new volume per contract since the previous cycle, side inferred from the last trade vs bid/ask
  const ofp = path.join(STATE, `optvol-${today}-${t}.json`); const prevV = readJ(ofp, null); const curV = {}; const prints = [], expAgg = {};
  const agg = { callAsk: 0, callBid: 0, callMid: 0, putAsk: 0, putBid: 0, putMid: 0 };
  for (const o of chain.legs) { const key = o.cp + o.K + o.expIso; curV[key] = o.vol || 0; if (!prevV || prevV.v[key] == null) continue; const dv = (o.vol || 0) - prevV.v[key]; if (!(dv > 0)) continue;
    const px = o.last || o.mid || 0; const prem = dv * px * 100; const spr = o.ask > o.bid && o.bid > 0 ? o.ask - o.bid : null;
    const side = spr == null ? "mid" : px >= o.ask - 0.25 * spr ? "ask" : px <= o.bid + 0.25 * spr ? "bid" : "mid"; agg[(o.cp === "C" ? "call" : "put") + side[0].toUpperCase() + side.slice(1)] += prem;
    if (side !== "mid") { const dd = Math.round((Date.parse(o.expIso) - Date.parse(today)) / 864e5), k = dd <= 0 ? "d0" : dd <= 7 ? "d7" : "d45", e = expAgg[k] ||= [0, 0]; e[0] += prem * (side === "ask" ? 1 : -1) * (o.cp === "C" ? 1 : -1); e[1] += prem; }
    prints.push({ c: `${o.expIso} ${o.K}${o.cp}`, cp: o.cp, K: o.K, exp: o.expIso, dv, px: r4(px), prem: Math.round(prem), side, otm: o.cp === "C" ? o.K > S : o.K < S }); }
  fs.writeFileSync(ofp, JSON.stringify({ at: now, v: curV }));
  const dayf = path.join(STATE, `optflow-day-${today}-${t}.json`); const day = readJ(dayf, { callAsk: 0, callBid: 0, callMid: 0, putAsk: 0, putBid: 0, putMid: 0, n: 0 });
  if (prevV) { for (const k of Object.keys(agg)) day[k] += agg[k]; day.n++; day.exp ||= {}; for (const k in expAgg) { const e = day.exp[k] ||= [0, 0]; e[0] += expAgg[k][0]; e[1] += expAgg[k][1]; } fs.writeFileSync(dayf, JSON.stringify(day)); }
  const net = x => x.callAsk + x.putBid - x.callBid - x.putAsk; // bullish premium: calls bought + puts sold − calls sold − puts bought
  const optFlow = prevV ? { windowMin: Math.round((now - prevV.at) / 6e4 * 10) / 10, cycle: { ...Object.fromEntries(Object.entries(agg).map(([k, v]) => [k, Math.round(v)])), net: Math.round(net(agg)) },
    day: { ...Object.fromEntries(Object.entries(day).filter(([k]) => k !== "exp").map(([k, v]) => [k, Math.round(v)])), net: Math.round(net(day)) }, exp: Object.fromEntries(Object.entries(day.exp || {}).map(([k, v]) => [k, v.map(Math.round)])), top: prints.sort((a, b) => b.prem - a.prem).slice(0, 15) } : { warming: true };
  const feat = f => f && { kind: f.kind, lo: f.lo, hi: f.hi, peak: f.peak, size: Math.round(f.size) };
  const out = { symbol: t, at: new Date(now).toISOString(), spot: S, source: chain.source, gex: gex && { norm: r4(gex.norm), net: Math.round(gex.net), call: Math.round(gex.call), put: Math.round(gex.put) },
    map: { terrain: terr.terrain, loc: terr.loc, score: r4(terr.score), flip: r4(terr.flip), callWall: terr.callWall, putWall: terr.putWall, above: feat(terr.above), below: feat(terr.below), aboveDist: r4(terr.aboveDist), belowDist: r4(terr.belowDist), openAir: terr.openAir, features: terr.features.slice(0, 8).map(feat),
      ladder: rows.filter(r => Math.abs(r.K / S - 1) <= 0.12).map(r => [r.K, Math.round(r.net)]) },
    customerFlow: cflow ? { custDelta: r4(cflow.custDelta), custGammaAbove: r4(cflow.custGammaAbove) } : null,
    iv: M.ivBuckets(chain, now), expiries: M.expiriesOf(chain, now, 6), expTab, gexLog: glog.slice(-80), gammaSessions: gs, optFlow, flow: fl, gai, uwFlow: uw ? (uw._error ? { error: uw._error } : (uw[t] || []).slice(0, 25)) : null, chain: chainOut, error: err };
  fs.writeFileSync(path.join(OUT, "feed", t + ".json"), JSON.stringify(out)); OUTS.set(t, out);
  try { const months = fs.existsSync(HIST) ? fs.readdirSync(HIST).filter(m => /^\d{4}-\d{2}$/.test(m)).sort().slice(-3) : []; const lines = [];
    for (const m of months) { const hf2 = path.join(HIST, m, t + ".csv"); if (fs.existsSync(hf2)) { const L = fs.readFileSync(hf2, "utf8").trim().split("\n"); lines.push(...(lines.length ? L.slice(1) : L)); } }
    if (lines.length > 1) fs.writeFileSync(path.join(OUT, "feed", t + ".hist.json"), JSON.stringify({ symbol: t, cols: lines[0].split(","), rows: lines.slice(1).slice(-60 * 26).map(l => l.split(",")) })); } catch { }
  if (bars5c) fs.writeFileSync(path.join(OUT, "feed", t + ".bars5.json"), JSON.stringify({ symbol: t, at: out.at, cols: ["t", "o", "h", "l", "c", "v"], bars: bars5c }));
  // ML history: one feature row per ticker per 15-min slot (small; committed to the main branch)
  if (np.trading && np.mins >= 570 && np.mins <= 960 && np.mins % 15 < 5) {
    const hf = path.join(HIST, today.slice(0, 7), t + ".csv"); fs.mkdirSync(path.dirname(hf), { recursive: true });
    if (!fs.existsSync(hf)) fs.writeFileSync(hf, "ts,spot,gex_norm,map_score,terrain,flip,call_wall,put_wall,atm_iv_front,rvol5,z5,sig_ratio,sig15_ratio,vwap,gai_up,gai_down\n");
    const ivf = out.iv && (out.iv.front ?? out.iv.frontIv ?? null);
    fs.appendFileSync(hf, [out.at, S, out.gex?.norm, out.map.score, out.map.terrain, out.map.flip, out.map.callWall, out.map.putWall, typeof ivf === "number" ? r4(ivf) : "", fl?.rvol5, fl?.z5, fl?.sigRatio, fl?.sig15Ratio, fl?.vwap, gai?.up?.verdict, gai?.down?.verdict].map(v => v ?? "").join(",") + "\n");
  }
  return { symbol: t, spot: S, z5: fl?.z5, stack: fl?.stack, sig: fl?.cumSig, sigRatio: fl?.sigRatio, dayChg: fl?.open ? r4((S / fl.open - 1) * 100) : null, pdh: fl?.pdh, pdl: fl?.pdl, src: chain.source.split(' ')[0], gex: out.gex?.norm, terrain: out.map.terrain, rvol: fl?.rvol5, gaiUp: gai?.up?.verdict, gaiDown: gai?.down?.verdict, error: err };
}

async function uwAlerts() { // optional: Unusual Whales flow alerts (the portal uses the same endpoint when UW_API_KEY is set)
  if (!process.env.UW_API_KEY) return null;
  try { const r = await fetch("https://api.unusualwhales.com/api/option-trades/flow-alerts?limit=200", { headers: { Authorization: "Bearer " + process.env.UW_API_KEY, Accept: "application/json" }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error("UW HTTP " + r.status); const j = await r.json(); const by = {};
    for (const a of j.data || []) { const t = String(a.ticker || a.underlying_symbol || "").toUpperCase(); if (!t) continue;
      (by[t] = by[t] || []).push({ at: a.created_at || a.start_time, type: a.type || a.option_type, strike: +a.strike || null, expiry: a.expiry, premium: +(a.total_premium || a.premium) || null, size: +(a.total_size || a.volume) || null, ask_side: +a.total_ask_side_prem || null, bid_side: +a.total_bid_side_prem || null, rule: a.alert_rule || a.rule_name || null, sweep: !!(a.has_sweep || a.is_sweep) }); }
    return by; } catch (e) { return { _error: e.message }; }
}
async function cycle() {
  const now = Date.now(); let spyAt = null, spy = null; const uw = await uwAlerts();
  try { const s1 = (await yahoo("SPY", "1d", "1m")).filter(b => b.day === nyParts(now).day); if (s1.length) { const o = s1[0].open; spyAt = m => { const b = [...s1].reverse().find(x => x.mins <= m); return b ? (b.close / o - 1) * 100 : null; }; spy = { last: s1[s1.length - 1].close, chg: (s1[s1.length - 1].close / o - 1) * 100 }; } } catch { }
  const rows = [], errors = {};
  let qi = 0; const CONC = +(process.env.CONCURRENCY || 6), CAP = +(process.env.TICKER_TIMEOUT_MS || 45000);
  await Promise.all(Array.from({ length: CONC }, async () => { while (qi < TICKERS.length) { const t = TICKERS[qi++];
    try { rows.push(await Promise.race([one(t, spyAt, now, uw), new Promise((_, rj) => setTimeout(() => rj(new Error("ticker timeout " + CAP / 1000 + "s")), CAP))])); } catch (e) { errors[t] = e.message; } } }));
  rows.sort((a, b) => TICKERS.indexOf(a.symbol) - TICKERS.indexOf(b.symbol));
  const idx = { at: new Date().toISOString(), session: nyParts(now), spy, tickers: rows, errors, sources: keyless.sources ? keyless.sources() : null };
  let mkt = null; try { const t2 = Date.now(); const c = await cycles.run({ B5, outs: OUTS, tickers: TICKERS, yahoo, np: nyParts(now), OUT }); mkt = c.reg; console.log(`cycles/grid-ML/regime ${Date.now() - t2}ms`); } catch (e) { console.error("cycles failed", e.message); }
  try { const t1 = Date.now(); const o = await outlook.run({ outs: OUTS, tickers: TICKERS, yahoo, np: nyParts(now), OUT, HIST, mkt }); idx.outlookFroze = o.froze; console.log(`outlook ${Date.now() - t1}ms${o.froze ? " — FROZEN 15:45 snapshot" : ""}`); } catch (e) { console.error("outlook failed", e.message); }
  try { const a = await autotrade.run({ outs: OUTS, b5: B5, tickers: TICKERS, np: nyParts(Date.now()), OUT, HIST, mkt }); console.log(`auto-trader (paper): +${a.opened} opened, ${a.closed} closed, ${a.open} open`); } catch (e) { console.error("auto-trader failed", e.message); }
  try { for (const t of TICKERS) { const o = OUTS.get(t); if (o) o.far = farexp.get(t, nyParts(now).day); }
    const a = await turntrade.run({ outs: OUTS, b5: B5, tickers: TICKERS, np: nyParts(Date.now()), OUT, HIST, mkt }); console.log(`tops & bottoms (paper): +${a.opened} opened, ${a.closed} closed, ${a.open} open`); } catch (e) { console.error("tops & bottoms failed", e.message); }
  try { const d = await indexdip.run({ yahoo, np: nyParts(Date.now()), OUT, HIST }); console.log(`index dips (paper): ${d.open} open, ${d.closed} closed`); } catch (e) { console.error("index dips failed", e.message); }
  try { const np = nyParts(Date.now()), skip = new Set(["SPY", "QQQ", "IWM"]), DD = outlook.DAILY; // daily bars were loaded for this day; only finished sessions are used
    const d = await indexdip.run({ np, OUT, HIST, name: "tickerdip", markets: TICKERS.filter(t => !skip.has(t)).map(t => ({ s: t, fut: t, name: t })), bars: t => DD.day === np.day ? (DD.data.get(t) || []).filter(b => b.day < np.day) : null, maxSpreadBp: 20, lean: true }); console.log(`ticker dips (paper): ${d.open} open, ${d.closed} closed`); } catch (e) { console.error("ticker dips failed", e.message); }
  try { const d = await mldip.run({ np: nyParts(Date.now()), OUT, HIST, tickers: TICKERS, funds: FUNDS }); console.log(d.training ? "ML dips: training" : `ML dips (paper): ${d.open} open, ${d.closed} closed`); } catch (e) { console.error("ML dips failed", e.message); }
  { const np = nyParts(Date.now()); if (np.trading && np.mins >= 572 && np.mins < 960 && process.env.ONCE !== "1") farexp.sweep({ tickers: TICKERS, dates: FAR_DATES, day: np.day, fetchExp: async (t, d) => { const r = await yahooOpt(t, d); return r.options && r.options[0] ? yahooLegs(d, r.options[0]) : []; } }).catch(e => console.error("later expiries", e.message)); } // background, never delays a scan
  fs.writeFileSync(path.join(OUT, "feed", "index.json"), JSON.stringify(idx));
  console.log(`${idx.at} ${rows.length}/${TICKERS.length} ok, ${Object.keys(errors).length} errors`, Object.entries(errors).slice(0, 5));
  return idx;
}
module.exports = { cycle, gexOf, slotStats, tape, fives, mirror };
if (require.main === module) cycle().catch(e => { console.error(e); process.exit(1); });
