// Accumulation / distribution detector on 5-minute bars, noise-filtered and causal (uses only finished bars).
//  1 volume is divided by the normal volume for that time of day and capped at 3× (one news print cannot create a signal)
//  2 money flow = where each bar closes inside its range × that volume, summed over 2 hours, then z-scored against the ticker's own last 10 sessions
//  3 accumulation = unusually strong buying flow while price has NOT gone up yet; distribution = unusually strong selling while price has NOT gone down yet
//  4 it must persist for 3 bars, then price must confirm by closing out of the last 30-minute range in that direction
"use strict";
const P = { win: 24, z: 1.0, maxMove: 0.5, persist: 3, brk: 6, valid: 12, zHist: 780, minStop: 0.3, maxStop: 0.8 };
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
function prep(bars) { // bars: {day, mins, open, high, low, close, volume} regular session, sorted
  const B = bars.filter(b => b.mins >= 570 && b.mins < 960 && b.close > 0 && b.high >= b.low); const slot = new Map(), F = [], N = B.length; const vr = Array(N), mf = Array(N), ret = Array(N).fill(0);
  for (let i = 0; i < N; i++) { const b = B[i], s = slot.get(b.mins) || []; const av = s.length >= 5 ? mean(s.slice(-20)) : null; vr[i] = av > 0 ? Math.min(3, b.volume / av) : null; s.push(b.volume); slot.set(b.mins, s);
    const rg = b.high - b.low; mf[i] = vr[i] == null ? null : (rg > 0 ? ((b.close - b.low) - (b.high - b.close)) / rg : 0) * vr[i]; if (i && B[i - 1].day === b.day) ret[i] = Math.log(b.close / B[i - 1].close); }
  let sf = 0, sv = 0, bad = 0, r2 = 0; const flow = Array(N).fill(null), px = Array(N).fill(null), z = Array(N).fill(null); let zs = 0, zs2 = 0, zn = 0;
  for (let i = 0; i < N; i++) { const add = (k, g) => { if (mf[k] == null) bad += g; else { sf += g * mf[k]; sv += g * vr[k]; } }; add(i, 1); if (i >= P.win) add(i - P.win, -1);
    r2 += ret[i] ** 2; if (i >= 390) r2 -= ret[i - 390] ** 2;
    if (i >= P.win && !bad && sv > 0) { flow[i] = sf / sv; const sd = Math.sqrt(Math.max(1e-12, r2 / Math.min(i, 390))) * Math.sqrt(P.win); px[i] = Math.log(B[i].close / B[i - P.win].close) / sd;
      if (zn >= 390) { const m = zs / zn, v = Math.sqrt(Math.max(1e-9, zs2 / zn - m * m)); z[i] = (flow[i] - m) / v; } zs += flow[i]; zs2 += flow[i] ** 2; zn++; }
    const o = i - P.zHist; if (o >= 0 && flow[o] != null) { zs -= flow[o]; zs2 -= flow[o] ** 2; zn--; } }
  return { B, flow, px, z };
}
function stateAt(d, i) { // side the big money is on right now, ignoring anything that did not persist
  const chk = k => { if (k < 0 || d.z[k] == null) return 0; if (d.z[k] >= P.z && d.px[k] <= P.maxMove) return 1; if (d.z[k] <= -P.z && d.px[k] >= -P.maxMove) return -1; return 0; };
  for (let a = 0; a <= P.valid; a++) { const s = chk(i - a); if (!s) continue; let ok = true; for (let j = 1; j < P.persist; j++) if (chk(i - a - j) !== s) { ok = false; break; } if (ok) return { side: s, age: a, z: d.z[i - a], px: d.px[i - a] }; }
  return null;
}
function detect(d, i = d.B.length - 1) { const st = stateAt(d, i); if (!st) return { phase: "NONE", side: 0, z: d.z[i], px: d.px[i] };
  const from = Math.max(0, i - st.age - P.win), zone = d.B.slice(from, i + 1), lo = Math.min(...zone.map(b => b.low)), hi = Math.max(...zone.map(b => b.high)); const last = d.B.slice(Math.max(0, i - P.brk), i); const b = d.B[i];
  const lvl = last.length ? st.side > 0 ? Math.max(...last.map(x => x.high)) : Math.min(...last.map(x => x.low)) : null; const confirmed = lvl != null && b.day === d.B[Math.max(0, i - 1)].day && (st.side > 0 ? b.close > lvl : b.close < lvl);
  return { phase: st.side > 0 ? "ACCUMULATION" : "DISTRIBUTION", side: st.side, age: st.age, z: st.z, px: st.px, lo, hi, trigger: lvl, confirmed }; }
/* stop goes behind the zone, kept between 0.3 and 0.8 of a normal day's move */
function stopFor(a, entry, move) { const raw = a.side > 0 ? entry - (a.lo - 0.05 * move) : a.hi + 0.05 * move - entry; const risk = Math.min(P.maxStop * move, Math.max(P.minStop * move, raw)); return risk; }
module.exports = { prep, detect, stopFor, P };
