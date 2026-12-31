// Index Dips (PAPER ONLY): slow, multi-day trades on index futures. No order-sending code.
// Long: index above its 200-day average and 2-day RSI closes below 10 → buy next open. Short: the mirror below the 200-day average.
// Exit: next open after a close beyond the 5-day average, or after 10 days. Stop: 4 × the 20-day average true range.
"use strict";
const fs = require("fs"), path = require("path");
const MK = [{ s: "SPY", fut: "SP500", name: "S&P 500" }, { s: "QQQ", fut: "XYZ100", name: "Nasdaq 100" }, { s: "IWM", fut: null, name: "Small caps" }];
const R = { rsi: 10, trend: 200, exitMa: 5, atrN: 20, stopAtr: 4, maxDays: 10, feePct: 0.05 };
const fin = Number.isFinite, r4 = x => x == null || !fin(x) ? null : Math.round(x * 1e4) / 1e4;
function indicators(B) { let a = null, b = null, s200 = 0, s5 = 0, sT = 0; const tr = []; return B.map((x, i) => { const p = B[i - 1];
  if (p) { const d = x.close - p.close, u = Math.max(0, d), w = Math.max(0, -d); a = a == null ? u : a / 2 + u / 2; b = b == null ? w : b / 2 + w / 2; }
  tr.push(p ? Math.max(x.high - x.low, Math.abs(x.high - p.close), Math.abs(x.low - p.close)) : x.high - x.low); s200 += x.close; s5 += x.close; sT += tr[i]; if (i >= R.trend) s200 -= B[i - R.trend].close; if (i >= R.exitMa) s5 -= B[i - R.exitMa].close; if (i >= R.atrN) sT -= tr[i - R.atrN];
  const o = { day: x.day, c: x.close, a, b, rsi: a == null || a + b === 0 ? null : 100 * a / (a + b), ma200: i >= R.trend - 1 ? s200 / R.trend : null, ma5: i >= R.exitMa - 1 ? s5 / R.exitMa : null, atr: i >= R.atrN - 1 ? sT / R.atrN : null };
  o.sig = o.ma200 == null || o.rsi == null || o.atr == null ? 0 : o.rsi < R.rsi && o.c > o.ma200 ? 1 : o.rsi > 100 - R.rsi && o.c < o.ma200 ? -1 : 0;
  return o; }); }
/* the close that would give a signal on the next session */
function nextTrigger(k) { if (k.a == null || k.ma200 == null) return null; const m = (100 - R.rsi) / R.rsi, long = k.c > k.ma200; const px = long ? k.c - Math.max(0, m * k.a - k.b) : k.c + Math.max(0, m * k.b - k.a); return { side: long ? 1 : -1, px, ok: long ? px > k.ma200 : px < k.ma200 }; }
const exitDue = (p, K) => { const i = K.length - 1, k = K[i], s = K.findIndex(x => x.day === p.sigDay); if (k.day < p.day) return null; if ((k.c - k.ma5) * p.side > 0) return "average"; if (s >= 0 && i - s >= R.maxDays) return "time"; return null; };
function backtest(B, side) { const K = indicators(B), T = []; let i = R.trend; while (i < B.length - 2) { if (K[i].sig !== side) { i++; continue; } const e = B[i + 1].open, st = e - side * R.stopAtr * K[i].atr; let j = i + 1, x;
  for (;;) { if (j > i + 1 && (B[j].open - st) * side <= 0) { x = B[j].open; break; } if (((side > 0 ? B[j].low : B[j].high) - st) * side <= 0) { x = st; break; } if (j >= B.length - 1) { x = B[j].close; break; } if ((K[j].c - K[j].ma5) * side > 0 || j - i >= R.maxDays) { j++; x = B[j].open; break; } j++; }
  T.push({ day: B[i].day, ret: (x / e - 1) * side * 100 - R.feePct * 2 }); i = Math.max(j, i + 1); } return T; }

async function hl(body) { const r = await fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error("HL " + r.status); return r.json(); }
const IO = { book: async f => { const b = await hl({ type: "l2Book", coin: "xyz:" + f }), l = b?.levels; return l && l[0][0] && l[1][0] ? { bid: +l[0][0].px, ask: +l[1][0].px, t: b.time } : null; },
  candles: async (f, a, z) => (await hl({ type: "candleSnapshot", req: { coin: "xyz:" + f, interval: "1m", startTime: a, endTime: z } }) || []).map(k => ({ t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c })).sort((x, y) => x.t - y.t),
  funding: async (f, a, z) => (await hl({ type: "fundingHistory", coin: "xyz:" + f, startTime: a, endTime: z }) || []).reduce((s, x) => s + +x.fundingRate, 0) };
const STS = new Map(), CACHE = new Map();
async function load(dir, name) { if (STS.has(name)) return STS.get(name); let a = null, b = null; try { a = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")); } catch { }
  if (process.env.GITHUB_REPOSITORY && process.env.GITHUB_TOKEN) { const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/contents/feed/${name}-state.json?ref=feed`, { headers: { Authorization: "Bearer " + process.env.GITHUB_TOKEN, Accept: "application/vnd.github.raw", "User-Agent": "mm-engine" }, signal: AbortSignal.timeout(15000) }); if (r.ok) b = await r.json(); else if (r.status !== 404) throw new Error("state restore HTTP " + r.status); }
  const st = [a, b].filter(Boolean).sort((x, y) => x.at < y.at ? 1 : -1)[0] || { at: "", since: new Date().toISOString(), open: [], closed: [], done: {} }; STS.set(name, st); return st; }
async function finish(st, p, px, why, at, io) { let fund = 0; try { fund = await io.funding(p.fut, Date.parse(p.at), at) * p.side * 100; } catch { fund = null; } st.open = st.open.filter(x => x.id !== p.id); st.closed.push({ ...p, exit: r4(px), exitAt: new Date(at).toISOString(), why, funding: r4(fund), ret: r4((px / p.entry - 1) * p.side * 100 - R.feePct * 2 - (fund || 0)) }); }

async function run({ yahoo, np, OUT, HIST, now = Date.now(), io = IO, name = "indexdip", markets = MK, bars = null, maxSpreadBp = Infinity, lean = false, allow = null, extra = null, more = null }) {
  const dir = path.join(HIST, name); fs.mkdirSync(dir, { recursive: true }); const st = await load(dir, name), out = []; const openWin = np.trading && np.mins >= 571 && np.mins < 615;
  for (const m of markets) {
    const key = np.day + (np.mins >= 965 ? "c" : "o"), hit = CACHE.get(m.s); let B = bars ? bars(m.s) : hit && hit.key === key && now - hit.at < 30 * 60e3 ? hit.B : null;
    if (!B && !bars) { try { B = (await yahoo(m.s, "2y", "1d")).filter(x => x.open > 0 && x.high > 0 && x.low > 0 && x.close > 0 && (x.day < np.day || (x.day === np.day && np.trading && np.mins >= 965))); CACHE.set(m.s, { key, at: now, B }); } catch (e) { B = hit?.B; } }
    if (!B || B.length < R.trend + 5) { out.push({ ...m, error: "no daily data" }); continue; }
    const K = indicators(B), k = K[K.length - 1]; let bk = null; if (m.fut && (!lean || k.sig || st.open.some(x => x.s === m.s))) try { bk = await io.book(m.fut); if (bk && Math.abs(now - bk.t) > 120e3) bk = null; } catch { } const mid = bk ? (bk.bid + bk.ask) / 2 : null;
    const stale = np.trading && now && (Date.parse(np.day) - Date.parse(k.day)) / 864e5 > 4.5; let p = st.open.find(x => x.s === m.s);
    if (p) { // stop first, on every 1-min candle since the last check, day and night
      try { const C = (await io.candles(p.fut, p.checked - 60e3, now)).filter(c => c.t >= p.checked && c.t + 60e3 <= now); for (const c of C) { p.checked = c.t + 1; if (((p.side > 0 ? c.l : c.h) - p.stop) * p.side <= 0) { await finish(st, p, p.side > 0 ? Math.min(p.stop, c.o) : Math.max(p.stop, c.o), "stop", c.t, io); p = null; break; } } } catch { }
      if (p && bk && openWin && np.day > p.day && !stale) { const w = exitDue(p, K); if (w) { await finish(st, p, p.side > 0 ? bk.bid : bk.ask, w, now, io); st.done[m.s] = np.day; p = null; } }
      if (p && mid) p.last = r4(mid); }
    // a signal must come from the latest finished session, and not from before the last exit day
    const fresh = k.sig && (!allow || allow(m.s, k)) && k.day < np.day && !stale && !(st.done[m.s] && k.day < st.done[m.s]) && st.last?.[m.s] !== k.day;
    const wide = bk && (bk.ask / bk.bid - 1) * 1e4 > maxSpreadBp;
    if (!p && m.fut && bk && !wide && openWin && fresh) { const side = k.sig, e = side > 0 ? bk.ask : bk.bid, risk = R.stopAtr * k.atr / k.c * e; p = { id: m.s + "-" + now, s: m.s, fut: m.fut, name: m.name, side, day: np.day, sigDay: k.day, at: new Date(now).toISOString(), entry: r4(e), stop: r4(e - side * risk), rsi: r4(k.rsi), checked: Math.ceil(now / 60e3) * 60e3, last: r4(mid) }; st.open.push(p); (st.last ??= {})[m.s] = k.day; }
    const t = nextTrigger(k), f = mid ? mid / k.c : 1; // converts fund prices to futures prices
    const past = np.trading && np.mins >= 615 && k.day < np.day; const waiting = !p && fresh && !!m.fut && !past; out.push({ ...m, ...(extra ? extra(m.s) : {}), day: k.day, close: r4(k.c), rsi: r4(k.rsi), ma200: r4(k.ma200), ma5: r4(k.ma5), atrPct: r4(k.atr / k.c * 100), up: k.c > k.ma200, sig: k.sig, waiting, missed: !p && fresh && past ? (wide ? "spread" : "window") : undefined, wide: !!wide, mid: r4(mid), factor: r4(f), trigger: t && { side: t.side, px: r4(t.px), ok: t.ok, drop: r4((t.px / k.c - 1) * 100) }, held: p ? K.filter(x => x.day >= p.day).length : null, chart: lean && !k.sig && !p ? undefined : K.slice(-130).map(x => [x.day, r4(x.c), r4(x.ma200), r4(x.ma5), x.sig]) });
  }
  st.at = new Date(now).toISOString(); const js = JSON.stringify(st), feed = path.join(OUT, "feed"); fs.mkdirSync(feed, { recursive: true }); fs.writeFileSync(path.join(dir, "state.json"), js); fs.writeFileSync(path.join(feed, name + "-state.json"), js);
  fs.writeFileSync(path.join(feed, name + ".json"), JSON.stringify({ at: st.at, since: st.since, paper: true, rules: R, ...(more || {}), session: np, markets: out, open: st.open, closed: st.closed.slice(-300).reverse() })); return { open: st.open.length, closed: st.closed.length };
}
module.exports = { run, indicators, nextTrigger, backtest, R, _reset: () => { STS.clear(); CACHE.clear(); } };
