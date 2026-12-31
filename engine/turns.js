// Strong bottom / strong top finder. One rule set for both sides (a top is a bottom with the price axis flipped). Uses finished bars only.
// Gates (all required): a real move into the level, price at the edge of its recent range, a zone that held, and price turning back out of it.
// Evidence (counted): each item is something large passive buyers (bottom) or sellers (top) leave behind.
"use strict";
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const CFG = { zone: 24, look: 156, brk: 6, slotDays: 20, drop: 1.0, near: 0.3, minStop: 0.3, maxStop: 0.9 };
const EV = { absorb: ["Selling absorbed", "Buying absorbed"], sweep: ["Failed breakdown", "Failed breakout"], climax: ["Selling climax", "Buying climax"], flow: ["Money flowing in while price is flat", "Money flowing out while price is flat"], hold: ["Higher low", "Lower high"], dry: ["Selling drying up", "Buying drying up"] };
/* bars {day,mins,open,high,low,close,volume}; adds normal-volume ratio (capped 3x), money flow and the normal daily move */
function prep(bars, C = CFG) {
  const B = bars.filter(b => b.close > 0 && b.high >= b.low), slot = new Map(), N = B.length, rv = Array(N).fill(null), mf = Array(N).fill(0), mv = Array(N).fill(null), rg = Array(N).fill(0); const dc = [];
  for (let i = 0; i < N; i++) { const b = B[i], s = slot.get(b.mins) || []; if (s.length >= 5) { const a = mean(s.slice(-C.slotDays)); rv[i] = a > 0 ? Math.min(3, b.volume / a) : null; } s.push(b.volume); slot.set(b.mins, s);
    rg[i] = b.high - b.low; mf[i] = rg[i] > 0 && rv[i] != null ? ((b.close - b.low) - (b.high - b.close)) / rg[i] * rv[i] : 0; if (i && B[i - 1].day !== b.day) dc.push(B[i - 1].close);
    if (dc.length >= 12) { const x = dc.slice(-21); let q = 0; for (let k = 1; k < x.length; k++) q += Math.log(x[k] / x[k - 1]) ** 2; mv[i] = 0.8 * Math.sqrt(q / (x.length - 1)) * b.close; } }
  return { B, rv, mf, mv, rg };
}
function look(d, i, side, C = CFG) { // side +1 = bottom, -1 = top
  const { B, rv, mf, mv, rg } = d, n = C.zone; if (i < C.look || mv[i] == null || rv[i] == null) return null; const s = side, m = mv[i];
  const lo = b => s > 0 ? b.low : -b.high, hi = b => s > 0 ? b.high : -b.low, cl = b => s * b.close, op = b => s * b.open; const a = i - n + 1;
  let zl = Infinity, zi = a; for (let k = a; k <= i; k++) if (lo(B[k]) < zl) { zl = lo(B[k]); zi = k; }
  let pl = Infinity, ph = -Infinity; for (let k = i - C.look + 1; k < a; k++) { pl = Math.min(pl, lo(B[k])); } for (let k = i - C.look + 1; k <= zi; k++) ph = Math.max(ph, hi(B[k]));
  if (ph - zl < C.drop * m || zl > pl + C.near * m) return null; // needs a real move into the edge of the range
  const c = cl(B[i]); if (c < zl || c - zl > 1.2 * m) return null;
  let bh = -Infinity; for (let k = i - C.brk; k < i; k++) bh = Math.max(bh, hi(B[k])); const confirmed = c > bh && zi <= i - 3;
  const pos = b => (cl(b) - lo(b)) / Math.max(1e-9, b.high - b.low), at = k => lo(B[k]) <= zl + 0.25 * m, avg = mean(rg.slice(Math.max(0, i - 78), i + 1)) || 1e-9; const e = {};
  let ab = 0, sw = 0, cx = 0; for (let k = a; k <= i; k++) { const b = B[k]; if (rv[k] == null) continue;
    if (at(k) && rv[k] >= 1.4 && cl(b) <= op(b) + 0.15 * avg && pos(b) >= 0.4 && rg[k] <= 1.5 * avg) ab++;
    if (lo(b) < pl && cl(b) > pl && pos(b) >= 0.55 && rv[k] >= 1.1) sw = 1; if (at(k) && rv[k] >= 2.4 && rg[k] >= 1.8 * avg && pos(b) >= 0.4) cx = 1; }
  if (ab >= 2) e.absorb = 1; if (sw) e.sweep = 1; if (cx) e.climax = 1;
  let f = 0, v = 0; for (let k = a; k <= i; k++) { f += s * mf[k]; v += rv[k] || 0; } if (v > 0 && f / v >= 0.12 && c - cl(B[a]) <= 0.35 * m) e.flow = 1;
  const h = a + (n >> 1); let l1 = Infinity, l2 = Infinity, v1 = [], v2 = []; for (let k = a; k <= i; k++) { if (k < h) l1 = Math.min(l1, lo(B[k])); else l2 = Math.min(l2, lo(B[k])); if (cl(B[k]) < op(B[k]) && rv[k] != null) (k < h ? v1 : v2).push(rv[k]); }
  if (l2 > l1 + 0.05 * m) e.hold = 1; if (v1.length >= 3 && v2.length >= 2 && mean(v2) < 0.75 * mean(v1)) e.dry = 1;
  return { side: s, ev: Object.keys(e), n: Object.keys(e).length, confirmed, edge: s * zl, trigger: s * bh, move: m, flow: v > 0 ? f / v : 0 };
}
function stopFor(x, entry, C = CFG) { return Math.min(C.maxStop * x.move, Math.max(C.minStop * x.move, (entry - x.edge) * x.side + 0.05 * x.move)); }
module.exports = { prep, look, stopFor, EV, CFG };
