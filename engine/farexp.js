// Later option expiries (everything after the four the main scan reads). Yahoo needs one request per expiry, so tickers are swept slowly in the
// background and each one is refreshed about every 25 minutes. Volume added between two sweeps, with the side guessed from last trade vs bid/ask.
"use strict";
const M = new Map(); let busy = false, pause = 0; const GAP = 25 * 60e3; const sleep = ms => new Promise(r => setTimeout(r, ms));
const lean = (o, dv) => { const px = o.last || o.mid || 0, s = o.ask > o.bid && o.bid > 0 ? o.ask - o.bid : null, side = s == null ? 0 : px >= o.ask - 0.25 * s ? 1 : px <= o.bid + 0.25 * s ? -1 : 0; return { prem: dv * px * 100, sgn: side * (o.cp === "C" ? 1 : -1) }; };
function absorb(t, day, legs, now) { const p = M.get(t), same = p && p.day === day, cur = {}, r = { day, at: now, vol: cur, net: same ? p.net : 0, gross: same ? p.gross : 0, sweeps: same ? p.sweeps + 1 : 1, exps: new Set(legs.map(l => l.expIso)).size };
  for (const o of legs) { const k = o.cp + o.K + o.expIso; cur[k] = o.vol || 0; if (!same || p.vol[k] == null) continue; const dv = cur[k] - p.vol[k]; if (dv > 0) { const x = lean(o, dv); r.net += x.sgn * x.prem; r.gross += Math.abs(x.sgn) * x.prem; } } M.set(t, r); return r; }
async function sweep({ tickers, fetchExp, dates, day, wait = 500 }) { if (busy || Date.now() < pause) return; busy = true;
  try { for (const t of tickers) { const p = M.get(t), D = dates.get(t) || []; if (!D.length || p && p.day === day && Date.now() - p.at < (p.sweeps > 1 ? GAP : 5 * 60e3)) continue; const legs = []; let ok = true;
    for (const d of D) { try { legs.push(...await fetchExp(t, d)); } catch (e) { ok = false; if (/429|refused/i.test(e.message)) { pause = Date.now() + 10 * 60e3; return; } } await sleep(wait); }
    if (ok && legs.length) absorb(t, day, legs, Date.now()); } } finally { busy = false; } }
const get = (t, day) => { const p = M.get(t); return p && p.day === day ? { net: Math.round(p.net), gross: Math.round(p.gross), sweeps: p.sweeps, exps: p.exps, at: p.at } : null; };
module.exports = { sweep, absorb, get, lean, _reset: () => M.clear() };
