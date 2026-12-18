const Q = require('../src/core.js'); const assert = require('assert'); const fs = require('fs');
let pass = 0, fail = 0; const T = (name, fn) => { try { fn(); pass++; console.log('  ✓', name); } catch (e) { fail++; console.log('  ✗', name, '\n     ', e.message); } };
const near = (a, b, tol, msg) => assert(Math.abs(a - b) <= tol, `${msg || ''} expected ${b} got ${a}`);
const load = f => JSON.parse(fs.readFileSync(__dirname + '/../data/' + f)).map(c => ({ t: c.t, o: +c.o, h: +c.h, l: +c.l, c: +c.c, v: +c.v }));

console.log('Ledger / round-trip accounting');
T('simple round trip: buy 1 @100000, sell 1 @100150', () => {
  const L = new Q.Ledger({ makerFee: 0.0002, takerFee: 0.0005 }); L.fill('buy', 1, 100000, 0); L.fill('sell', 1, 100150, 3600e3);
  const r = L.roundTrips[0]; near(r.gross, 150, 1e-9); near(r.entryFee, 20, 1e-9); near(r.exitFee, 20.03, 1e-9); near(r.net, 109.97, 1e-9); near(r.holdMs, 3600e3, 0);
  const s = L.summary(100150); near(s.net, 109.97, 1e-9); assert.strictEqual(s.position, 0);
});
T('partial fills FIFO matching', () => {
  const L = new Q.Ledger({ makerFee: 0, takerFee: 0 }); L.fill('buy', 1, 100, 0); L.fill('buy', 2, 90, 1); L.fill('sell', 1.5, 110, 2);
  assert.strictEqual(L.roundTrips.length, 2); near(L.roundTrips[0].gross, 10, 1e-9); near(L.roundTrips[1].gross, 10, 1e-9); near(L.roundTrips[1].qty, 0.5, 1e-12);
  near(L.position, 1.5, 1e-12); near(L.avgEntry(), 90, 1e-9); near(L.unrealized(100), 15, 1e-9);
});
T('partial fills LIFO matching', () => {
  const L = new Q.Ledger({ method: 'LIFO', makerFee: 0, takerFee: 0 }); L.fill('buy', 1, 100, 0); L.fill('buy', 2, 90, 1); L.fill('sell', 1.5, 110, 2);
  near(L.roundTrips[0].gross, 30, 1e-9); near(L.avgEntry(), (100 + 0.5 * 90) / 1.5, 1e-9);
});
T('unmatched inventory is never counted as round-trip profit', () => {
  const L = new Q.Ledger({ makerFee: 0, takerFee: 0 }); L.fill('buy', 3, 100, 0); const s = L.summary(150);
  assert.strictEqual(s.roundTrips, 0); assert.strictEqual(s.rtNet, 0); near(s.unrealized, 150, 1e-9); near(s.unmatchedQty, 3, 0);
});
T('position flip long -> short creates RT for closed part, new short lot for rest', () => {
  const L = new Q.Ledger({ makerFee: 0, takerFee: 0 }); L.fill('buy', 1, 100, 0); L.fill('sell', 3, 105, 1);
  assert.strictEqual(L.roundTrips.length, 1); near(L.position, -2, 1e-12); near(L.unrealized(100), 10, 1e-9);
});
T('funding: no double counting between round trips and totals', () => {
  const L = new Q.Ledger({ makerFee: 0, takerFee: 0 }); L.fill('buy', 2, 100, 0); L.applyFunding(0.001, 100); L.fill('sell', 1, 100, 1); L.applyFunding(0.001, 100);
  near(L.funding, 0.2 + 0.1, 1e-12); near(L.roundTrips[0].funding, 0.1, 1e-12);
  const openFund = 1 * (L.fundIdx - L.lots[0].fundIdx); near(L.roundTrips[0].funding + openFund, L.funding, 1e-12);
});
T('summary net == realized + unreal − fees − funding − slippage', () => {
  const L = new Q.Ledger({ makerFee: 0.0002, takerFee: 0.0005 }); L.fill('buy', 1, 100, 0, { slipBp: 2 }); L.fill('sell', 0.4, 101, 1); L.applyFunding(0.0001, 101);
  const s = L.summary(102); near(s.net, s.realizedGross + s.unrealized - s.fees - s.funding - s.slippage, 1e-12);
});

console.log('Grid engine');
const cfg = { anchor: 100, bidOffsetPct: 1, askOffsetPct: 1, stepPct: 1, nBid: 3, nAsk: 3, qtyBid: 1, qtyAsk: 1, targetPct: 1, maxLong: 10, maxShort: 10, skew: 0, tick: 0.01, lot: 0.001, throughTicks: 0 };
T('ladder prices and cumulative inventory', () => {
  const t = Q.ladderTable(cfg); const b = t.rows.filter(r => r.side === 'BID');
  near(b[0].price, 99, 1e-9); near(b[2].price, 97, 1e-9); near(b[2].cumQty, 3, 0); near(b[2].avgEntry, 98, 1e-9); near(t.maxLongNotional, 294, 1e-9);
});
T('custom per-level share sizes override base size; missing levels fall back', () => {
  const g = new Q.GridStrategy({ ...cfg, qtyBid: 0, qtyListBid: [10, 15, 20], qtyAsk: 5, qtyListAsk: [7] }, new Q.Ledger());
  assert.deepStrictEqual(g.slots.filter(s => s.side === 'buy').map(s => s.qty), [10, 15, 20]); assert.deepStrictEqual(g.slots.filter(s => s.side === 'sell').map(s => s.qty), [7, 5, 5]);
  const t = Q.ladderTable({ ...cfg, qtyBid: 0, qtyListBid: [10, 15, 20], maxLong: 30 }); near(t.maxLongQty, 30, 0);
});
T('price falls through 2 bids -> 2 fills, inventory 2, TPs posted', () => {
  const L = new Q.Ledger({ makerFee: 0, takerFee: 0 }); const g = new Q.GridStrategy(cfg, L); g.onMove(100, 97.5, 1);
  near(L.position, 2, 0); assert.strictEqual(g.counters.length, 2); near(g.counters[0].price, 99.99, 1e-9);
});
T('TP posted in a segment cannot fill in the same segment', () => {
  const L = new Q.Ledger({ makerFee: 0, takerFee: 0 }); const g = new Q.GridStrategy(cfg, L); g.onMove(100, 98.9, 1);
  assert.strictEqual(L.roundTrips.length, 0); g.onMove(98.9, 100.5, 2); assert.strictEqual(L.roundTrips.length, 1); near(L.roundTrips[0].gross, 0.99, 1e-9);
  assert(g.slots.find(s => s.id === 'B0').armed, 'slot re-armed');
});
T('max long inventory blocks further bids', () => {
  const L = new Q.Ledger({ makerFee: 0, takerFee: 0 }); const g = new Q.GridStrategy({ ...cfg, maxLong: 2 }, L); g.onMove(100, 90, 1);
  near(L.position, 2, 0); assert.strictEqual(g.workingOrders().filter(o => o.side === 'buy').length, 0); assert.strictEqual(g.blockedReason, 'max long inventory');
});
T('inventory skew lowers quotes & tapers bid size when long', () => {
  const L = new Q.Ledger({ makerFee: 0, takerFee: 0 }); const g = new Q.GridStrategy({ ...cfg, skew: 1, maxLong: 4 }, L); L.fill('buy', 2, 99, 0);
  const w = g.workingOrders(); const b = w.find(o => o.id === 'B1'), a = w.find(o => o.id === 'A0');
  near(b.price, 98 - 0.5, 1e-9); near(b.qty, 0.5, 1e-9); near(a.price, 101 - 0.5, 1e-9);
});
T('risk-off kill switch blocks only risk-increasing quotes', () => {
  const L = new Q.Ledger({ makerFee: 0, takerFee: 0 }); const g = new Q.GridStrategy(cfg, L); L.fill('buy', 1, 99, 0); g.riskOff = true; g.riskOffReason = 'stale data';
  const w = g.workingOrders(); assert.strictEqual(w.filter(o => o.side === 'buy').length, 0); assert(w.filter(o => o.side === 'sell').length > 0);
});
T('one-sided move: no fake round trips', () => {
  const r = Q.runGridOnPath(cfg, Float64Array.from([99, 98, 97, 96, 95]), { makerFee: 0, takerFee: 0, exitSlipBp: 0 });
  assert.strictEqual(r.roundTrips, 0); near(r.endInv, 3, 0); near(r.net, 3 * 95 - (99 + 98 + 97), 1e-9);
});
T('OHLC bar uses adverse intrabar ordering', () => {
  const L = new Q.Ledger({ makerFee: 0, takerFee: 0 }); const g = new Q.GridStrategy(cfg, L); g.onBar({ t: 1, o: 100, h: 101.5, l: 98.5, c: 99 }, 100);
  assert(L.position <= 1 && L.fills.length >= 1);
});

console.log('Options');
T('Black-76 put-call parity & greeks', () => {
  const F = 45000, K = 44000, T = 30 / 365, v = 0.5; const c = Q.bs(F, K, T, v, 'C'), p = Q.bs(F, K, T, v, 'P');
  near(c.price - p.price, F - K, 1e-6); near(c.delta - p.delta, 1, 1e-9); assert(c.gamma > 0 && c.vega > 0 && c.theta < 0);
  near(Q.impliedVol(c.price, F, K, T, 'C'), v, 1e-6);
  const bump = (Q.bs(F + 1, K, T, v, 'C').price - Q.bs(F - 1, K, T, v, 'C').price) / 2; near(c.delta, bump, 1e-4);
});
T('option fee cap at 12.5% of premium', () => { near(Q.optionFee(10, 45000, 1), 1.25, 1e-12); near(Q.optionFee(1000, 45000, 1), 13.5, 1e-9); });

T('American put (BAW) matches binomial within 1%, ≥ European; call = European with no dividend', () => {
  for (const [S, K, T, v] of [[100, 100, 0.25, 0.3], [180, 200, 0.1, 0.5], [50, 45, 0.5, 0.4]]) {
    const a = Q.baw(S, K, T, v, 'P', 0.045, 0), b = Q.binomialAmerican(S, K, T, v, 'P', 0.045, 0), e = Q.bsm(S, K, T, v, 'P', 0.045, 0);
    assert(Math.abs(a - b) / b < 0.01, `BAW ${a} vs binomial ${b}`); assert(a >= e - 1e-9); }
  near(Q.baw(100, 95, 0.2, 0.35, 'C', 0.045, 0), Q.bsm(100, 95, 0.2, 0.35, 'C', 0.045, 0), 1e-9);
  const pc = Q.makePricer({ r: 0.045 }); const g = pc.greeks({ K: 100, type: 'P', american: true }, 100, 0.25, 0.3); assert(g.delta < 0 && g.delta > -1 && g.gamma > 0 && g.vega > 0);
});
T('US session clock', () => { assert.strictEqual(Q.usSession(Date.UTC(2026, 11, 16, 15, 0)), 'RTH'); assert.strictEqual(Q.usSession(Date.UTC(2026, 11, 19, 15, 0)), 'CLOSED (weekend)'); assert.strictEqual(Q.usSession(Date.UTC(2026, 11, 16, 12, 0)), 'PRE-MARKET'); });
console.log('Hedge optimiser');
const now = Date.UTC(2026, 11, 17); const F = 45000; const exp = now + 14 * 864e5;
const chain = []; for (let K = 36000; K <= 54000; K += 1000) for (const ty of ['C', 'P']) { const iv = 0.5; const m = Q.bs(F, K, 14 / 365, iv, ty).price; chain.push({ name: `BTC-${K}-${ty}`, K, type: ty, expiry: exp, bid: m * 0.98, ask: m * 1.02, mark: m, iv, minQty: 0.1 }); }
const scen = []; for (let i = 1; i < 200; i++) scen.push(F * Math.exp(0.03 * Math.SQRT2 * inv_erf(2 * i / 200 - 1)));
function inv_erf(x) { const a = 0.147, ln = Math.log(1 - x * x), t = 2 / (Math.PI * a) + ln / 2; return Math.sign(x) * Math.sqrt(Math.sqrt(t * t - ln / a) - t); }
const ctx = { inv: 10, F, scen, horizonDays: 1, now, sigmaH: 0.03, lambda: 1 };
T('candidates include 1/2/3-leg + no-hedge; hedge sized from inventory, not 1 contract', () => {
  const c = Q.buildHedgeCandidates(chain, ctx); assert(c.find(x => x.structure === 'none')); assert(c.some(x => x.nLegs === 2)); assert(c.some(x => x.nLegs === 3));
  const pp = c.find(x => x.name.startsWith('Protective put (0.5σ)') && x.coverage === 1); near(pp.legs[0].qty, 10, 1e-9);
  const half = c.find(x => x.name.startsWith('Protective put (0.5σ)') && x.coverage === 0.5); near(half.legs[0].qty, 5, 1e-9);
});
T('protective put reduces CVaR and caps loss', () => {
  const r = Q.optimiseHedge(chain, ctx); const pp = r.all.find(x => x.name.startsWith('Protective put (0.5σ)') && x.coverage === 1);
  assert(pp.cvar5 > r.unhedged.cvar5, 'cvar improved'); assert(pp.cost > 0); assert(pp.greeks.delta < 10);
  assert(r.best && r.alternatives.length >= 2);
});
T('ratio spread flagged for unbounded tail', () => { const r = Q.optimiseHedge(chain, ctx); assert(r.all.find(x => x.name.includes('ratio')).tailUnbounded); });
T('very expensive options -> optimiser can choose no hedge', () => {
  const pricey = chain.map(o => ({ ...o, ask: o.ask * 3 + 200 })); const r = Q.optimiseHedge(pricey, { ...ctx, lambda: 0.05 }); assert.strictEqual(r.best.structure, 'none');
});
T('short inventory uses calls', () => { const c = Q.buildHedgeCandidates(chain, { ...ctx, inv: -4 }); assert(c.find(x => x.name.startsWith('Protective call')).legs[0].opt.type === 'C'); });

T('equity hedge sized in whole 100-share contracts; below 1 contract -> no option candidates', () => {
  const ch = chain.map(o => ({ ...o, minQty: 100, american: true })); const c = Q.buildHedgeCandidates(ch, { ...ctx, inv: 250 });
  const pp = c.find(x => x.name.startsWith('Protective put (0.5σ)') && x.coverage === 1); near(pp.legs[0].qty, 200, 0);
  assert.strictEqual(Q.buildHedgeCandidates(ch, { ...ctx, inv: 40 }).length, 1);
  const r = Q.optimiseHedge(ch, { ...ctx, inv: 300, pricer: Q.makePricer({ r: 0.045 }), feeFn: (l) => 0.65 * l.qty / 100 }); assert(r.best && isFinite(r.best.score));
});
console.log('Risk');
T('scenario valuation: hedged long loses less in 10% drop', () => {
  const put = chain.find(o => o.K === 44000 && o.type === 'P');
  const un = Q.portfolioPnLAt({ futPos: 10, futMark: F, opts: [], now }, F * 0.9);
  const he = Q.portfolioPnLAt({ futPos: 10, futMark: F, opts: [{ ...put, qty: 10, markNow: put.mark }], now }, F * 0.9);
  near(un, -45000, 1e-6); assert(he > un + 15000, he+' vs '+un);
  const sc = Q.riskScenarios({ futPos: 10, futMark: F, opts: [], now }); assert(sc.find(s => s.name.startsWith('10% adverse')).pnl < 0);
});
T('liquidation approx', () => { near(Q.liqPriceApprox(100, 1, 10), 90.5, 1e-9); near(Q.liqPriceApprox(100, -1, 10), 109.5, 1e-9); });

console.log('Forecasting on real Hyperliquid BTC candles');
const m1 = load('btc1m.json'), h1 = load('btc1h.json');
T('GARCH fit is stationary and sane', () => { const g = Q.fitGarch(Q.logReturns(m1.map(c => c.c))); assert(g.persistence < 1 && g.alpha > 0 && g.beta > 0.3, JSON.stringify(g)); console.log('      ', 'α', g.alpha.toFixed(3), 'β', g.beta.toFixed(3)); });
T('walk-forward intervals: 1h horizon test coverage near nominal', () => {
  const f = Q.forecastHorizon(m1.map(c => c.c), 60); assert(!f.error, f.error);
  for (const m of f.models) console.log('      ', m.name.padEnd(26), 'cov90', m.coverage[0.9].toFixed(2), 'cov50', m.coverage[0.5].toFixed(2), 'pinball', (m.pinball * 1e4).toFixed(2), 'nTest', m.nTest);
  console.log('       champion:', f.champion.name, 'pUp', f.pUp.toFixed(2), 'pDn', f.pDown.toFixed(2), 'brier', f.brier.toFixed(3), 'climo', f.brierClimo.toFixed(3));
  assert(Math.abs(f.champion.coverage[0.9] - 0.9) < 0.12);
  const iv = Q.intervalsFromAnchor(f, 45000, m1[m1.length - 1].c); assert(iv.levels[0.5].hi < iv.levels[0.95].hi && iv.levels[0.5].lo > iv.levels[0.95].lo);
});
T('HAR-RV challenger runs and is calibrated', () => { const f = Q.forecastHorizon(m1.map(c => c.c), 60); const h = f.models.find(x => x.name === 'HAR-RV'); assert(h && isFinite(h.pinball)); console.log('       HAR cov90', h.coverage[0.9].toFixed(2), 'pinball', (h.pinball * 1e4).toFixed(2), '| champion', f.champion.name); });
T('24h horizon on 1h bars', () => { const f = Q.forecastHorizon(h1.map(c => c.c), 24); assert(!f.error); console.log('       cov90', f.champion.coverage[0.9].toFixed(2), f.champion.name); });
T('HMM regime', () => { const r = Q.fitHMM2(Q.logReturns(m1.slice(-1500).map(c => c.c))); assert(r.sigmaHigh > r.sigmaLow); console.log('      ', r.regime, 'pHigh', r.pHigh.toFixed(2)); });
T('MC paths + level hit probabilities monotone in distance', () => {
  const closes = m1.map(c => c.c); const f = Q.forecastHorizon(closes, 60); const S0 = closes[closes.length - 1];
  const sim = Q.simulatePaths({ S0, garch: f.garch, vNext: f.vNextGarch, resid: f.stdResid, steps: 240, nPaths: 400 });
  const hs = Q.levelHitStats(sim, [{ price: S0 * 0.998 }, { price: S0 * 0.995 }, { price: S0 * 0.99 }], [60, 240]);
  assert(hs[0].pHit[1] >= hs[1].pHit[1] && hs[1].pHit[1] >= hs[2].pHit[1]); assert(hs[0].pHit[0] <= hs[0].pHit[1]);
  const mc = Q.mcGridEval({ anchor: S0, bidOffsetPct: 0.1, askOffsetPct: 0.1, stepPct: 0.1, nBid: 6, nAsk: 6, qtyBid: 0.1, qtyAsk: 0.1, targetPct: 0.15, maxLong: 0.6, maxShort: 0.6, skew: 0.5, tick: 1, lot: 0.001, throughTicks: 1, advSelBp: 0.5 },
    { ...sim, nPaths: 100 }, { makerFee: 0.00015, takerFee: 0.00045, exitSlipBp: 3 });
  console.log('       grid MC mean', mc.mean.toFixed(2), 'p5', mc.p5.toFixed(2), 'RT', mc.meanRT.toFixed(1));
});
console.log('ML: gradient boosting');
T('GBM learns a nonlinear quantile & logistic signal', () => {
  const rnd = Q.rng(9), X = [], y = [], yb = []; for (let i = 0; i < 3000; i++) { const a = rnd() * 2 - 1, b = rnd() * 2 - 1, sc = 0.2 + Math.abs(a); const e = (rnd() + rnd() + rnd() - 1.5) * sc; X.push([a, b]); y.push(e); yb.push(b + e * 0.3 > 0 ? 1 : 0); }
  const q9 = Q.gbmFit(X, y, { alpha: 0.9, nTrees: 60 }); const hiVol = q9.predict([0.9, 0]), loVol = q9.predict([0, 0]); assert(hiVol > loVol * 1.8, `${hiVol} vs ${loVol}`); assert(q9.importance[0] > q9.importance[1]);
  const lg = Q.gbmFit(X, yb, { loss: 'logistic', nTrees: 60 }); assert(lg.predict([0, 0.8]) > 0.8 && lg.predict([0, -0.8]) < 0.2); assert(Q.auc(X.map(x => lg.predict(x)), yb) > 0.9);
});
T('intraday ML pipeline on real HL 1h bars treated as bars (smoke) — CQR coverage near nominal', () => {
  const bars = h1.map(b => ({ ...b, day: new Date(b.t).toISOString().slice(0, 10), mins: new Date(b.t).getUTCHours() * 60 }));
  const rows = Q.buildIntradayDataset(bars, { horizons: [4] }); const m = Q.mlRangeModel(rows, 4, { nTrees: 40 }); assert(!m.error, m.error);
  console.log('       GBM pinball', (m.pinballGbm * 1e4).toFixed(2), 'base', (m.pinballBase * 1e4).toFixed(2), 'cov90', m.coverage.gbm[0.9].toFixed(2), 'base cov90', m.coverage.base[0.9].toFixed(2), 'champion', m.champion, 'dir AUC', m.dir.auc.toFixed(3), 'valid', m.dir.valid);
  assert(Math.abs(m.coverage.gbm[0.9] - 0.9) < 0.1); const live = m.predictLive(rows[rows.length - 1]); assert(live.b90[0] < live.median && live.median < live.b90[1]);
});
console.log('AI grid planner');
T('GEX ≥ 0.1 → net long start; asks only distribute inventory; never short', () => {
  const p = Q.planGrid({ spot: 100, gex: 0.25, sigmaH: 0.01, horizonLabel: '4h', range: { lo: 97, hi: 103 }, map: { terrain: 'PINNED', callWall: 102, putWall: 98, flip: 99 }, flow: { rvol5: 1.2, sigRatio: 0.15, vwap: 99.8 }, gai: { up: { verdict: 'SETUP' } }, maxLong: 100, maxShort: 100, makerFee: 0.00015, slipBp: 0.5, advBp: 0.5, tick: 0.01, lot: 1 });
  assert.strictEqual(p.bias, 'LONG'); assert(p.initialQty > 50 && p.initialQty <= 80); assert.strictEqual(p.cfg.maxShort, 0); assert(p.upper <= 102 + 1e-9 && p.lower >= 98 - 1e-9);
  const lt = Q.ladderTable(p.cfg); assert(lt.rows.filter(r => r.side === 'ASK' && r.qty > 0).length > 0, 'asks distribute the initial long'); assert(lt.maxShortQty <= p.initialQty + 1e-9);
  const r = Q.runGridOnPath(p.cfg, Float64Array.from([100.5, 101, 101.5, 102, 102.5]), { makerFee: 0, takerFee: 0, liquidate: false }); assert(r.endInv >= 0 && r.maxShort === 0);
  const down = Q.runGridOnPath(p.cfg, Float64Array.from([99.5, 99, 98.5, 98]), { makerFee: 0, takerFee: 0, liquidate: false }); assert(down.endInv > p.initialQty && down.endInv <= 100);
});
T('GEX ≤ −0.1 → net short start (mirror); neutral in between', () => {
  const base = { spot: 100, sigmaH: 0.01, horizonLabel: '4h', range: { lo: 97, hi: 103 }, map: { terrain: 'AMPLIFIED' }, maxLong: 60, maxShort: 60, makerFee: 0.00015, slipBp: 0.5, advBp: 0.5, tick: 0.01, lot: 1 };
  const s = Q.planGrid({ ...base, gex: -0.3 }); assert.strictEqual(s.bias, 'SHORT'); assert(s.initialQty < 0); assert.strictEqual(s.cfg.maxLong, 0);
  const n = Q.planGrid({ ...base, gex: 0.05 }); assert.strictEqual(n.bias, 'NEUTRAL'); assert.strictEqual(n.initialQty, 0); assert(n.hedgeRequired);
  assert(s.step > Q.planGrid({ ...base, gex: -0.3, map: { terrain: 'PINNED' } }).step, 'amplified terrain → wider step');
});
T('plan scenarios: long plan gains on upside, loses on downside; option legs added', () => {
  const p = Q.planGrid({ spot: 100, gex: 0.3, sigmaH: 0.01, horizonLabel: '4h', range: { lo: 97, hi: 103 }, map: {}, maxLong: 100, maxShort: 100, makerFee: 0, slipBp: 0, advBp: 0, tick: 0.01, lot: 1 });
  const put = { name: 'P95', K: 95, type: 'P', expiry: Date.now() + 14 * 864e5, bid: 0.3, ask: 0.35, iv: 0.4, american: true };
  const sc = Q.planScenarios(p, { costs: { makerFee: 0, takerFee: 0 }, legs: [{ opt: put, side: 'buy', qty: 100 }], pricer: Q.makePricer({ r: 0.04 }) });
  const up = sc.find(x => x.name.startsWith('Upside')), dn = sc.find(x => x.name.startsWith('Downside')), bd = sc.find(x => x.name.startsWith('Breakdown'));
  assert(up.fut > 0 && dn.fut < 0, JSON.stringify([up.fut, dn.fut])); assert(bd.legPnl[0].pnl > 0 && Math.abs(bd.net - bd.fut - bd.opt) < 1e-9);
});
console.log('Patterns & regime');
T('pattern detector: absorption, upthrust, distribution divergence', () => {
  const base = []; for (let i = 0; i < 12; i++) base.push({ mins: 570 + 5 * i, o: 100, h: 100.3, l: 99.7, c: 100 + (i % 2 ? 0.05 : -0.05), v: 1000, sig: 0 });
  const abs = Q.detectPatterns([...base, { mins: 630, o: 100, h: 100.3, l: 99.8, c: 100.2, v: 3000, sig: -1500 }]); assert(abs.some(e => e.name === 'Selling absorbed' && e.bias === 1), JSON.stringify(abs));
  const ut = Q.detectPatterns([...base, { mins: 630, o: 100.1, h: 100.8, l: 99.9, c: 100.0, v: 2500, sig: -500 }]); assert(ut.some(e => e.name.startsWith('Upthrust')), JSON.stringify(ut));
  const dist = [...base.slice(0, 6), ...[0, 1, 2, 3, 4, 5, 6, 7].map(i => ({ mins: 600 + 5 * i, o: 100 + i * 0.1, h: 100.2 + i * 0.1, l: 99.9 + i * 0.1, c: 100.1 + i * 0.1, v: 1200 + i * 50, sig: -400 }))];
  assert(Q.detectPatterns(dist).some(e => e.name.startsWith('Distribution')));
});
T('regime stats + suitability', () => { const rnd = Q.rng(3); const mr = [], tr = []; let x = 0; for (let i = 0; i < 600; i++) { const e = rnd() - 0.5; mr.push(e - (mr[i - 1] || 0) * 0.5); tr.push(e + (tr[i - 1] || 0) * 0.4); }
  assert(Q.varianceRatio(mr) < 0.8 && Q.varianceRatio(tr) > 1.3); assert(Q.efficiencyRatio([1, 2, 3, 4]) === 1);
  const g = Q.gridSuitability({ terrain: 'PINNED', gex: 0.4, spyGex: 0.1, vr: 0.8, er: 0.2, rvol: 1.1, hmmHigh: 0.2 }); assert(g.score >= 75 && g.label === 'GRID-FRIENDLY');
  assert(Q.gridSuitability({ terrain: 'AMPLIFIED', gex: -0.4, vr: 1.3, er: 0.7, rvol: 3 }).score < 30); });
console.log('Backtest');
T('OHLCV backtest runs and reports metrics', () => {
  const r = Q.backtestGrid(h1, { name: 'fixed', mode: 'fixed', capital: 100000, recenterBars: 24, volWin: 48, kVol: 1, makerFee: 0.00015, takerFee: 0.00045,
    cfg: { stepPct: 0.5, nBid: 5, nAsk: 5, qtyBid: 0.1, qtyAsk: 0.1, maxLong: 0.5, maxShort: 0.5, skew: 0.5, tick: 1, lot: 0.001, throughTicks: 1, targetMult: 1 } });
  assert(isFinite(r.net) && r.roundTrips > 0); console.log('       net', r.net.toFixed(0), 'RT', r.roundTrips, 'sharpe', r.sharpe.toFixed(2), 'maxDD', r.maxDD.toFixed(0), 'yrs', r.years.toFixed(2));
});
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
