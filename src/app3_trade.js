/* ===== APP PART 3: config, paper trading, kill switches, P&L, AI recommendation, hedge, risk, backtest ===== */
const CFG_FIELDS = { mode: 's', anchor: 'n', bidOff: 'n', askOff: 'n', step: 'n', target: 'n', nBid: 'n', nAsk: 'n', qBid: 'n', qAsk: 'n', growth: 'n', skew: 'n', maxL: 'n', maxS: 'n', short: 's', through: 'n',
  rth: 's', maker: 'n', taker: 'n', slip: 'n', adv: 'n', fund: 's', acct: 's', cap: 'n', lev: 'n', ptgt: 'n', lBid: 's', lAsk: 's', dloss: 'n', dd: 'n', mu: 'n', ud: 'n', hp: 'n', hold: 'n', stale: 'n' };
function readCfg() { const c = {}; for (const [k, t] of Object.entries(CFG_FIELDS)) { const el = $('c_' + k); if (!el) continue; c[k] = t === 'n' ? parseFloat(el.value) : el.value; } return c; }
function writeCfg(c) { for (const k of Object.keys(CFG_FIELDS)) if (c[k] != null && $('c_' + k)) { let v = c[k]; if (CFG_FIELDS[k] === 'n' && typeof v === 'number' && isFinite(v)) v = +v.toFixed(k === 'anchor' ? (typeof pxd === 'function' ? pxd() : 4) : 6); $('c_' + k).value = v; } }
const parseList = t => (t || '').split(/[,\s]+/).filter(Boolean).map(Number).filter(x => isFinite(x) && x >= 0);
/* returns a message if the user has not entered the share sizes the grid needs (no defaults are assumed) */
function needSizes(c = S.cfg) {
  if (!c) return 'config not loaded'; const miss = [];
  const lb = parseList(c.lBid), la = parseList(c.lAsk);
  if (!(c.qBid > 0) && !lb.length) miss.push('shares per bid level (or custom bid sizes)');
  if (c.short !== '0' && !(c.qAsk > 0) && !la.length) miss.push('shares per ask level (or custom ask sizes)');
  if (!(c.maxL >= 0) || !isFinite(c.maxL)) miss.push('max long inventory');
  if (c.short !== '0' && !(isFinite(c.maxS) && c.maxS >= 0)) miss.push('max short inventory');
  return miss.length ? 'Enter your ' + miss.join(', ') + ' in the config panel — share sizes have no defaults.' : null;
}
function gridCfg(c = S.cfg, anchorOverride) {
  return { qtyListBid: parseList(c.lBid), qtyListAsk: parseList(c.lAsk), anchor: anchorOverride ?? c.anchor, bidOffsetPct: c.bidOff, askOffsetPct: c.askOff, stepPct: c.step, nBid: parseList(c.lBid).length && !(c.qBid > 0) ? parseList(c.lBid).length : c.nBid | 0, nAsk: parseList(c.lAsk).length && !(c.qAsk > 0) ? parseList(c.lAsk).length : c.nAsk | 0, qtyBid: c.qBid > 0 ? c.qBid : 0, qtyAsk: c.qAsk > 0 ? c.qAsk : 0, qtyGrowth: c.growth || 1,
    targetPct: c.target, maxLong: c.maxL > 0 ? c.maxL : 0, maxShort: c.short === '0' || !(c.maxS > 0) ? 0 : c.maxS, skew: c.skew, tick: S.spec.tick, lot: S.spec.lot, throughTicks: c.through | 0, slipBp: c.slip, advSelBp: 0, allowShort: c.short !== '0' };
}
const costs = (c = S.cfg) => ({ makerFee: c.maker / 100, takerFee: c.taker / 100, exitSlipBp: Math.max(c.slip, 2), method: c.acct });
const fundingPerHour = () => S.cfg.fund !== '' && S.cfg.fund != null && isFinite(parseFloat(S.cfg.fund)) ? parseFloat(S.cfg.fund) / 100 : (S.mkt.funding != null ? S.mkt.funding / S.mkt.fundingIntervalH : 0);

/* ---------- paper trading ---------- */
function paperKey() { return `paper_${S.exch}_${S.dex}_${S.sym}`; }
function startPaper(restore = true) {
  const ns = needSizes(); if (ns) { alert('Paper trading not started: ' + ns); $('c_mode').value = 'analytics'; S.cfg.mode = 'analytics'; return; }
  const ev = restore ? store.get(paperKey(), null) : null;
  const ledger = new Q.Ledger({ method: S.cfg.acct, makerFee: S.cfg.maker / 100, takerFee: S.cfg.taker / 100 });
  const strat = new Q.GridStrategy(gridCfg(), ledger);
  S.paper = { ledger, strat, events: [], started: Date.now(), lastFundHour: Math.floor(Date.now() / 36e5) };
  if (ev && ev.events?.length) { for (const e of ev.events) { if (e.k === 'f') ledger.fill(e.side, e.qty, e.px, e.t, { liquidity: e.liq, slipBp: e.slip, tag: e.tag }); else ledger.applyFunding(e.rate, e.mark); }
    S.paper.events = ev.events; S.paper.started = ev.started; S.dayStartEq = ev.dayStartEq ?? null; S.peakEq = ev.peakEq ?? 0;
    log(`Paper ledger restored: ${ev.events.length} events, position ${fmt(ledger.position, 4)}. Grid re-armed fresh around anchor.`); }
  else log('Paper trading started — grid armed at anchor ' + fp(S.cfg.anchor));
}
function persistPaper() { if (S.paper) store.set(paperKey(), { events: S.paper.events.slice(-5000), started: S.paper.started, dayStartEq: S.dayStartEq, peakEq: S.peakEq }); }
function paperOnTrade(prev, px, t) {
  if (S.cfg?.mode !== 'paper' || !S.paper || S.kill.estop) return;
  const fills = S.paper.strat.onMove(prev, px, Date.now());
  for (const f of fills) { S.paper.events.push({ k: 'f', side: f.side, qty: f.qty, px: f.price, t: Date.now(), liq: 'maker', slip: S.paper.strat.cfg.slipBp, tag: f.id });
    log(`PAPER FILL ${f.side.toUpperCase()} ${fmt(f.qty, 4)} @ ${fp(f.price)} [${f.kind === 'tp' ? 'take-profit' : 'grid L' + f.level}] → pos ${fmt(S.paper.ledger.position, 4)}`, 'fill'); }
  if (fills.length) persistPaper();
}
function paperFunding() {
  if (!S.paper || S.cfg.mode !== 'paper') return; const h = Math.floor(Date.now() / 36e5);
  if (h > S.paper.lastFundHour && S.mkt.mark) { const rate = fundingPerHour(); const pay = S.paper.ledger.applyFunding(rate, S.mkt.mark); S.paper.lastFundHour = h;
    S.paper.events.push({ k: 'u', rate, mark: S.mkt.mark, t: Date.now() }); persistPaper(); if (pay) log(`Funding ${rate >= 0 ? 'paid' : 'received'}: ${usd(Math.abs(pay))} (rate ${fmt(rate * 100, 5)}%/h)`); }
}
function flattenPaper() {
  if (!S.paper || !S.paper.ledger.position) return; const L = S.paper.ledger; const side = L.position > 0 ? 'sell' : 'buy'; const px = side === 'sell' ? S.mkt.bid : S.mkt.ask;
  const q = Math.abs(L.position); L.fill(side, q, px, Date.now(), { liquidity: 'taker', slipBp: S.cfg.slip, tag: 'FLATTEN' });
  S.paper.events.push({ k: 'f', side, qty: q, px, t: Date.now(), liq: 'taker', slip: S.cfg.slip, tag: 'FLATTEN' }); persistPaper(); log(`PAPER FLATTEN ${side} ${fmt(q, 4)} @ ${fp(px)} (taker)`, 'fill');
}

/* ---------- options book (paper hedges) ---------- */
const optMark = name => S.opt.chain.find(o => o.name === name);
function optionsPnL() {
  let unreal = 0, premPaid = 0, premRecv = 0, delta = 0, gamma = 0, theta = 0, vega = 0; const now = Date.now(); const rows = [];
  for (const p of S.optPos) { const m = optMark(p.name); const mk = m ? m.mark : null; const u = mk != null ? p.qty * (mk - p.entry) : 0; unreal += u;
    if (p.qty > 0) premPaid += p.qty * p.entry; else premRecv += -p.qty * p.entry;
    if (m) { const T = (p.expiry - now) / 864e5 / 365; const g = pricer().greeks({ K: p.K, type: p.type, american: true }, m.F, T, m.iv); delta += p.qty * g.delta; gamma += p.qty * g.gamma; theta += p.qty * g.theta; vega += p.qty * g.vega; }
    rows.push({ ...p, mark: mk, unreal: u, iv: m?.iv }); }
  return { rows, unreal, realized: S.optRealized, fees: S.optFees, premPaid, premRecv, net: unreal + S.optRealized - S.optFees, delta, gamma, theta, vega };
}
function paperExecuteHedge(h) {
  if (!h || !h.legs.length) return;
  if (h.premium > S.cfg.hp) { alert(`Blocked: net premium ${usd(h.premium)} exceeds your max hedge premium ${usd(S.cfg.hp)}.`); return; }
  if (!confirm(`Paper-execute hedge "${h.name}"?\n\n${h.legs.map(l => `${l.side.toUpperCase()} ${l.qty / 100} contract(s) ${l.opt.name} @ ${usd(l.side === 'buy' ? l.opt.ask : l.opt.bid)}/sh (${usd((l.side === 'buy' ? l.opt.ask : l.opt.bid) * l.qty, 0)})`).join('\n')}\n\nNet premium ${usd(h.premium)} + fees ${usd(h.fees)}.\nPaper only — no real order is sent.`)) return;
  for (const l of h.legs) { const px = l.side === 'buy' ? l.opt.ask : l.opt.bid; const fee = OPTCFG.commission * l.qty / 100; S.optFees += fee;
    S.optPos.push({ name: l.opt.name, K: l.opt.K, type: l.opt.type, expiry: l.opt.expiry, qty: (l.side === 'buy' ? 1 : -1) * l.qty, entry: px, fee, t: Date.now() });
    log(`PAPER OPTION ${l.side.toUpperCase()} ${l.qty / 100}× ${l.opt.name} @ ${usd(px)} fee ${usd(fee)}`, 'fill'); }
  store.set('optPos', S.optPos); store.set('optFees', S.optFees);
}
function closeOption(i) {
  const p = S.optPos[i]; const m = optMark(p.name); if (!m) return alert('No live quote for ' + p.name);
  const px = p.qty > 0 ? m.bid : m.ask; if (!px) return alert('No executable quote on that side');
  if (!confirm(`Paper-close ${p.qty > 0 ? 'SELL' : 'BUY'} ${Math.abs(p.qty) / 100} contract(s) ${p.name} @ ${usd(px)}?`)) return;
  const fee = OPTCFG.commission * Math.abs(p.qty) / 100; S.optRealized += p.qty * (px - p.entry); S.optFees += fee; S.optPos.splice(i, 1);
  store.set('optPos', S.optPos); store.set('optRealized', S.optRealized); store.set('optFees', S.optFees); log(`PAPER OPTION CLOSE ${p.name} @ ${usd(px)}`, 'fill');
}

/* ---------- portfolio snapshot & kill switches ---------- */
function portfolio() {
  const m = S.mkt.mark || mid(); const L = S.paper?.ledger; const fut = L ? L.summary(m) : null; const op = optionsPnL();
  const pos = L ? L.position : 0; const notional = Math.abs(pos) * (m || 0);
  const margin = notional / Math.max(1, S.cfg.lev); const eq = (fut?.net || 0) + op.net;
  const pc = pricer(); const optsForRisk = S.optPos.map(p => { const mk = optMark(p.name); const o = { K: p.K, type: p.type, expiry: p.expiry, qty: p.qty, iv: mk?.iv || 0.5, american: true, spread: mk ? (mk.ask - mk.bid) / 2 : 0 }; o.markNow = mk ? pc.price(o, m, (p.expiry - Date.now()) / 864e5 / 365, o.iv) : 0; return o; });
  return { m, fut, op, pos, notional, margin, util: margin / S.cfg.cap, eq, netDelta: pos + op.delta, liq: fut?.avgEntry ? Q.liqPriceApprox(fut.avgEntry, pos, S.cfg.lev) : null, pf: { futPos: pos, futMark: m, opts: optsForRisk, now: Date.now(), pricer: pc } };
}
function checkKill() {
  const r = [], now = Date.now(), c = S.cfg; const v = venue();
  const bookAge = (now - S.mkt.tBook) / 1000;
  if (S.mkt.tBook && bookAge > c.stale) r.push(`Stale order book: last update ${bookAge.toFixed(1)}s ago (limit ${c.stale}s)`);
  if (!v.sock?.up) r.push('Exchange WebSocket disconnected');
  const psr = typeof planStopReason === 'function' ? planStopReason() : null; if (psr) r.push(psr);
  const sess = Q.usSession(); if (c.rth !== '0' && sess !== 'RTH') r.push(`US market ${sess}: perp is trading off-hours against a stale stock reference (gap risk) — quoting restricted to regular hours by your setting`);
  if (S.paper && c.mode === 'paper') { const p = portfolio(); const d = new Date().toISOString().slice(0, 10);
    if (S.dayKey !== d) { S.dayKey = d; S.dayStartEq = p.eq; }
    S.peakEq = Math.max(S.peakEq || 0, p.eq);
    if (p.eq - S.dayStartEq < -c.dloss) r.push(`Daily loss ${usd(p.eq - S.dayStartEq)} breached limit ${usd(-c.dloss)}`);
    if (p.eq - S.peakEq < -c.dd) r.push(`Drawdown ${usd(p.eq - S.peakEq)} breached limit ${usd(-c.dd)}`);
    if (p.util * 100 > c.mu) r.push(`Margin utilisation ${pct(p.util)} > ${c.mu}%`);
    const udLim = c.ud > 0 ? c.ud : c.maxL; if (udLim > 0 && Math.abs(p.netDelta) > udLim) r.push(`Unhedged net delta ${fmt(p.netDelta, 4)} > limit ${udLim} → risk-increasing quotes paused (hedge or reduce)`);
    const old = S.paper.ledger.lots[0]; if (old && now - old.t > c.hold * 36e5) S.holdAlert = `Inventory lot held ${((now - old.t) / 36e5).toFixed(1)}h > max ${c.hold}h`; else S.holdAlert = null;
    S.paper.strat.riskOff = r.length > 0; S.paper.strat.riskOffReason = r[0];
    if (r.join() !== (S.kill.reasons || []).join()) { if (r.length) log('RISK CONTROL: risk-increasing quotes stopped — ' + r.join(' | '), 'warn'); else if (S.kill.reasons.length) log('Risk controls clear — quoting resumed'); }
  }
  S.kill.reasons = r;
}

/* ---------- AI recommendation engine ---------- */
function subSim(nP, steps, S0) { const sim = S.sim; const out = new Float64Array(nP * steps); const k = S0 / sim.S0;
  for (let p = 0; p < nP; p++) for (let s = 0; s < steps; s++) out[p * steps + s] = sim.paths[p * sim.steps + s] * k; return { paths: out, steps, nPaths: nP, S0 }; }
async function runRecommendation() {
  if (S.recBusy) return; const f60 = S.fc[60], f240 = S.fc[240];
  const unsized = !!needSizes(); // no sizes entered: rank spreads/levels per 1 share per level (P&L scales ~linearly with size)
  if (!S.sim || !f60 || f60.error) { S.rec = { status: 'waiting', msg: 'Waiting for forecast engine (needs candle history).' }; return; }
  S.recBusy = true; const t0 = performance.now();
  try {
    const m = mid(); const c = S.cfg; const lam = +($('lam')?.value || 0.5); const steps = 240, nP = 120;
    const sim = subSim(nP, steps, m); const sig = f60.champion.sigmaH * 100; // 1h σ in %
    const liveAdv = S.of?.advSel; const adv = Math.max(c.adv, liveAdv != null ? liveAdv : 0);
    const cst = { ...costs(), fundingPerStep: fundingPerHour() / 60 };
    const minTarget = 2 * c.maker + (c.slip * 2 + adv * 2) / 100; // % needed to break even per round trip
    const cands = [];
    for (const sm of [0.15, 0.25, 0.4, 0.6]) for (const n of [4, 6, 10]) for (const tm of [1, 1.5]) for (const gr of (unsized ? [1] : [1, 1.25])) {
      const step = Q.roundTo(sig * sm, 0.001); const target = Q.roundTo(step * tm, 0.001); if (target <= minTarget) continue;
      const unitL = unsized ? 1 : c.maxL / ((gr === 1 ? n : (gr ** n - 1) / (gr - 1))), unitS = unsized ? (c.short === '0' ? 0 : 1) : (c.short === '0' ? 0 : c.maxS) / ((gr === 1 ? n : (gr ** n - 1) / (gr - 1)));
      const uMax = unsized ? { maxLong: n, maxShort: c.short === '0' ? 0 : n } : {};
      cands.push({ step, target, n, gr, cfg: { ...gridCfg(c, m), bidOffsetPct: step, askOffsetPct: step, stepPct: step, targetPct: target, nBid: n, nAsk: c.short === '0' ? n : n, qtyListBid: [], qtyListAsk: [], qtyBid: Q.floorTo(unitL, S.spec.lot) || S.spec.lot, qtyAsk: Q.floorTo(unitS, S.spec.lot) || S.spec.lot, qtyGrowth: gr, advSelBp: adv, ...uMax } }); }
    const mc0 = gridCfg(c, unsized ? m : undefined); const manual = { manual: true, cfg: unsized ? { ...mc0, qtyListBid: [], qtyListAsk: [], qtyBid: 1, qtyAsk: c.short === '0' ? 0 : 1, qtyGrowth: 1, maxLong: mc0.nBid, maxShort: c.short === '0' ? 0 : mc0.nAsk, advSelBp: adv } : { ...mc0, advSelBp: adv } };
    const all = [manual, ...cands];
    for (let i = 0; i < all.length; i++) { all[i].res = Q.mcGridEval(all[i].cfg, sim, cst); all[i].res.outs = null; all[i].score = all[i].res.mean + lam * all[i].res.cvar5; S.recProgress = (i + 1) / all.length; await sleep(0); }
    const ranked = cands.filter(x => x.res).sort((a, b) => b.score - a.score); const best = ranked[0];
    const noTrade = [];
    if (S.kill.reasons.length) noTrade.push(...S.kill.reasons);
    if (!best) noTrade.push(`No configuration clears costs: break-even round-trip target ${fmt(minTarget, 3)}% exceeds tested range`);
    else { if (best.res.mean <= 0) noTrade.push(`Best configuration has negative expected 4h P&L (${usd(best.res.mean)}) after fees, slippage, adverse selection (${fmt(adv, 2)}bp) and funding`);
      if (best.res.pLoss > 0.6) noTrade.push(`Probability of loss over 4h is ${pct(best.res.pLoss, 0)}`); }
    if (S.hmm?.pHigh > 0.85 && Math.abs(S.of?.flow5 || 0) > 0.5) noTrade.push('High-volatility regime with strongly one-sided aggressor flow (toxic flow)');
    const iv = Q.intervalsFromAnchor(f60, c.anchor, m), iv4 = f240 && !f240.error ? Q.intervalsFromAnchor(f240, c.anchor, m) : null;
    let hedge = null; if (best && S.opt.chain.length && !unsized) { const inv = Math.max(best.res.p95Long, 0) || c.maxL; hedge = hedgeFor(inv, Math.max(1, c.hold / 24)); }
    S.rec = { status: 'ok', t: Date.now(), ms: performance.now() - t0, mid: m, best, ranked: ranked.slice(0, 8), manual, adv, liveAdv, minTarget, lam, noTrade, doNotMM: noTrade.length > 0, iv, iv4, hedge, sig, nCands: cands.length, unsized, anchorGap: c.anchor ? (m / c.anchor - 1) * 100 : null };
  } catch (e) { S.rec = { status: 'error', msg: e.message }; log('Recommendation error: ' + e.message, 'err'); }
  S.recBusy = false; S.recProgress = null;
}
function applyRecommendation() {
  const b = S.rec?.best; if (!b) return;
  const un = S.rec.unsized;
  if (!confirm(`Apply AI grid to your config?\n\nstep ${b.step}% · target ${b.target}% · ${b.n} levels/side${un ? '' : ` · qty bid ${b.cfg.qtyBid} ask ${b.cfg.qtyAsk} · growth ${b.gr}`}\nanchor → ${fp(S.rec.mid)}${un ? '\n\nShare sizes are NOT set — enter your own sizes and max inventory afterwards.' : ''}\n\nYour previous config is saved and can be restored.`)) return;
  store.set('cfg_prev', S.cfg);
  const nc = un ? { ...S.cfg, anchor: Q.roundTo(S.rec.mid, S.spec.tick), bidOff: b.step, askOff: b.step, step: b.step, target: b.target, nBid: b.n, nAsk: b.n }
    : { ...S.cfg, anchor: Q.roundTo(S.rec.mid, S.spec.tick), bidOff: b.step, askOff: b.step, step: b.step, target: b.target, nBid: b.n, nAsk: b.n, qBid: b.cfg.qtyBid, qAsk: b.cfg.qtyAsk, growth: b.gr, lBid: '', lAsk: '' };
  writeCfg(nc); applyCfg(true); log('AI recommendation APPROVED and applied by user');
}

/* ---------- hedge ---------- */
function scenarioPrices(F, horizonDays) {
  const hz = HORIZONS.map(h => h.m).filter(mm => S.fc[mm] && !S.fc[mm].error); const target = horizonDays * 1440;
  const use = hz.find(mm => mm >= target) || hz[hz.length - 1]; const fc = S.fc[use]; const scale = Math.sqrt(Math.max(1, target / use));
  const z = fc.champion.zsorted, s = fc.champion.sigmaH * scale; const out = []; for (let i = 1; i < 400; i++) out.push(F * Math.exp(Q.quantileSorted(z, i / 400) * s));
  return { scen: out, sigmaH: s, basis: `${hName(use)} calibrated distribution${scale > 1 ? ` × √(${fmt(target / use, 1)})` : ''}` };
}
function hedgeFor(inv, horizonDays) {
  if (!S.opt.chain.length || !inv) return null; const F = S.opt.chain[0].F; const sp = scenarioPrices(F, horizonDays);
  const lam = +($('lam')?.value || 0.5);
  const r = Q.optimiseHedge(S.opt.chain, { inv, F, scen: sp.scen, horizonDays, now: Date.now(), sigmaH: sp.sigmaH, lambda: lam, coverages: [0.5, 1], pricer: pricer(), feeFn: l => OPTCFG.commission * l.qty / 100 });
  return { ...r, inv, F, horizonDays, basis: sp.basis, lam };
}

/* ---------- backtest ---------- */
async function runBacktest() {
  if (needSizes()) { S.bt = { status: 'error', msg: needSizes() }; return; }
  const src = $('btSrc').value; S.bt = { status: 'loading data…' }; renderActive();
  try {
    let bars, label;
    if (src === 'HL1h') { bars = await HL.candles(venueSym(), '1h', 5000); label = `Hyperliquid ${S.sym} perp 1h (≈208 days max)`; }
    else { bars = (await HL.candles(venueSym(), '4h', 5000)).slice(-2190); label = `Hyperliquid ${S.sym} perp 4h, up to 12 months (listing history permitting)`; }
    if (bars.length && $('btRth')?.value === '1') { bars = bars.filter(b => Q.usSession(b.t) === 'RTH'); label += ', US regular-hours bars only'; }
    if (bars.length < 300) throw new Error(`not enough history for ${S.sym} (${bars.length} bars — the perp may be newly listed)`);
    bars.forEach((b, i) => { b.prevImb = i && bars[i - 1].tbv != null && bars[i - 1].v ? (2 * bars[i - 1].tbv - bars[i - 1].v) / bars[i - 1].v : null; });
    const barH = src === 'HL4h' ? 4 : 1; const c = S.cfg; const rc = Math.max(1, Math.round(24 / barH));
    const base = { stepPct: c.step, nBid: c.nBid, nAsk: c.nAsk, qtyBid: c.qBid > 0 ? c.qBid : 0, qtyAsk: c.qAsk > 0 ? c.qAsk : 0, qtyListBid: parseList(c.lBid), qtyListAsk: parseList(c.lAsk), qtyGrowth: c.growth, maxLong: c.maxL, maxShort: c.short === '0' ? 0 : (c.maxS || 0), allowShort: c.short !== '0', skew: c.skew || 0.5, tick: S.spec.tick, lot: S.spec.lot, throughTicks: 1, targetMult: c.target / c.step, advSelBp: c.adv, slipBp: c.slip };
    const common = { capital: c.cap, recenterBars: rc, volWin: Math.round(72 / barH), makerFee: c.maker / 100, takerFee: c.taker / 100, fundingPerBar: (S.mkt.funding != null ? S.mkt.funding / S.mkt.fundingIntervalH : 0) * barH };
    // scale vol-based step so that its median ≈ the user's step (a-priori, no optimisation on test data)
    const specs = [{ name: 'Fixed-spread grid (your step)', mode: 'fixed' }, { name: 'Volatility-adjusted spread', mode: 'vol', kVol: 0.35 }, { name: 'Inventory-skewed + vol spread', mode: 'skew', kVol: 0.35 }, { name: 'GARCH range-based grid (walk-forward)', mode: 'garch', kVol: 0.35 }];
    if (bars[0].tbv != null) specs.push({ name: 'Order-flow-filtered (taker imbalance)', mode: 'flow', kVol: 0.35, flowThr: 0.15 });
    const res = []; const half = Math.floor(bars.length / 2);
    for (const sp of specs) { S.bt = { status: `running ${sp.name}…` }; renderActive(); await sleep(10);
      const full = Q.backtestGrid(bars, { ...common, ...sp, cfg: base }); const h1 = Q.backtestGrid(bars.slice(0, half), { ...common, ...sp, cfg: base }); const h2 = Q.backtestGrid(bars.slice(half - 600 > 0 ? half - 600 : 0), { ...common, ...sp, cfg: base });
      res.push({ ...full, h1, h2 }); }
    const bh = (bars[bars.length - 1].c / bars[0].c - 1);
    S.bt = { status: 'done', label, res, bars: bars.length, from: bars[0].t, to: bars[bars.length - 1].t, bh, barH };
    log(`Backtest complete: ${label}, ${bars.length} bars, ${res.length} strategies`);
  } catch (e) { S.bt = { status: 'error', msg: e.message }; log('Backtest: ' + e.message, 'err'); }
}
