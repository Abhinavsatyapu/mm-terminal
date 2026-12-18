/* ===== APP PART 2: order flow, forecasting, options intelligence, GAI/MAP, combined intelligence ===== */

/* ---------- order-flow engine ---------- */
const OF = {
  cvd: 0, walls: new Map(), wallEvents: [], depthHist: [], markQ: [], markouts: [], icLog: store.get('icLog_of', []), lastMid: null,
  reset() { this.snaps = []; this.bars1 = []; this.cvd = 0; this.walls = new Map(); this.wallEvents = []; this.depthHist = []; this.markQ = []; this.markouts = []; this.icLog = []; }
};
function mid() { return S.mkt.bid && S.mkt.ask ? (S.mkt.bid + S.mkt.ask) / 2 : S.mkt.last; }
function onBook(bids, asks, t, rest = false) {
  S.book = { bids, asks, t }; S.mkt.bid = bids[0]?.[0]; S.mkt.ask = asks[0]?.[0]; S.mkt.tBook = Date.now(); S.mkt.restFallback = rest;
  if (!S.mkt.src) S.mkt.src = 'Hyperliquid xyz';
  trackWalls();
  const now = Date.now(), D = OF.snaps || (OF.snaps = []); if (!D.length || now - D[D.length - 1].t >= 1000) { D.push({ t: now, mid: (bids[0]?.[0] + asks[0]?.[0]) / 2, b: bids.slice(0, 25), a: asks.slice(0, 25) }); while (D.length && D[0].t < now - 240e3) D.shift(); }
}
function onTrade(px, sz, side, t) {
  const prev = S.mkt.last ?? px; S.mkt.last = px; S.mkt.tTrade = Date.now();
  S.trades.push({ px, sz, side, t }); const cut = Date.now() - 15 * 6e4; while (S.trades.length && S.trades[0].t < cut) S.trades.shift();
  OF.cvd += side * sz;
  { const m = Math.floor(Date.now() / 6e4) * 6e4; const B = OF.bars1 || (OF.bars1 = []); let b = B[B.length - 1]; if (!b || b.t !== m) { b = { t: m, o: px, h: px, l: px, c: px, v: 0, sig: 0 }; B.push(b); if (B.length > 300) B.shift(); } b.h = Math.max(b.h, px); b.l = Math.min(b.l, px); b.c = px; b.v += sz; b.sig += side * sz; }
  // wall execution accounting
  const w = OF.walls.get(px); if (w) w.traded += sz;
  // adverse-selection markout queue: an aggressive sell would have filled OUR bid at px
  OF.markQ.push({ t: Date.now(), px, side });
  paperOnTrade(prev, px, t);
}
function trackWalls() {
  const all = [...S.book.bids.map(x => ({ px: x[0], sz: x[1], side: 'bid' })), ...S.book.asks.map(x => ({ px: x[0], sz: x[1], side: 'ask' }))];
  if (all.length < 6) return; const med = Q.quantile(all.map(x => x.sz), 0.5); const now = Date.now(); const seen = new Set();
  const depthN = Q.sum(all.map(x => x.sz * x.px)) || 1;
  for (const l of all) { if (l.sz >= 5 * med && l.sz * l.px > Math.max(50000, 0.08 * depthN)) { seen.add(l.px); const w = OF.walls.get(l.px);
      if (w) { w.sz = l.sz; w.max = Math.max(w.max, l.sz); w.last = now; if (l.sz > w.prevSz * 1.05 && w.traded > 0) w.replenish++; w.prevSz = l.sz; }
      else OF.walls.set(l.px, { px: l.px, side: l.side, sz: l.sz, max: l.sz, prevSz: l.sz, first: now, last: now, traded: 0, replenish: 0 }); } }
  const m = mid();
  for (const [px, w] of OF.walls) if (!seen.has(px)) {
    const inRange = S.book.bids.length && px >= S.book.bids[S.book.bids.length - 1][0] && px <= S.book.asks[S.book.asks.length - 1][0];
    if (now - w.last > 1500) { OF.walls.delete(px); const life = w.last - w.first; const crossed = w.side === 'bid' ? m <= px : m >= px;
      if (life >= 3000 && (inRange || Math.abs(px - m) / m < 0.002)) { const kind = w.traded >= 0.5 * w.max || crossed ? 'EXECUTED / absorbed' : (life < 15000 ? 'PULLED quickly (spoof-like)' : 'withdrawn');
        OF.wallEvents.unshift({ t: now, px, side: w.side, max: w.max, traded: w.traded, life: (now - w.first) / 1000, kind }); OF.wallEvents.length = Math.min(OF.wallEvents.length, 40); } } }
}
function computeOrderFlow() {
  const b = S.book.bids, a = S.book.asks, m = mid(); if (!b.length || !a.length || !m) return null;
  const sumN = (arr, n) => Q.sum(arr.slice(0, n).map(x => x[1]));
  const imb = n => { const x = sumN(b, n), y = sumN(a, n); return (x - y) / (x + y || 1); };
  const depth = p => ({ bid: Q.sum(b.filter(x => x[0] >= m * (1 - p)).map(x => x[0] * x[1])), ask: Q.sum(a.filter(x => x[0] <= m * (1 + p)).map(x => x[0] * x[1])) });
  const d10 = depth(0.001), d25 = depth(0.0025), d50 = depth(0.005);
  const now = Date.now(); OF.depthHist.push({ t: now, d: d50.bid + d50.ask }); while (OF.depthHist.length && OF.depthHist[0].t < now - 5 * 6e4) OF.depthHist.shift();
  const depthAvg = Q.mean(OF.depthHist.map(x => x.d)); const withdraw = depthAvg ? (d50.bid + d50.ask) / depthAvg - 1 : 0;
  const tr = S.trades; const w1 = tr.filter(t => t.t > now - 6e4), w15 = tr;
  const buy1 = Q.sum(w1.filter(t => t.side > 0).map(t => t.sz)), sell1 = Q.sum(w1.filter(t => t.side < 0).map(t => t.sz));
  const vol1 = buy1 + sell1, volAvg = Q.sum(w15.map(t => t.sz)) / Math.max(1, Math.min(15, (now - (w15[0]?.t || now)) / 6e4));
  const sizes = w15.map(t => t.sz * t.px).sort((x, y) => x - y); const bigThr = Math.max(Q.quantileSorted(sizes, 0.99) || 0, 50000);
  const large = w15.filter(t => t.sz * t.px >= bigThr).slice(-12).reverse();
  const cvd5 = Q.sum(tr.filter(t => t.t > now - 5 * 6e4).map(t => t.side * t.sz));
  const p5 = tr.find(t => t.t > now - 5 * 6e4); const dP5 = p5 ? (m - p5.px) / p5.px : 0;
  const tot5 = Q.sum(tr.filter(t => t.t > now - 5 * 6e4).map(t => t.sz)) || 1; const flow5 = cvd5 / tot5; // -1..1
  // absorption: heavy one-sided aggression without price progress
  const sigma1m = S.fc[15]?.champion ? S.fc[15].champion.sigmaH / Math.sqrt(15) : 0.0005;
  const absorption = Math.abs(flow5) > 0.25 && Math.abs(dP5) < 0.5 * sigma1m * Math.sqrt(5) ? (flow5 < 0 ? 'Aggressive selling absorbed by bids (passive buying)' : 'Aggressive buying absorbed by offers (passive selling)') : null;
  // markouts (adverse selection) 60s after aggressive prints
  while (OF.markQ.length && OF.markQ[0].t < now - 60000) { const q = OF.markQ.shift(); OF.markouts.push(q.side < 0 ? (m - q.px) / q.px * 1e4 : (q.px - m) / q.px * 1e4); if (OF.markouts.length > 3000) OF.markouts.shift(); }
  const advSel = OF.markouts.length > 50 ? -Q.mean(OF.markouts) : null; // positive = passive liquidity loses on average
  const i5 = imb(5), i20 = imb(20);
  const score = 100 * Math.tanh(0.9 * i20 + 0.6 * i5 * 0.5 + 1.2 * flow5);
  // IC logging every 15s -> forward 5-min return
  if (!OF.lastIc || now - OF.lastIc > 15000) { OF.lastIc = now; OF.icLog.push({ t: now, s: score, m }); if (OF.icLog.length > 3000) OF.icLog.shift(); store.set('icLog_of', OF.icLog.slice(-1500)); }
  const ic = icStats(OF.icLog, 5 * 6e4);
  const walls = [...OF.walls.values()].sort((x, y) => y.sz * y.px - x.sz * x.px).slice(0, 8);
  const bidClusters = [...b].sort((x, y) => y[1] - x[1]).slice(0, 3), askClusters = [...a].sort((x, y) => y[1] - x[1]).slice(0, 3);
  const thinSide = d25.bid < d25.ask * 0.6 ? 'bid' : d25.ask < d25.bid * 0.6 ? 'ask' : null;
  const ev = [], act = [];
  ev.push(`Top-5 imbalance ${pct(i5, 0)}, top-20 ${pct(i20, 0)} (bid-heavy > 0)`);
  ev.push(`5-min aggressor flow ${pct(flow5, 0)} of volume; CVD(5m) ${fmt(cvd5, 3)} vs price ${pct(dP5, 2)}`);
  ev.push(`Depth ±0.5%: ${usd(d50.bid, 0)} bid / ${usd(d50.ask, 0)} ask; vs 5-min avg ${pct(withdraw, 0)}`);
  ev.push(`Trade velocity ${(w1.length / 60).toFixed(1)}/s; 1-min volume ${vol1 ? (vol1 / (volAvg || 1)).toFixed(1) + '× 15-min avg' : '—'}`);
  if (advSel != null) ev.push(`60s markout of passive fills: ${fmt(advSel, 2)} bp ${advSel > 0 ? 'adverse' : 'favourable'} (n=${OF.markouts.length})`);
  if (absorption) ev.push(absorption);
  if (flow5 < -0.3 && dP5 < 0) act.push('Bid side faces adverse selection (sellers aggressive & price falling) → widen bid spread / reduce bid size');
  if (flow5 > 0.3 && dP5 > 0) act.push('Ask side faces adverse selection (buyers aggressive & price rising) → widen ask spread / reduce short accumulation');
  if (withdraw < -0.3) act.push('Liquidity withdrawing (>30% below 5-min average) → widen both sides, reduce size');
  if (thinSide) act.push(`Thin ${thinSide} book within 0.25% → price may accelerate ${thinSide === 'bid' ? 'down' : 'up'} through it`);
  if (absorption) act.push('Absorption detected → potential reversal zone near current price');
  if (!act.length) act.push('No order-flow condition requiring a spread change');
  return { i5, i20, d10, d25, d50, withdraw, buy1, sell1, vol1, volAvg, cvd: OF.cvd, cvd5, flow5, dP5, large, bigThr, absorption, advSel, score, ic, walls, bidClusters, askClusters, thinSide, ev, act, velocity: w1.length / 60 };
}
function icStats(logArr, fwdMs) {
  const xs = [], ys = []; for (let i = 0; i < logArr.length; i++) { const L = logArr[i]; const j = logArr.findIndex((x, k) => k > i && x.t >= L.t + fwdMs); if (j < 0) break; xs.push(L.s); ys.push(Math.log(logArr[j].m / L.m)); }
  const n = xs.length; if (n < 30) return { n, ic: null, t: null, valid: false };
  const ic = Q.spearman(xs, ys), t = ic * Math.sqrt((n - 2) / Math.max(1e-9, 1 - ic * ic)) / Math.sqrt(Math.max(1, fwdMs / 15000)); // overlap-adjusted
  return { n, ic, t, valid: Math.abs(t) > 2 };
}

/* ---------- forecasting pipeline ---------- */
const HORIZONS = [{ m: 15, k: 15, res: '1m' }, { m: 30, k: 30, res: '1m' }, { m: 60, k: 60, res: '1m' }, { m: 240, k: 4, res: '1h' }, { m: 480, k: 8, res: '1h' }, { m: 1440, k: 24, res: '1h' }];
const hName = m => m < 60 ? m + 'm' : (m / 60) + 'h';
async function loadCandles() {
  const v = venue(), s = venueSym();
  try {
    const [c1, c2] = await Promise.all([HL.candles(s, '1m', 5000), HL.candles(s, '1h', 5000)]);
    if (venueSym() !== s) return; // symbol changed while loading — discard
    S.candles1m = c1; S.candles1h = c2; S.tCandles = Date.now(); log(`Candles loaded: ${c1.length}×1m, ${c2.length}×1h (Hyperliquid ${venueSym()})`);
  } catch (e) { log('Candle history failed: ' + e.message, 'err'); }
}
async function runForecast() {
  if (S.candles1m.length < 1000) return;
  const c1 = S.candles1m.map(c => c.c), c2 = S.candles1h.map(c => c.c);
  for (const h of HORIZONS) { await sleep(0); const f = Q.forecastHorizon(h.res === '1m' ? c1 : c2, h.k); S.fc[h.m] = f; if (f.error) log(`Forecast ${hName(h.m)}: ${f.error}`, 'warn'); }
  S.hmm = Q.fitHMM2(Q.logReturns(c1.slice(-2000)));
  // MC paths (1m GARCH-FHS) for level-hit probabilities up to 24h
  const f60 = S.fc[60]; if (f60 && !f60.error) {
    const S0 = mid() || c1[c1.length - 1];
    const rr = Q.logReturns(c1.slice(-1500)).filter(isFinite); const med = Q.quantileSorted([...rr].sort((a, b) => a - b), 0.5);
    const mad = Q.quantileSorted(rr.map(x => Math.abs(x - med)).sort((a, b) => a - b), 0.5) * 1.4826; const maxVar = mad > 0 ? 9 * mad * mad : Infinity; // ≤3× robust 1m σ
    S.sim = Q.simulatePaths({ S0, garch: f60.garch, vNext: f60.vNextGarch, resid: f60.stdResid, steps: 1440, nPaths: 400, seed: 11, scale: Q.clamp(f60.champion.zStd || 1, 0.7, 1.6), maxVar });
    S.simT = Date.now();
  }
  S.fcT = Date.now(); computeHits();
}
function computeHits() {
  if (!S.sim || !S.cfg) return; const g = new Q.GridStrategy(gridCfg(), new Q.Ledger());
  const lv = g.slots.map(s => ({ price: s.price, id: s.id, side: s.side }));
  const cps = [15, 30, 60, 240, 480, 1440];
  const sim = S.sim; // rebase if anchor/live moved: scale paths to current mid
  const m = mid(); const scale = m ? m / sim.S0 : 1;
  const hs = Q.levelHitStats({ ...sim, S0: sim.S0 * scale, paths: scale === 1 ? sim.paths : sim.paths.map(x => x * scale) }, lv, cps);
  S.hits = hs.map((h, i) => ({ ...h, id: lv[i].id, side: lv[i].side }));
}

/* ---------- options intelligence ---------- */
function computeOptionsIntel() {
  const ch = S.opt.chain; if (!ch.length) { S.opt.intel = null; return; }
  const F = ch[0].F, now = Date.now(); const exps = [...new Set(ch.map(o => o.expiry))].sort((a, b) => a - b); const mult = 100;
  const term = exps.map(e => { const xs = ch.filter(o => o.expiry === e && o.iv > 0); if (!xs.length) return null; const T = (e - now) / 864e5 / 365;
    const atm = xs.reduce((a, b) => Math.abs(b.K - F) < Math.abs(a.K - F) ? b : a);
    const d = xs.map(o => ({ ...o, delta: Q.bs(F, o.K, T, o.iv, o.type).delta }));
    const nearest = (type, target) => { const c = d.filter(o => o.type === type); return c.length ? c.reduce((a, b) => Math.abs(b.delta - target) < Math.abs(a.delta - target) ? b : a) : null; };
    const c25 = nearest('C', 0.25), p25 = nearest('P', -0.25);
    return { e, days: T * 365, atmIv: atm.iv, rr25: c25 && p25 ? c25.iv - p25.iv : null, oi: Q.sum(xs.map(o => o.oi)), vol: Q.sum(xs.map(o => o.vol)) }; }).filter(Boolean);
  const callVol = Q.sum(ch.filter(o => o.type === 'C').map(o => o.vol)), putVol = Q.sum(ch.filter(o => o.type === 'P').map(o => o.vol));
  const callOI = Q.sum(ch.filter(o => o.type === 'C').map(o => o.oi)), putOI = Q.sum(ch.filter(o => o.type === 'P').map(o => o.oi));
  const gexAt = S2 => { let tot = 0; const byK = new Map(); for (const o of ch) { const T = (o.expiry - now) / 864e5 / 365; if (T <= 0 || !(o.iv > 0)) continue; const g = Q.bs(S2, o.K, T, o.iv, o.type).gamma * o.oi * mult * S2 * S2 * 0.01 * (o.type === 'C' ? 1 : -1); tot += g;
      const r = byK.get(o.K) || { K: o.K, callOI: 0, putOI: 0, gex: 0 }; if (o.type === 'C') r.callOI += o.oi; else r.putOI += o.oi; r.gex += g; byK.set(o.K, r); } return { tot, byK }; };
  const g0 = gexAt(F); const strikes = [...g0.byK.values()].sort((a, b) => a.K - b.K);
  let flip = null; { let prev = null; for (let i = -30; i <= 30; i++) { const s2 = F * (1 + i * 0.005); const gx = gexAt(s2).tot; if (prev && Math.sign(prev.g) !== Math.sign(gx)) { const f = prev.s + (s2 - prev.s) * Math.abs(prev.g) / (Math.abs(prev.g) + Math.abs(gx)); if (!flip || Math.abs(f - F) < Math.abs(flip - F)) flip = f; } prev = { s: s2, g: gx }; } }
  const magnets = [...strikes].sort((a, b) => (b.callOI + b.putOI) - (a.callOI + a.putOI)).slice(0, 6);
  const expConc = exps.map(e => ({ e, oi: Q.sum(ch.filter(o => o.expiry === e).map(o => o.oi)) })).sort((a, b) => b.oi - a.oi).slice(0, 5);
  const front = term.find(t => t.days > 2) || term[0];
  // local ATM-IV history -> IV rank once ≥20 sessions logged on this device
  let ivRank = null, ivPct = null; if (front) { const h = ivHist(S.sym); const d = new Date().toISOString().slice(0, 10); if (!h.length || h[h.length - 1].d !== d) { h.push({ d, iv: front.atmIv }); store.set('ivhist_' + S.sym, h.slice(-400)); }
    if (h.length >= 20) { const v = h.map(x => x.iv); const lo = Math.min(...v), hi = Math.max(...v); ivRank = (front.atmIv - lo) / ((hi - lo) || 1); ivPct = v.filter(x => x < front.atmIv).length / v.length; } }
  const rv = S.fc[1440]?.champion ? S.fc[1440].champion.sigmaH * Math.sqrt(365) : null;
  const unusual = ch.filter(o => o.vol > 500 && o.oi > 0 && o.vol > 2 * o.oi).sort((a, b) => b.vol * b.mark - a.vol * a.mark).slice(0, 12);
  const sig = [];
  if (front?.rr25 != null) sig.push(front.rr25 < -0.03 ? `Front 25Δ risk-reversal ${pct(front.rr25)} → puts bid over calls (downside-protection demand)` : front.rr25 > 0.01 ? `Front 25Δ risk-reversal +${pct(front.rr25)} → calls bid over puts (upside demand)` : 'Front skew normal/flat');
  if (rv && front) sig.push(`ATM IV ${pct(front.atmIv)} vs forecast vol ${pct(rv)} → options ${front.atmIv > rv * 1.15 ? 'RICH: outright puts have negative expectancy; spreads/collars favoured' : front.atmIv < rv * 0.9 ? 'CHEAP vs forecast: outright protection efficient' : 'fairly priced vs forecast'}`);
  sig.push(`Put/Call volume ${fmt(putVol / (callVol || 1), 2)} · OI ${fmt(putOI / (callOI || 1), 2)}`);
  if (flip) sig.push(`Model gamma-flip ≈ ${fmt(flip, 2)} (${flip > F ? 'above' : 'below'} spot) — dealer positioning assumed, not observed`);
  if (unusual.length) sig.push(`${unusual.length} contracts trading > 2× open interest today (unusual activity; opening/closing unknown)`);
  S.opt.intel = { F, term, callVol, putVol, callOI, putOI, pcVol: putVol / (callVol || 1), pcOI: putOI / (callOI || 1), strikes, flip, magnets, expConc, ivRank, ivPct, front, rv, sig, unusual, big: [] };
}

/* ---------- GAI / MAP configurable adapters ---------- */
const EXT = { GAI: store.get('ext_GAI', { url: '', path: '', bullHigh: true, manual: '', refresh: 60, log: [] }), MAP: store.get('ext_MAP', { url: '', path: '', bullHigh: true, manual: '', refresh: 60, log: [] }) };
const getPath = (o, p) => p ? p.split('.').reduce((a, k) => a == null ? a : a[k], o) : o;
async function pollExt(k) {
  const e = EXT[k]; let v = null, src = null;
  if (e.url) { try { const r = await fetch(e.url); const j = await r.json(); v = +getPath(j, e.path); src = e.url; e.err = null; } catch (er) { e.err = er.message; } }
  else if (e.manual !== '' && e.manual != null) { v = +e.manual; src = 'manual entry'; }
  if (v != null && isFinite(v)) { e.value = v; e.src = src; e.t = Date.now(); const m = mid(); if (m) { e.log.push({ t: Date.now(), s: e.bullHigh ? v : -v, m }); if (e.log.length > 2000) e.log.shift(); } store.set('ext_' + k, e); }
}
function intelTable() {
  const rows = []; const f60 = S.fc[60]; const of = S.of;
  if (f60 && !f60.error) { const tilt = f60.pUp - f60.pDown; const skill = 1 - f60.brier / f60.brierClimo;
    rows.push({ name: 'ML / statistical ensemble (1h)', sig: tilt, txt: `P(up) ${pct(f60.pUp, 0)} · P(down) ${pct(f60.pDown, 0)} · range champion ${f60.champion.name}`, rel: `Interval coverage valid (90% → ${pct(f60.champion.coverage[0.9], 0)} test); direction Brier skill ${fmt(skill * 100, 1)}%`, w: skill > 0.02 ? skill : 0 }); }
  if (of) rows.push({ name: 'Order flow', sig: of.score / 100, txt: `Score ${fmt(of.score, 0)}`, rel: of.ic.n < 30 ? `Collecting live IC samples (${of.ic.n}/30)` : `IC ${fmt(of.ic.ic, 3)}, t ${fmt(of.ic.t, 1)} (n=${of.ic.n})`, w: of.ic.valid && of.ic.ic > 0 ? of.ic.ic : 0 });
  const oi = S.opt.intel; if (S.feed?.optFlow && !S.feed.optFlow.warming) { const X = S.feed.optFlow.day, g = X.callAsk + X.callBid + X.putAsk + X.putBid; rows.push({ name: 'Options flow (engine, free)', sig: g ? X.net / g : null, txt: `net bullish premium today ${usd(X.net, 0)} of ${usd(g, 0)} traded`, rel: 'Logged for validation; feeds TOP/BOTTOM evidence', w: 0, risk: true }); }
  rows.push({ name: 'Options positioning', sig: oi?.front?.rr25 != null ? Q.clamp(oi.front.rr25 * 10, -1, 1) : null, txt: oi ? `25Δ RR ${pct(oi.front?.rr25)} · P/C vol ${fmt(oi.pcVol, 2)}` : (S.opt.note || 'not loaded'), rel: 'Not backtested — historical option chains not connected', w: 0 });
  const F = S.feed && !S.feed.error ? S.feed : null;
  if (F) { rows.push({ name: 'GEX score (engine)', sig: F.gex?.norm ?? null, txt: `${F.gex ? F.gex.norm.toFixed(3) : '—'} · ${F.source || ''}`, rel: 'Rule input (±0.1 sets bias); predictive value is being logged for validation', w: 0, risk: true });
    rows.push({ name: 'MAP (engine)', sig: F.map?.score ?? null, txt: `${F.map?.terrain} · ${F.map?.loc} · flip ${F.map?.flip != null ? F.map.flip.toFixed(2) : '—'} · walls C ${F.map?.callWall} / P ${F.map?.putWall}`, rel: 'Sets step width (pinned → tighter, amplified → wider) and grid bounds', w: 0, risk: true });
    rows.push({ name: 'GAI (engine)', sig: null, txt: `up ${F.gai?.up?.verdict || '—'} · down ${F.gai?.down?.verdict || '—'}`, rel: 'Adjusts conviction / initial size (SETUP +, TRAP −)', w: 0, risk: true });
    if (F.flow) rows.push({ name: 'RVOL & tape (engine)', sig: F.flow.sigRatio, txt: `RVOL ${F.flow.rvol5 ?? '—'}× · tape ${F.flow.sigRatio != null ? (F.flow.sigRatio * 100).toFixed(0) + '%' : '—'} · ${F.flow.read}`, rel: 'RVOL widens the step; tape agreement adjusts conviction', w: 0, risk: true }); }
  for (const k of (F ? [] : ['GAI', 'MAP'])) { const e = EXT[k]; const ic = icStats(e.log, 15 * 6e4); rows.push({ name: k, sig: e.value != null ? null : null, txt: e.value != null ? `${fmt(e.value, 4)} (${e.src}, ${ago(e.t)})` : 'NOT CONNECTED — configure adapter below', rel: e.value == null ? 'definition unknown to terminal' : ic.n < 30 ? `logging (${ic.n}/30 samples)` : `IC ${fmt(ic.ic, 3)}, t ${fmt(ic.t, 1)}`, w: ic.valid && ic.ic > 0 ? ic.ic : 0 }); }
  if (S.hmm) rows.push({ name: 'Volatility regime (HMM)', sig: null, txt: `${S.hmm.regime} · P(high-vol) ${pct(S.hmm.pHigh, 0)}`, rel: `σ low ${fmt(S.hmm.sigmaLow * 1e4, 1)}bp / high ${fmt(S.hmm.sigmaHigh * 1e4, 1)}bp per 1m`, w: 0, risk: true });
  const W = Q.sum(rows.map(r => r.w)); rows.forEach(r => r.wn = W ? r.w / W : 0);
  const comb = W ? Q.sum(rows.filter(r => r.sig != null).map(r => r.sig * r.wn)) : null;
  return { rows, comb };
}
