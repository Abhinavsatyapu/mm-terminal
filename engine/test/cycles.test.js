// synthetic test of the swing-cycle engine, grid-profit ML and regime
const assert = require('assert'); const C = require('../cycles.js');
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const days = []; const d0 = new Date('2026-09-01T12:00:00Z'); while (days.length < 61) { d0.setUTCDate(d0.getUTCDate() + 1); if (d0.getUTCDay() % 6) days.push(d0.toISOString().slice(0, 10)); }
const today = days[days.length - 1];
function series(mr) { const out = []; let px = 100; for (const day of days) { const anchor = px; for (let m = 570; m < 960; m += 5) { if (day === today && m > 700) break; const o = px; const pull = mr * (anchor - px) / anchor; const r = pull + (rnd() - 0.5) * 0.006; px = px * (1 + r); out.push({ day, mins: m, open: o, high: Math.max(o, px) * (1 + rnd() * 0.001), low: Math.min(o, px) * (1 - rnd() * 0.001), close: px, volume: 1e5 * (1 + rnd()) }); } } return out; }
const B5 = new Map(); const T = ['SPY']; for (let i = 0; i < 24; i++) T.push('T' + i); for (const t of T) B5.set(t, series(t === 'SPY' ? 0.02 : 0.05 * (1 + (+t.slice(1) || 0) % 3)));
const a = C.analyseTicker('T1', B5.get('T1'), today);
assert(a && a.swingsDay > 1 && a.profile.all.p50 > 0 && a.grid.step > 0 && a.live && a.hours.length === 6, 'cycles ' + JSON.stringify(a && { s: a.swingsDay, p: a.profile.all, g: a.grid }));
assert(a.val && a.val.atP80 && a.val.atP80.n >= 1, 'validation');
console.log('cycles OK: θ', a.theta + '%', 'swings/day', a.swingsDay, 'median leg', a.profile.all.p50 + '%', 'osc', a.osc, 'score', a.score, 'live', a.live.phase, a.live.stage, a.live.extPct, 'grid', JSON.stringify(a.grid), 'val', JSON.stringify(a.val.atP80));
const g = C.simGrid(B5.get('T1').slice(0, 78).map(x => x), 10, 0.002); assert(Number.isFinite(g.bps), 'sim');
const t0 = Date.now(); const m = C.trainGrid(B5, null, today); assert(m.info && m.info.n > 3000 && m.info.auc > 0.4, 'gridml ' + JSON.stringify(m.info || m.error));
console.log('grid-ML OK', Date.now() - t0, 'ms', JSON.stringify({ n: m.info.n, auc: m.info.auc, base: m.info.base, q: m.info.quint.map(x => x.bps) }));
const outs = new Map(T.map(t => { const b = B5.get(t).filter(x => x.day === today); return [t, { symbol: t, spot: b[b.length - 1].close, gex: { norm: 0.2 }, flow: { open: b[0].open, pdc: b[0].open * 0.99, vwap: b[0].open, sigRatio: 0.1, hod: Math.max(...b.map(x => x.high)), lod: Math.min(...b.map(x => x.low)), stack: 1.1, rows: b.map(x => [x.mins, x.close, x.volume]) } }]; }));
const r = C.regime(outs, { vix: null, sect: [] }, { trading: true }); assert(r.label && r.breadth.up != null && r.line.length > 5, 'regime ' + JSON.stringify(r).slice(0, 300));
console.log('regime OK', r.label, JSON.stringify(r.breadth));
const m2 = C.trainGrid2(B5, null, today); assert(m2.info && m2.info.n > 2000, 'gridml2 ' + JSON.stringify(m2.info || m2.error));
console.log('grid-ML v2 OK', JSON.stringify({ n: m2.info.n, auc: m2.info.auc, avgBps: m2.info.avgBps, fills: m2.info.avgFills, q: m2.info.quint.map(x => x.bps) }), 'vs v1 avg', m.info.avgBps);
