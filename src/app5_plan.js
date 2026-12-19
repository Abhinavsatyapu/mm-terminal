/* ===== APP PART 5: engine feed, ML models, AI grid planner ===== */
const FEEDCFG = store.get('feedcfg', { base: /^https?:/.test(location.protocol) && !/localhost|127\.0\.0\.1/.test(location.hostname) ? location.origin + '/feed' : '' }); // on Cloudflare Pages the feed is same-origin
S.feed = null; S.ml = {}; S.mlT = 0; S.plan = null; S.planApproved = store.get('planApproved', null); S.planHedge = null;
async function loadFeed() {
  if (!FEEDCFG.base) { S.feed = null; return; }
  try { const b = FEEDCFG.base.replace(/\/$/, ''); const r = await fetch(`${b}/${S.sym}.json?t=${Math.floor(Date.now() / 30000)}`); if (!r.ok) throw new Error(r.status === 503 || r.status === 404 ? `${S.sym} has no engine data yet — the engine publishes it on its next cycle (≈1–2 min during US hours). Live Hyperliquid order flow below still works.` : 'Engine feed HTTP ' + r.status);
    const f = await r.json(); if (f.error) throw new Error(f.error); S.feed = { ...f, fetchedAt: Date.now() }; if (!OPTCFG.key) refreshOptions(true);
    if (!S.feedBars || S.feedBars.sym !== S.sym || Date.now() - S.feedBars.at > 10 * 6e4) { try { const rb = await fetch(`${b}/${S.sym}.bars5.json?t=${Math.floor(Date.now() / 6e5)}`); if (rb.ok) { const j = await rb.json(); S.feedBars = { sym: S.sym, at: Date.now(), bars: j.bars.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4], v: x[5] })) }; } } catch { }
      try { const rh = await fetch(`${b}/${S.sym}.hist.json?t=${Math.floor(Date.now() / 6e5)}`); S.feedHist = rh.ok ? { sym: S.sym, ...(await rh.json()) } : null; } catch { S.feedHist = null; } }
  } catch (e) { S.feed = { error: e.message }; }
}
/* GEX score fallback from the browser options chain (same formula as the portal: net/gross dealer $Γ) */
function gexFromChain() { const ch = S.opt.chain; if (!ch.length) return null; let c = 0, p = 0; const now = Date.now();
  for (const o of ch) { if (!(o.oi > 0) || !(o.iv > 0)) continue; const T = Math.max((o.expiry - now) / 864e5 / 365, 1 / 365); const g = Q.bs(o.F, o.K, T, o.iv, o.type).gamma * o.oi * 100 * o.F * o.F * 0.01; if (o.type === 'C') c += g; else p += g; }
  return c + p > 0 ? (c - p) / (c + p) : null; }
/* feed chain -> terminal chain format (used when no browser options key is set) */
function chainFromFeed() { const f = S.feed; if (!f?.chain?.length) return [];
  return f.chain.map(([cp, K, exp, bid, ask, iv, oi, vol]) => ({ name: `${S.sym} ${exp} ${K}${cp}`, K, type: cp, expiry: etExpiryMs(exp), F: f.spot, bid: bid || 0, ask: ask || 0, mark: bid > 0 && ask > 0 ? (bid + ask) / 2 : ask || bid, iv: iv || 0, oi, vol, minQty: 100, contractSize: 100, american: true })).filter(o => o.expiry > Date.now() && o.iv > 0); }
async function runML() {
  let bars = null, src = '';
  if (S.feedBars?.sym === S.sym && S.feedBars.bars.length > 1500) { bars = S.feedBars.bars; src = 'stock 5-min bars (engine feed, Yahoo, 60d)'; }
  else { try { const hb = await HL.candles(venueSym(), '5m', 5000); bars = hb.filter(b => Q.usSession(b.t) === 'RTH'); src = 'Hyperliquid perp 5-min bars, US regular hours (fallback — connect the engine feed for stock data)'; } catch (e) { S.ml = { error: e.message }; return; } }
  const nb = bars.map(b => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(b.t)).map(x => [x.type, x.value]));
    return { ...b, day: `${p.year}-${p.month}-${p.day}`, mins: (+p.hour % 24) * 60 + +p.minute }; }).filter(b => b.mins >= 570 && b.mins < 960);
  const hist = S.feedHist?.sym === S.sym ? S.feedHist : null; const rows = Q.buildIntradayDataset(nb, { horizons: [6, 12, 24], hist }); const out = { src, n: rows.length, optRows: rows.filter(r => r.hasOpt).length, models: {} };
  for (const H of [6, 12, 24]) { await sleep(0); const m = Q.mlRangeModel(rows, H, { nTrees: 60 }); out.models[H] = m; if (!m.error) m.live = m.predictLive(rows[rows.length - 1]); }
  S.ml = out; S.mlT = Date.now(); log(`ML retrained on ${rows.length} samples (${src})`);
}
const ML_H = { 6: '30m', 12: '1h', 24: '2h' };
function planHorizon() { // prefer ML champion 2h; fall back to GARCH 4h
  const m = S.ml?.models?.[24], px = mid(); if (m && !m.error && m.live) return { label: '2h', sigmaH: (m.live.b80[1] - m.live.b80[0]) / 2 / 1.2816, lo: px * Math.exp(m.live.b90[0]), hi: px * Math.exp(m.live.b90[1]), src: `ML ${m.champion} 2h 90% band (test coverage ${pct(m.coverage[m.champion.startsWith('GBM') ? 'gbm' : 'base'][0.9], 0)})`, ml: m };
  const f = S.fc[240]; if (f && !f.error) { const iv = Q.intervalsFromAnchor(f, px, px); return { label: '4h', sigmaH: f.champion.sigmaH, lo: iv.levels[0.9].lo, hi: iv.levels[0.9].hi, src: `${f.champion.name} 4h 90% interval` }; }
  return null;
}
async function buildPlan() {
  const ns = needSizes();
  const px = mid(); const hz = planHorizon(); if (!px || !hz) { S.plan = { error: 'waiting for live price and forecasts' }; return; }
  const f = S.feed && !S.feed.error ? S.feed : null; const gex = f?.gex?.norm ?? gexFromChain();
  const ml = hz.ml || S.ml?.models?.[12]; const mlDir = ml && !ml.error ? { valid: ml.dir.valid, pUp: ml.live?.pUp } : null;
  const thr = +($('pl_thr')?.value || store.get('gexThr', 0.1));
  const plan = Q.planGrid({ spot: px, gex, gexThr: thr, sigmaH: hz.sigmaH, horizonLabel: hz.label, range: { lo: hz.lo, hi: hz.hi }, map: f?.map, flow: f?.flow, gai: f?.gai, ofScore: S.of?.score, ml: mlDir,
    maxLong: ns ? 0 : (S.cfg.maxL || 0), maxShort: ns ? 0 : (S.cfg.short === '0' ? 0 : (S.cfg.maxS || 0)), makerFee: S.cfg.maker / 100, slipBp: S.cfg.slip, advBp: Math.max(S.cfg.adv, S.of?.advSel || 0), tick: S.spec.tick, lot: S.spec.lot });
  plan.noSizes = ns; plan.gex = gex; plan.gexSrc = f?.gex ? 'engine (Nasdaq book, portal formula)' : gex != null ? 'browser options chain' : 'unavailable'; plan.hz = hz; plan.t = Date.now();
  // option hedge for the worst-case inventory of this plan
  const chain = S.opt.chain.length ? S.opt.chain : chainFromFeed();
  if (chain.length && !ns) { const inv = plan.dir > 0 ? S.cfg.maxL : plan.dir < 0 ? -S.cfg.maxS : (S.cfg.maxL || 0);
    try { const F = chain[0].F; const sp = scenarioPrices(F, Math.max(1, S.cfg.hold / 24)); plan.hedge = Q.optimiseHedge(chain, { inv, F, scen: sp.scen, horizonDays: Math.max(1, S.cfg.hold / 24), now: Date.now(), sigmaH: sp.sigmaH, lambda: +($('lam')?.value || 0.5), coverages: [0.5, 1], pricer: pricer(), feeFn: l => OPTCFG.commission * l.qty / 100 }); plan.hedgeInv = inv; } catch (e) { plan.hedgeErr = e.message; } }
  const useHedge = plan.hedgeRequired || $('pl_hedge')?.value === '1'; const hb = plan.hedge?.best;
  const legs = useHedge && hb ? hb.legs.map(l => ({ ...l, fee: OPTCFG.commission * l.qty / 100 })) : [];
  plan.legs = legs; plan.useHedge = useHedge;
  if (ns) { plan.scen = []; plan.legs = []; S.plan = plan; return; }
  plan.scen = Q.planScenarios(plan, { costs: costs(), legs, pricer: pricer(), horizonDays: Math.max(1, S.cfg.hold / 24) });
  if (S.sim) { const sim = subSim(120, hz.label === '2h' ? 120 : 240, px); const mc = Q.mcGridEval(plan.cfg, sim, { ...costs(), fundingPerStep: fundingPerHour() / 60, liquidate: false }); mc.outs = null; plan.mc = mc; }
  S.plan = plan;
}
function approvePlan() {
  const p = S.plan; if (!p || p.error) return;
  const side = p.initialQty > 0 ? 'BUY' : p.initialQty < 0 ? 'SELL' : null;
  if (!confirm(`Approve AI grid plan for ${S.sym}?\n\nBias: ${p.bias}${side ? `\nInitial: ${side} ${Math.abs(p.initialQty)} sh at ~${fp(p.cfg.anchor)}` : ''}\nGrid: ${p.nBid} bids / ${p.nAsk} asks · step ${p.step.toFixed(3)}% · target ${p.target.toFixed(3)}%\nBid size ${p.qBid} · Ask size ${p.qAsk}\nStop grid above ${fp(p.upper)} / below ${fp(p.lower)}\n\n${S.cfg.mode === 'paper' ? 'Paper book: the initial order fills at the live ' + (side === 'BUY' ? 'ask' : 'bid') + ' (taker).' : 'Analytics mode: config only, no orders.'}`)) return;
  store.set('cfg_prev', S.cfg);
  const nc = { ...S.cfg, anchor: Q.roundTo(p.cfg.anchor, S.spec.tick), bidOff: +p.step.toFixed(4), askOff: +p.step.toFixed(4), step: +p.step.toFixed(4), target: +p.target.toFixed(4), nBid: p.nBid, nAsk: p.nAsk, qBid: p.qBid, qAsk: p.qAsk, growth: 1, lBid: '', lAsk: '',
    maxL: p.cfg.maxLong, maxS: p.cfg.maxShort, short: p.cfg.maxShort > 0 ? '1' : '0' };
  writeCfg(nc); applyCfg(true);
  S.planApproved = { t: Date.now(), sym: S.sym, bias: p.bias, upper: p.upper, lower: p.lower, initialQty: p.initialQty, anchor: p.cfg.anchor }; store.set('planApproved', S.planApproved);
  if (S.cfg.mode === 'paper' && S.paper && side) { const px = side === 'BUY' ? S.mkt.ask : S.mkt.bid; const L = S.paper.ledger; L.fill(side.toLowerCase(), Math.abs(p.initialQty), px, Date.now(), { liquidity: 'taker', slipBp: S.cfg.slip, tag: 'INITIAL' });
    S.paper.events.push({ k: 'f', side: side.toLowerCase(), qty: Math.abs(p.initialQty), px, t: Date.now(), liq: 'taker', slip: S.cfg.slip, tag: 'INITIAL' }); persistPaper(); log(`PAPER INITIAL ${side} ${Math.abs(p.initialQty)} @ ${fp(px)} (GEX bias ${p.bias})`, 'fill'); }
  if (confirm('Start the 5-second Grid Monitor for this grid now? (OK = running here in paper / your bot; you can change it on the Grid Monitor tab)')) { setMon(S.cfg.mode === 'paper' ? 'paper' : 'external'); }
  log(`AI grid plan APPROVED by user: ${p.bias}, step ${p.step.toFixed(3)}%, range ${fp(p.lower)}–${fp(p.upper)}`);
}
/* grid stop: outside the approved range, stop adding inventory (no automatic liquidation) */
function planStopReason() { const a = S.planApproved, m = mid(); if (!a || a.sym !== S.sym || !m) return null;
  if (m > a.upper) return `Price ${fp(m)} above approved grid top ${fp(a.upper)} — grid stopped (no new risk); re-plan or approve a new range`;
  if (m < a.lower) return `Price ${fp(m)} below approved grid bottom ${fp(a.lower)} — grid stopped; hedge or reduce (no automatic liquidation)`; return null; }

function R_plan() {
  const p = S.plan; const f = S.feed;
  const ctl = `<div class="grid3"><label>GEX threshold (±)<input id="pl_thr" type="number" step="0.01" value="${store.get('gexThr', 0.1)}" onchange="store.set('gexThr', +this.value)"></label>
   <label>Show options hedge<select id="pl_hedge"><option value="0">only if required (neutral)</option><option value="1">always include</option></select></label>
   <label>Risk aversion λ<input id="lam" type="number" step="0.1" value="${$('lam')?.value || 0.5}"></label></div>
   <div class="row" style="margin-top:6px"><button class="pri" onclick="buildPlan().then(renderActive)">Re-plan now</button><button onclick="runML().then(buildPlan).then(renderActive)">Retrain ML</button><span class="mu">auto re-plan every 60s · ML retrain every 15 min · nothing applied without your approval</span></div>
   <details style="margin-top:6px"><summary>Engine feed (GEX · MAP · GAI · RVOL · tape · option chain)</summary><div class="grid2"><label style="grid-column:1/-1">Feed base URL<input id="fd_base" value="${esc(FEEDCFG.base)}" placeholder="https://<your-cloudflare-site>/feed  or  https://raw.githubusercontent.com/<you>/<repo>/feed/feed"></label></div><button onclick="FEEDCFG.base=$('fd_base').value.trim();store.set('feedcfg',FEEDCFG);loadFeed().then(buildPlan).then(renderActive)">Save feed</button></details>`;
  const feedPill = !FEEDCFG.base ? '<span class="pill warn">ENGINE FEED NOT SET</span>' : f?.error ? `<span class="pill stale">FEED ERROR</span>` : f ? `<span class="pill live">FEED ${ago(Date.parse(f.at))}</span>` : '<span class="pill off">loading</span>';
  if (!p || p.error) return panel('AI grid plan — ' + S.sym, ctl + `<div class="note w">${esc(p?.error || 'building…')}</div>`, feedPill);
  const b = p.bias, col = b === 'LONG' ? 'up' : b === 'SHORT' ? 'dn' : 'wa'; const hz = p.hz; const m = mid();
  const head = `<div class="kpis">${kpi('Direction (GEX rule)', `<span class="${col}">${b === 'LONG' ? 'NET LONG' : b === 'SHORT' ? 'NET SHORT' : 'NEUTRAL'}</span>`)}${kpi('GEX score', p.gex != null ? sgn(p.gex, 3) : '—')}${kpi('Start grid at (anchor)', fp(p.cfg.anchor))}${kpi('Initial inventory', p.initialQty ? `<span class="${col}">${p.initialQty > 0 ? 'BUY' : 'SELL'} ${Math.abs(p.initialQty)} sh</span>` : 'flat')}
    ${kpi(`Predicted upside (${hz.label}, 90%)`, `${fp(hz.hi)} <span class="mu">${sgn((hz.hi / m - 1) * 100, 2)}%</span>`)}${kpi(`Predicted downside (${hz.label}, 90%)`, `${fp(hz.lo)} <span class="mu">${sgn((hz.lo / m - 1) * 100, 2)}%</span>`)}
    ${kpi('Stop grid ABOVE', fp(p.upper))}${kpi('Stop grid BELOW', fp(p.lower))}${kpi('Conviction', pct(p.conviction, 0))}${kpi('MAP terrain', p.terrain)}</div>
    <div class="note">Range source: ${esc(hz.src)} · GEX source: ${esc(p.gexSrc)}${f?.map ? ` · walls C ${f.map.callWall} / P ${f.map.putWall} · flip ${fmt(f.map.flip, 2)}` : ''}</div>`;
  const why = `<h4>Why</h4><ul class="ev">${p.reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>`;
  const params = tbl(['Parameter', 'Value', 'Driven by'], [
    ['Grid step / first-level spread', p.step.toFixed(3) + '%', `σ ${hz.label}, MAP ${p.terrain}, RVOL`], ['Round-trip target', p.target.toFixed(3) + '%', p.terrain === 'PINNED' ? '1.0× step (pinned → mean-reverting)' : '1.3× step'],
    ['Bid levels × size', `${p.nBid} × ${p.qBid} sh`, b === 'LONG' ? 'reload buys below anchor (buy low → target sell high)' : b === 'SHORT' ? 'buy back the short lower' : 'two-sided'],
    ['Ask levels × size', `${p.nAsk} × ${p.qAsk} sh`, b === 'LONG' ? 'distribute the initial long (sell high → target buy low)' : b === 'SHORT' ? 'add to short higher' : 'two-sided'],
    ['Max long / short', `${p.cfg.maxLong} / ${p.cfg.maxShort}`, b === 'LONG' ? 'net long only — never short' : b === 'SHORT' ? 'net short only — never long' : 'your limits'],
    ['Inventory skew', '0.5', 'sizes taper as inventory fills']].map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td style="text-align:left">${r[2]}</td></tr>`));
  const lad = Q.ladderTable(p.cfg, { makerFee: S.cfg.maker / 100 }).rows.sort((a, c) => c.price - a.price);
  const ladder = tbl(['Level', 'Price', 'Side', 'Shares', 'Take-profit at', 'TP profit'], lad.filter(r => r.qty > 0).map(r => `<tr><td>${r.side === 'BID' ? 'B' : 'A'}${r.level}</td><td>${fp(r.price)}</td><td class="${r.side === 'BID' ? 'up' : 'dn'}">${r.side === 'BID' ? 'BUY' : 'SELL'}</td><td>${fmt(r.qty, 0)}</td><td>${fp(r.side === 'BID' ? r.price * (1 + p.target / 100) : r.price * (1 - p.target / 100))}</td><td>${usd(r.tpProfit)}</td></tr>`));
  const legNames = (p.legs || []).map(l => `${l.side === 'buy' ? 'Long' : 'Short'} ${l.qty / 100}× ${l.opt.K}${l.opt.type} ${new Date(l.opt.expiry).toISOString().slice(5, 10)}`);
  const scen = tbl(['Scenario', 'End price', 'Futures P&L', 'Round trips', 'End inventory', ...legNames, 'Options total', 'NET'], p.scen.map(s => `<tr><td style="text-align:left">${s.name}</td><td>${fp(s.end)}</td><td>${sgnUsd(s.fut)}</td><td>${s.roundTrips}</td><td>${fmt(s.endInv, 0)}</td>${s.legPnl.map(x => `<td>${sgnUsd(x.pnl)}</td>`).join('')}<td>${sgnUsd(s.opt)}</td><td><b>${sgnUsd(s.net)}</b></td></tr>`))
    + (p.mc ? `<div class="kpis" style="margin-top:6px">${kpi(`Expected futures P&L (${hz.label}, MC)`, sgnUsd(p.mc.mean))}${kpi('CVaR 5%', sgnUsd(p.mc.cvar5))}${kpi('P(loss)', pct(p.mc.pLoss, 0))}${kpi('Expected round trips', fmt(p.mc.meanRT, 1))}</div>` : '')
    + '<div class="note">Futures P&L marks open inventory at the end price (realised round trips + unrealised − fees − slippage). Option legs revalued at the horizon with the American-option pricer, bought at ask / sold at bid, $0.65/contract commission.</div>';
  const H = p.hedge; const hedge = !H ? `<div class="note w">${S.opt.chain.length || f?.chain?.length ? esc(p.hedgeErr || 'no hedge evaluated') : 'No option chain: set the engine feed (Nasdaq chain) or an options key.'}</div>` :
    `<div class="note">${p.hedgeRequired ? '<b class="wa">Hedge REQUIRED</b> — neutral GEX regime.' : `<b class="up">Hedge optional</b> — your rule: GEX ${p.gex >= 0 ? '≥ +' : '≤ −'}${store.get('gexThr', 0.1)} allows running directionally unhedged.`} Evaluated for worst-case inventory ${fmt(p.hedgeInv, 0)} sh.</div>` +
    tbl(['Hedge', 'Legs', 'Cost', 'E[P&L]', 'CVaR5', 'Gap −30%', 'Δ after hedge'], [H.best, ...H.alternatives, H.unhedged].map((h, i) => `<tr${i === 0 ? ' class="hl"' : ''}><td style="text-align:left;white-space:normal">${i === 0 ? '★ ' : ''}${esc(h.name)}${h.legs.length ? '<br><span class="mu">' + h.legs.map(l => `${l.side} ${l.qty / 100}× ${l.opt.K}${l.opt.type} @ ${usd(l.side === 'buy' ? l.opt.ask : l.opt.bid)}`).join(' · ') + '</span>' : ''}</td><td>${h.nLegs}</td><td>${usd(h.cost)}</td><td>${sgnUsd(h.expected)}</td><td>${sgnUsd(h.cvar5)}</td><td>${sgnUsd(h.gapDown)}</td><td>${fmt(h.greeks.delta, 0)}</td></tr>`));
  const ev = []; if (f && !f.error) { ev.push(['GEX score', f.gex ? sgn(f.gex.norm, 3) : '—', 'net / gross dealer $Γ (portal formula)']); ev.push(['MAP', `${f.map.terrain} · ${f.map.loc}`, `flip ${fmt(f.map.flip, 2)} · call wall ${f.map.callWall} · put wall ${f.map.putWall}`]);
    if (f.gai) ev.push(['GAI', `up ${f.gai.up?.verdict} · down ${f.gai.down?.verdict}`, f.gai.up?.push ? `push +${fmt(f.gai.up.push.pct, 2)}% pace ${fmt(f.gai.up.push.pace, 2)}` : 'first-hour ignition rule']);
    if (f.flow) ev.push(['RVOL (5-min, same slot)', fmt(f.flow.rvol5, 2) + '×', `z ${fmt(f.flow.z5, 2)} · day stack ${fmt(f.flow.stack, 2)}×`], ['Signed tape', pct(f.flow.sigRatio, 0) + ' net', esc(f.flow.read)], ['VWAP / PDH / PDL', `${fmt(f.flow.vwap, 2)} / ${fmt(f.flow.pdh, 2)} / ${fmt(f.flow.pdl, 2)}`, `gap ${fmt(f.flow.gapPct, 2)}%`]);
    if (f.iv) ev.push(['ATM IV front / 8–30d / back', `${fmt(f.iv.front, 1)} / ${fmt(f.iv.mid, 1)} / ${fmt(f.iv.back, 1)}`, `term ${fmt(f.iv.term, 2)}`]); }
  if (S.of) ev.push(['Live order flow (Hyperliquid)', fmt(S.of.score, 0), S.of.act[0]]);
  const ml = hz.ml || S.ml?.models?.[12]; if (ml && !ml.error) ev.push(['ML direction', ml.dir.valid ? pct(ml.live?.pUp, 0) + ' up' : 'not used', `AUC ${fmt(ml.dir.auc, 3)} · Brier skill ${fmt(ml.dir.skill * 100, 1)}%`]);
  const evid = tbl(['Input', 'Reading', 'Detail'], ev.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td style="text-align:left;white-space:normal">${r[2]}</td></tr>`));
  const negEV = p.mc && p.mc.mean < 0 ? `<div class="rec no" style="margin-top:6px"><b class="dn">Expected futures P&L is negative (${usd(p.mc.mean)} over ${hz.label}, P(loss) ${pct(p.mc.pLoss, 0)}).</b> After fees, slippage and adverse selection this grid is not expected to make money right now — consider waiting or a wider range.</div>` : '';
  if (p.noSizes) return panel('AI grid plan — ' + S.sym, ctl + head + `<div class="note w" style="font-size:13px">${esc(p.noSizes)}<br>Bias, range, step and levels below are live; shares per level, the initial buy/sell, P&L and the hedge appear once you enter max long / max short inventory and tap <b>Apply config to grid</b>.</div>`, feedPill) + `<div class="cols">${panel('Grid parameters (dynamic)', params + why)}${panel('Evidence used', evid)}</div>`;
  const changed = S.planApproved && S.planApproved.sym === S.sym && (S.planApproved.bias !== p.bias || Math.abs(S.planApproved.upper / p.upper - 1) > 0.005) ? `<div class="note w">Market conditions changed since your last approval (${ago(S.planApproved.t)}): bias ${S.planApproved.bias} → ${p.bias}, range ${fp(S.planApproved.lower)}–${fp(S.planApproved.upper)} → ${fp(p.lower)}–${fp(p.upper)}. Approve to update.</div>` : '';
  return `${panel('AI grid plan — ' + S.sym, ctl + head + negEV + changed + `<div class="row" style="margin-top:8px"><button class="pri" onclick="approvePlan();renderActive()">Approve plan${S.cfg.mode === 'paper' ? ' & place initial order (paper)' : ''}</button>${H?.best?.legs.length ? `<button class="ok" onclick="paperExecuteHedge(S.plan.hedge.best)">Approve hedge (paper)…</button>` : ''}<span class="mu">planned ${ago(p.t)}</span></div>`, feedPill)}
   <div class="cols">${panel('Grid parameters (dynamic)', params + why)}${panel('Evidence used', evid)}</div>
   ${panel('Profit & loss — futures, option legs, net', scen)}
   <div class="cols">${panel('Grid ladder', ladder)}${panel('Options hedge', hedge)}</div>`;
}
function R_mlx() { // ML section appended to Model Performance tab
  const m = S.ml; if (!m || !m.models) return panel('Gradient-boosted ML models', `<div class="note">${m?.error ? esc(m.error) : 'training…'}</div>`);
  const rows = Object.entries(m.models).map(([H, x]) => x.error ? `<tr><td>${ML_H[H]}</td><td colspan="10" class="mu">${esc(x.error)}</td></tr>` : `<tr><td>${ML_H[H]}</td><td style="text-align:left">${x.champion}</td><td>${x.hold ? x.hold.auc.toFixed(3) : '—'}</td><td>${x.hold ? sgn(x.hold.skill * 100, 1) + '%' : '—'}</td><td>${fmt(x.pinballGbm * 1e4, 2)}</td><td>${fmt(x.pinballBase * 1e4, 2)}</td><td>${pct(x.coverage.gbm[0.9], 0)} / ${pct(x.coverage.base[0.9], 0)}</td><td>${pct(x.coverage.gbm[0.8], 0)} / ${pct(x.coverage.base[0.8], 0)}</td><td>${fmt(x.dir.auc, 3)}</td><td>${sgn(x.dir.skill * 100, 1)}%</td><td>${x.dir.valid ? '<span class="up">used</span>' : '<span class="mu">off</span>'}</td></tr>`);
  const imp = m.models[12] && !m.models[12].error ? m.models[12].importance.slice(0, 10).map(([k, v]) => `<tr><td>${k}</td><td><div class="bar"><i style="width:${(v * 100).toFixed(0)}%;background:var(--ac)"></i></div></td><td>${pct(v, 0)}</td></tr>`) : [];
  return `<div class="cols">${panel('Gradient-boosted quantile + direction models (walk-forward, conformal)', tbl(['Horizon', 'Champion', 'Range-hold AUC', 'Range-hold skill', 'Pinball GBM ×1e4', 'Pinball baseline', 'Cov 90% GBM/base', 'Cov 80% GBM/base', 'Dir AUC', 'Brier skill', 'Direction'], rows) + `<div class="note">Data: ${esc(m.src)} · ${m.n} samples · ${m.optRows || 0} with options/gamma history (engine) · 33 features: price/vol, order flow (tick-signed tape, cumulative delta, absorption, effort-vs-result), options/gamma (GEX, MAP, flip & wall distances, IV, GAI) · trained ${ago(S.mlT)}. Train 60% / calibrate 20% / test 20% (time-ordered, no shuffling). GBM must beat the volatility baseline on test pinball AND stay calibrated to become champion; direction is used only if AUC > 0.53 and Brier beats climatology. GEX/MAP/GAI history features join once the engine has logged ~60 sessions.</div>`)}${panel('What the 1h model relies on (feature importance)', tbl(['Feature', '', 'Share'], imp) + '<div class="note">Range-hold model = P(price stays within ±1.5σ over the horizon): the probability a grid band survives. Used when AUC > 0.55 and it beats the base rate.</div>')}</div>`;
}

/* ===== GEX Board: every engine ticker — GEX, direction, range, grid parameters ===== */
S.board = { rows: [], at: 0, busy: false, err: null };
async function loadBoard(force = false) {
  if (!FEEDCFG.base) { S.board.err = 'Engine feed URL not set'; return; }
  if (S.board.busy || (!force && Date.now() - S.board.at < 90e3)) return;
  S.board.busy = true; const b = FEEDCFG.base.replace(/\/$/, ''), tq = `t=${Math.floor(Date.now() / 30000)}`;
  try {
    const ir = await fetch(`${b}/index.json?${tq}`); const idx = await ir.json(); if (idx.error) throw new Error(idx.error);
    const syms = (idx.tickers || []).map(x => x.symbol); const out = []; let i = 0;
    await Promise.all(Array.from({ length: 5 }, async () => { while (i < syms.length) { const s = syms[i++]; try { const r = await fetch(`${b}/${s}.json?${tq}`); if (r.ok) out.push(await r.json()); } catch { } } }));
    S.board = { rows: out, at: Date.now(), feedAt: idx.at, spy: idx.spy, errors: idx.errors, busy: false, err: null };
  } catch (e) { S.board.err = e.message; S.board.busy = false; }
}
function boardPlan(f) {
  const thr = +store.get('gexThr', 0.1); const u = (S.universe || []).find(x => x.name === f.symbol);
  const live = f.symbol === S.sym && mid() ? mid() : null; const spot = live || f.spot; const etf = ['SPY', 'QQQ', 'IWM'].includes(f.symbol);
  const ivPct = f.iv?.front ?? f.iv?.mid ?? f.iv?.back; const ivA = ivPct ? ivPct / 100 : null;
  const H = 4, sig = ivA ? ivA * Math.sqrt(H / (252 * 6.5)) : null; // options-implied σ over a 4-hour grid horizon
  if (!sig) return { spot, err: 'no ATM IV' };
  const lo = spot * Math.exp(-1.645 * sig), hi = spot * Math.exp(1.645 * sig);
  const szDec = u?.szDec ?? 3, tick = hlTick(spot, szDec), lot = Math.pow(10, -szDec);
  const sized = !needSizes();
  const p = Q.planGrid({ spot, gex: f.gex?.norm ?? null, gexThr: thr, sigmaH: sig, horizonLabel: '4h', range: { lo, hi }, map: f.map, flow: f.flow, gai: f.gai,
    maxLong: sized ? S.cfg.maxL || 0 : 0, maxShort: sized ? (S.cfg.short === '0' ? 0 : S.cfg.maxS || 0) : 0, makerFee: S.cfg.maker / 100, slipBp: S.cfg.slip, advBp: S.cfg.adv, tick, lot });
  return { spot, lo, hi, sig, ivA, p, sized, live: !!live, etf };
}
function openPlanFor(sym) { ACTIVE = 'plan'; [...$('nav').children].forEach(b => b.classList.toggle('on', b.dataset.t === 'plan')); if (sym !== S.sym) switchSym(sym); else renderActive(); }
function R_gex() {
  const B = S.board; const thr = +store.get('gexThr', 0.1);
  const ctl = `<div class="row"><label style="width:150px">Show<select id="gb_f"><option value="all">all tickers</option><option value="pos">positive GEX (net long)</option><option value="neg">negative GEX (net short)</option><option value="neu">neutral</option></select></label>
    <label style="width:170px">Sort by<select id="gb_s"><option value="gex">GEX score (high→low)</option><option value="abs">|GEX| strength</option><option value="rvol">RVOL</option><option value="sym">ticker</option></select></label>
    <label style="width:120px">GEX threshold ±<input id="gb_thr" type="number" step="0.01" value="${thr}" onchange="store.set('gexThr', +this.value); renderActive()"></label>
    <button class="pri" onclick="loadBoard(true).then(renderActive)">Refresh</button><span class="mu">${B.at ? 'engine data ' + ago(Date.parse(B.feedAt)) + ' · loaded ' + ago(B.at) : ''}</span></div>`;
  if (B.err && !B.rows.length) return panel('GEX Board — direction, range & grid parameters', ctl + `<div class="note w">${esc(B.err)}. The board fills in once the <b>mm-engine</b> GitHub workflow has run (GitHub → mm-terminal → Actions → mm-engine → Run workflow).</div>`);
  if (!B.rows.length) return panel('GEX Board — direction, range & grid parameters', ctl + '<div class="note">loading engine data…</div>');
  const fsel = $('gb_f')?.value || 'all', ssel = $('gb_s')?.value || 'gex';
  let rows = B.rows.map(f => ({ f, g: f.gex?.norm ?? null, bp: boardPlan(f) }));
  const dirOf = g => g == null ? 'NEUTRAL' : g >= thr ? 'NET LONG' : g <= -thr ? 'NET SHORT' : 'NEUTRAL';
  const nPos = rows.filter(r => dirOf(r.g) === 'NET LONG').length, nNeg = rows.filter(r => dirOf(r.g) === 'NET SHORT').length, nNeu = rows.length - nPos - nNeg;
  rows = rows.filter(r => fsel === 'all' || (fsel === 'pos' && dirOf(r.g) === 'NET LONG') || (fsel === 'neg' && dirOf(r.g) === 'NET SHORT') || (fsel === 'neu' && dirOf(r.g) === 'NEUTRAL'));
  const etfFirst = (a, b) => (['SPY', 'QQQ', 'IWM'].includes(b.f.symbol) ? 1 : 0) - (['SPY', 'QQQ', 'IWM'].includes(a.f.symbol) ? 1 : 0);
  rows.sort((a, b) => etfFirst(a, b) || 0); rows.sort((a, b) => etfFirst(a, b) || (ssel === 'sym' ? a.f.symbol.localeCompare(b.f.symbol) : ssel === 'abs' ? Math.abs(b.g ?? 0) - Math.abs(a.g ?? 0) : ssel === 'rvol' ? (b.f.flow?.rvol5 ?? 0) - (a.f.flow?.rvol5 ?? 0) : (b.g ?? -9) - (a.g ?? -9)));
  const d2 = x => x == null || !isFinite(x) ? '—' : fmt(x, x >= 100 ? 2 : x >= 10 ? 2 : 3);
  const tr = rows.map(({ f, g, bp }) => { const dir = dirOf(g), dc = dir === 'NET LONG' ? 'up' : dir === 'NET SHORT' ? 'dn' : 'wa'; const p = bp.p;
    const sh = q => bp.sized ? fmt(q, q >= 10 ? 0 : 2) : '—';
    return `<tr${f.symbol === S.sym ? ' class="hl"' : ''}><td><b>${f.symbol}</b>${bp.etf ? ' <span class="mu">index ETF · stock price</span>' : ''}</td><td>${d2(bp.spot)}${bp.live ? ' <span class="up">●</span>' : ''}</td><td class="${g > 0 ? 'up' : g < 0 ? 'dn' : ''}"><b>${g == null ? '—' : (g > 0 ? '+' : '') + g.toFixed(3)}</b></td><td class="${dc}"><b>${dir}</b></td>
      <td>${f.map?.terrain || '—'}</td><td>${d2(f.map?.putWall)}</td><td>${d2(f.map?.flip)}</td><td>${d2(f.map?.callWall)}</td>
      ${bp.err ? `<td colspan="8" class="mu">${bp.err}</td>` : `<td>${d2(bp.lo)} – ${d2(bp.hi)}</td><td>${d2(p.lower)} – ${d2(p.upper)}</td><td>${p.step.toFixed(3)}%</td><td>${p.target.toFixed(3)}%</td>
      <td>${p.nBid} × ${sh(p.qBid)}</td><td>${p.nAsk} × ${sh(p.qAsk)}</td><td class="${dc}">${!bp.sized ? '—' : p.initialQty > 0 ? 'BUY ' + sh(p.initialQty) : p.initialQty < 0 ? 'SELL ' + sh(-p.initialQty) : 'flat'}</td><td>${pct(p.conviction, 0)}</td>`}
      <td>${f.flow?.rvol5 != null ? fmt(f.flow.rvol5, 2) + '×' : '—'}</td><td>${f.gai ? (f.gai.up?.verdict || '—') + ' / ' + (f.gai.down?.verdict || '—') : '—'}</td><td>${ivA_(bp)}</td>
      <td>${bp.etf ? '<span class="mu">regime</span>' : `<button onclick="openPlanFor('${f.symbol}')">Plan ▸</button>`}</td></tr>`; });
  const kp = `<div class="kpis">${kpi('Positive GEX → NET LONG', `<span class="up">${nPos}</span>`)}${kpi('Negative GEX → NET SHORT', `<span class="dn">${nNeg}</span>`)}${kpi('Neutral (|GEX| < ' + thr + ')', `<span class="wa">${nNeu}</span>`)}${kpi('SPY (engine)', B.spy ? `${fmt(B.spy.last, 2)} <span class="${B.spy.chg >= 0 ? 'up' : 'dn'}">${sgn(B.spy.chg, 2)}%</span>` : '—')}${kpi('Tickers', B.rows.length)}${kpi('US session', Q.usSession())}</div>`;
  return panel('GEX Board — direction, range & grid parameters', ctl + R_gexRegime() + kp + tbl(['Ticker', 'Spot', 'GEX score', 'Direction', 'MAP', 'Put wall', 'Gamma flip', 'Call wall', 'Range 4h (90%)', 'Grid bottom – top', 'Step', 'Target', 'Bids × sh', 'Asks × sh', 'Start with', 'Conviction', 'RVOL', 'GAI up/down', 'ATM IV', ''], tr)
    + `<div class="note">Direction = your rule: GEX ≥ +${thr} NET LONG (buy at the start; asks sell it higher, bids buy back lower) · GEX ≤ −${thr} NET SHORT (mirror) · otherwise NEUTRAL (two-sided grid + options hedge). Range = options-implied 4-hour 90% band (front ATM IV), capped by the put/call walls. Step widens with σ, RVOL and amplified (negative-gamma) MAP; conviction (initial size) rises with GAI SETUP, tape and order flow that agree. ${needSizes() ? '<b class="wa">Share columns fill in once you enter max long / max short inventory in the config panel.</b>' : `Sizes use your max inventory (long ${S.cfg.maxL}, short ${S.cfg.short === '0' ? 0 : S.cfg.maxS}).`} Tap <b>Plan ▸</b> for the full plan with P&L, ML ranges and hedge, then <b>Approve</b> to start the grid.</div>`);
}
const ivA_ = bp => bp.ivA ? pct(bp.ivA, 1) : '—';

/* ===== Market regime (SPY / QQQ / IWM GEX + breadth) ===== */
function marketRegime() {
  const rows = S.board.rows || []; const g = s => rows.find(r => r.symbol === s)?.gex?.norm ?? null;
  const spy = g('SPY'), qqq = g('QQQ'), iwm = g('IWM'); const stocks = rows.filter(r => !['SPY', 'QQQ', 'IWM'].includes(r.symbol) && r.gex);
  const breadth = stocks.length ? stocks.filter(r => r.gex.norm > 0).length / stocks.length : null;
  let label = 'UNKNOWN', cls = 'mu';
  if (spy != null) { if (spy > 0 && (breadth ?? 0.5) >= 0.5) { label = 'POSITIVE GAMMA — dealers dampen moves (grid-friendly, mean-reverting)'; cls = 'up'; }
    else if (spy < 0 && (breadth ?? 0.5) < 0.5) { label = 'NEGATIVE GAMMA — dealers amplify moves (trend risk, wider grids / less size)'; cls = 'dn'; }
    else { label = 'MIXED — index and single-name gamma disagree'; cls = 'wa'; } }
  return { spy, qqq, iwm, breadth, label, cls, n: stocks.length };
}

/* ===== Grid Monitor: 5-second surveillance of an approved / running grid ===== */
S.mon = store.get('mon', { status: 'off', sym: null, since: null }); S.monAlerts = []; S.monState = null; S.monStreak = {};
const MON_LABEL = { off: 'NOT RUNNING', paper: 'RUNNING (paper, here)', external: 'RUNNING (my own bot / broker — monitor only)' };
function setMon(status) {
  if (status !== 'off' && !(S.planApproved && S.planApproved.sym === S.sym)) { alert('Approve a grid plan for ' + S.sym + ' first (AI Grid Plan → Approve).'); return; }
  if (status === 'paper' && S.cfg.mode !== 'paper') { $('c_mode').value = 'paper'; applyCfg(false); }
  S.mon = { status, sym: S.sym, since: status === 'off' ? null : Date.now(), gexAtStart: S.feed?.gex?.norm ?? S.plan?.gex ?? null, rrAtStart: S.opt.intel?.front?.rr25 ?? null, pcAtStart: S.opt.intel?.pcVol ?? null };
  store.set('mon', S.mon); S.monAlerts = []; log(`Grid monitor: ${MON_LABEL[status]} for ${S.sym}`);
  if (status !== 'off' && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  renderActive();
}
function monitorTick() {
  const M = S.mon, A = S.planApproved; if (M.status === 'off' || !A || A.sym !== S.sym || M.sym !== S.sym) { S.monState = null; return; }
  const px = mid(); if (!px) return; const dir = A.bias === 'LONG' ? 1 : A.bias === 'SHORT' ? -1 : 0; const of = S.of; const F = S.feed && !S.feed.error ? S.feed : null;
  const pos = M.status === 'paper' && S.paper ? S.paper.ledger.position : null; const maxInv = dir >= 0 ? S.cfg.maxL : S.cfg.maxS;
  const sig1h = S.fc[60]?.champion?.sigmaH || 0.005; const out = []; const add = (sev, code, msg, action) => out.push({ sev, code, msg, action });
  const fl = x => fp(x);
  // 1. range / walls / flip
  if (px < A.lower) add(dir >= 0 ? 'EXIT' : 'INFO', 'below-range', `Price ${fl(px)} broke below the grid bottom ${fl(A.lower)}`, dir >= 0 ? (px <= A.lower * (1 - 0.5 * sig1h) ? `Stop all buying. Price is already through the hard stop ${fl(A.lower * (1 - 0.5 * sig1h))} — exit or hedge the long NOW. Don't average down.` : `Stop all buying. Exit or hedge the long; hard stop ${fl(A.lower * (1 - 0.5 * sig1h))}, exit on any bounce to ${fl(A.lower)}. Don't average down below the range.`) : 'Short grid fully covered — grid complete, stop.');
  if (px > A.upper) add(dir <= 0 ? 'EXIT' : 'INFO', 'above-range', `Price ${fl(px)} broke above the grid top ${fl(A.upper)}`, dir <= 0 ? (px >= A.upper * (1 + 0.5 * sig1h) ? `Stop all selling. Price is already through the hard stop ${fl(A.upper * (1 + 0.5 * sig1h))} — cover the short NOW.` : `Stop all selling. Cover the short / hedge; hard stop ${fl(A.upper * (1 + 0.5 * sig1h))}, cover on any dip to ${fl(A.upper)}.`) : 'Long inventory fully distributed — grid complete, take profit, stop.');
  if (F?.map?.flip) { const flip = F.map.flip; if (dir > 0 && px < flip && A.anchor >= flip) add('REDUCE', 'flip', `Price fell below the gamma flip ${fl(flip)} — dealers now amplify moves`, `Stop accumulating. Reduce to the initial size or less; exit remaining longs on a bounce back to ${fl(flip)}.`);
    if (dir < 0 && px > flip && A.anchor <= flip) add('REDUCE', 'flip', `Price rose above the gamma flip ${fl(flip)}`, `Stop adding shorts; cover into a pullback toward ${fl(flip)}.`); }
  if (F?.map?.putWall && dir > 0 && px < F.map.putWall) add('EXIT', 'putwall', `Put wall ${fl(F.map.putWall)} broken`, `Support failed — exit longs; don't re-buy until price reclaims ${fl(F.map.putWall)}.`);
  if (F?.map?.callWall && dir < 0 && px > F.map.callWall) add('EXIT', 'callwall', `Call wall ${fl(F.map.callWall)} broken`, `Resistance failed — cover shorts above ${fl(F.map.callWall)}.`);
  // 2. GEX / regime change since approval
  const g = F?.gex?.norm; const thr = +store.get('gexThr', 0.1);
  if (g != null && dir > 0 && g < 0) add('EXIT', 'gex-flip', `GEX turned negative (${g.toFixed(3)}; was ${M.gexAtStart != null ? M.gexAtStart.toFixed(3) : '—'} at start)`, 'Your NET LONG rule no longer holds — flatten the long, or switch to a neutral hedged grid.');
  else if (g != null && dir > 0 && g < thr) add('REDUCE', 'gex-weak', `GEX weakened to ${g.toFixed(3)} (< +${thr})`, 'Stop accumulating; keep only take-profit sells working.');
  if (g != null && dir < 0 && g > 0) add('EXIT', 'gex-flip', `GEX turned positive (${g.toFixed(3)})`, 'NET SHORT rule no longer holds — cover the short.');
  // 3. order flow (live, 5-second)
  if (of) { const against = of.score * dir < -40; S.monStreak.of = against ? (S.monStreak.of || 0) + 1 : 0;
    if (dir && S.monStreak.of >= 3) add('REDUCE', 'flow', `Order flow strongly against the grid for ${S.monStreak.of * 5}s (score ${of.score.toFixed(0)}, ${of.flow5 < 0 ? 'sellers' : 'buyers'} aggressive, price ${pct(of.dP5, 2)} in 5m)`, dir > 0 ? `Pause bids (stop accumulating) until flow turns; next buy only at/below ${fl(px * (1 - sig1h))}.` : `Pause asks until flow turns.`);
    if (of.withdraw < -0.35) add('REDUCE', 'liquidity', `Liquidity withdrawing: depth ±0.5% is ${pct(of.withdraw, 0)} vs 5-min average`, 'Widen spreads / cut size — gaps through your levels are likely.');
    if (of.advSel != null && of.advSel > (S.cfg.target || 0.2) * 50) add('REDUCE', 'adverse', `Adverse selection ${of.advSel.toFixed(2)}bp per fill exceeds half your target`, 'Fills are toxic — widen the step or stop quoting.');
    const pullAgainst = OF.wallEvents.filter(e => Date.now() - e.t < 60e3 && e.kind.startsWith('PULLED') && ((dir > 0 && e.side === 'bid') || (dir < 0 && e.side === 'ask'))).length;
    if (pullAgainst >= 2) add('WATCH', 'spoof', `${pullAgainst} large ${dir > 0 ? 'bid' : 'ask'} walls pulled in the last minute`, 'Displayed support is not real — do not rely on it.'); }
  // 4. inventory accumulation
  if (pos != null && maxInv > 0) { const fill = Math.abs(pos) / maxInv; const adverseMove = (px - A.anchor) / A.anchor * dir;
    if (fill >= 0.8 && adverseMove < -sig1h) add('EXIT', 'inventory', `Inventory ${fmt(Math.abs(pos), 0)} sh = ${pct(fill, 0)} of max while price is ${pct(-adverseMove, 2)} against you`, `Stop accumulation now. Exit ${fmt(Math.abs(pos) * 0.5, 0)} sh on any bounce to ${fl(A.anchor * (1 + 0.5 * adverseMove * dir))}; hard stop ${fl(px * (1 - dir * sig1h))}.`);
    else if (fill >= 0.6) add('WATCH', 'inventory', `Inventory at ${pct(fill, 0)} of max`, 'Only take-profit orders should add value from here; consider hedging.'); }
  // 5. options flow / positioning (engine, ~1–2 min) and GAI
  const I = S.opt.intel; if (I?.front?.rr25 != null && M.rrAtStart != null && dir > 0 && I.front.rr25 - M.rrAtStart < -0.03) add('WATCH', 'skew', `Put skew steepened ${((I.front.rr25 - M.rrAtStart) * 100).toFixed(1)} vol pts since start`, 'Downside protection is being bought — tighten your stop / consider the hedge.');
  if (I?.pcVol != null && M.pcAtStart != null && dir > 0 && I.pcVol > M.pcAtStart * 1.5 && I.pcVol > 1) add('WATCH', 'pc', `Put/call volume jumped to ${I.pcVol.toFixed(2)} (from ${M.pcAtStart.toFixed(2)})`, 'Bearish options activity — stop accumulating.');
  const gai = dir > 0 ? F?.gai?.up?.verdict : dir < 0 ? F?.gai?.down?.verdict : null; if (gai === 'TRAP') add('REDUCE', 'gai', `GAI verdict TRAP for the ${dir > 0 ? 'up' : 'down'}-side`, 'The push failed — trim to the initial size.');
  // 6. volatility regime
  if (S.hmm?.pHigh > 0.85 && of && Math.abs(of.flow5) > 0.4) add('REDUCE', 'vol', 'High-volatility regime with one-sided flow', 'Widen the step and halve size.');
  if (Q.usSession() !== 'RTH') add('WATCH', 'session', `US market ${Q.usSession()}`, 'Perp trades against a stale stock price — gap risk at the open.');
  const LD = liveDecision(); if (LD) { if (dir > 0 && LD.top.length >= 3) add('EXIT', 'top', `TOP FORMED — distribution (${LD.top.length}/10): ${LD.top.slice(0, 3).join('; ')}`, `Exit / take profit on the long near ${fl(px)}${F?.flow?.vwap ? `; else on a VWAP retest ${fl(F.flow.vwap)}` : ''}. Stop accumulating.`);
    if (dir < 0 && LD.bottom.length >= 3) add('EXIT', 'bottom', `BOTTOM FORMED — accumulation (${LD.bottom.length}/10): ${LD.bottom.slice(0, 3).join('; ')}`, `Cover the short near ${fl(px)}. Stop adding shorts.`); }
  const rank = { EXIT: 3, REDUCE: 2, WATCH: 1, INFO: 0 }; out.sort((a, b) => rank[b.sev] - rank[a.sev]);
  const top = out[0]; const verdict = !top || top.sev === 'INFO' ? 'HOLD — grid conditions OK' : top.sev === 'EXIT' ? 'EXIT' : top.sev === 'REDUCE' ? 'STOP ACCUMULATING / REDUCE' : 'WATCH';
  const prev = S.monState?.verdict; S.monState = { t: Date.now(), verdict, items: out, px };
  // auto-protect (your setting): EXIT/REDUCE blocks risk-increasing paper quotes; never sells for you
  if (M.status === 'paper' && S.paper && store.get('monAutoStop', true)) { const blk = top && (top.sev === 'EXIT' || top.sev === 'REDUCE'); if (blk) { S.paper.strat.riskOff = true; S.paper.strat.riskOffReason = 'Monitor: ' + top.msg; } }
  for (const it of out.filter(x => x.sev === 'EXIT' || x.sev === 'REDUCE')) { if (!S.monAlerts.find(a => a.code === it.code && Date.now() - a.t < 10 * 6e4)) { S.monAlerts.unshift({ ...it, t: Date.now(), px });
      log(`MONITOR ${it.sev}: ${it.msg} → ${it.action}`, 'warn'); try { if ('Notification' in window && Notification.permission === 'granted') new Notification(`${S.sym} ${it.sev}`, { body: it.msg + ' — ' + it.action }); } catch { } beep(it.sev === 'EXIT' ? 3 : 1); } }
  S.monAlerts = S.monAlerts.slice(0, 50);
}
function beep(n) { try { const ctx = new (window.AudioContext || window.webkitAudioContext)(); for (let i = 0; i < n; i++) { const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = 880; o.connect(g); g.connect(ctx.destination); g.gain.value = 0.08; o.start(ctx.currentTime + i * 0.25); o.stop(ctx.currentTime + i * 0.25 + 0.15); } } catch { } }
function R_mon() {
  const M = S.mon, A = S.planApproved, st = S.monState; const approved = A && A.sym === S.sym;
  const status = `<div class="kpis">${kpi('Grid', `<span class="${M.status === 'off' || M.sym !== S.sym ? 'mu' : 'up'}">${M.sym === S.sym ? MON_LABEL[M.status] : 'NOT RUNNING'}</span>`)}${kpi('Plan approved?', approved ? `<span class="up">YES</span> ${ago(A.t)}` : '<span class="dn">NO</span>')}${kpi('Direction', approved ? (A.bias === 'LONG' ? '<span class="up">NET LONG</span>' : A.bias === 'SHORT' ? '<span class="dn">NET SHORT</span>' : 'NEUTRAL') : '—')}${kpi('Grid range', approved ? `${fp(A.lower)} – ${fp(A.upper)}` : '—')}${kpi('Live price', fp(mid()))}${kpi('Last check', st ? ago(st.t) : '—')}</div>`;
  const ctl = `<div class="row" style="margin:8px 0"><button class="${M.status === 'paper' && M.sym === S.sym ? 'ok' : ''}" onclick="setMon('paper')">I'm running it here (paper)</button><button class="${M.status === 'external' && M.sym === S.sym ? 'ok' : ''}" onclick="setMon('external')">I'm running it on my own bot/broker — monitor it</button><button class="dng" onclick="setMon('off')">Not running / stop monitoring</button>
    <label style="width:auto"><input type="checkbox" ${store.get('monAutoStop', true) ? 'checked' : ''} onchange="store.set('monAutoStop', this.checked)"> auto-stop new accumulation on REDUCE/EXIT (paper)</label></div>
    <div class="note">Checks every 5 s: live Hyperliquid order book & trades (imbalance, aggressor flow, liquidity withdrawal, pulled walls, adverse-selection markouts), your inventory, the approved range, gamma flip and walls; every ~1 min from the engine: GEX score, MAP, GAI, option skew and put/call. It only runs while this dashboard is open (keep the tab open on your iPad). It never sells or buys for you — exits are your decision${M.status === 'paper' ? '; "Flatten" is on the P&L tab' : ''}.</div>`;
  if (!approved) return panel('Grid Monitor — ' + S.sym, status + ctl + '<div class="note w">No approved grid for this ticker. Go to AI Grid Plan → Approve, then choose how it is running.</div>');
  if (M.status === 'off' || M.sym !== S.sym) return panel('Grid Monitor — ' + S.sym, status + ctl + '<div class="note">Monitoring is off. Tap one of the buttons above when your grid is running.</div>');
  const v = st?.verdict || 'starting…', vc = /EXIT/.test(v) ? 'no' : /STOP|REDUCE/.test(v) ? '' : '';
  const box = `<div class="rec ${/EXIT/.test(v) ? 'no' : ''}" style="${/HOLD/.test(v) ? 'border-color:#1a5c3e;background:#06150e' : ''}"><div class="big ${/EXIT/.test(v) ? 'dn' : /STOP|REDUCE/.test(v) ? 'wa' : /WATCH/.test(v) ? 'bl' : 'up'}">${v}</div>${st && st.items[0] && st.items[0].sev !== 'INFO' ? `<div style="margin-top:4px">${esc(st.items[0].msg)}</div><div class="ac" style="margin-top:2px"><b>What to do:</b> ${esc(st.items[0].action)}</div>` : ''}</div>`;
  const now = tbl(['Severity', 'Signal', 'Action / where'], (st?.items || []).map(i => `<tr><td class="${i.sev === 'EXIT' ? 'dn' : i.sev === 'REDUCE' ? 'wa' : i.sev === 'WATCH' ? 'bl' : 'mu'}"><b>${i.sev}</b></td><td style="text-align:left;white-space:normal">${esc(i.msg)}</td><td style="text-align:left;white-space:normal">${esc(i.action)}</td></tr>`));
  const hist = tbl(['Time', 'Severity', 'Price', 'Signal', 'Action'], S.monAlerts.map(a => `<tr><td>${ts(a.t)}</td><td class="${a.sev === 'EXIT' ? 'dn' : 'wa'}">${a.sev}</td><td>${fp(a.px)}</td><td style="text-align:left;white-space:normal">${esc(a.msg)}</td><td style="text-align:left;white-space:normal">${esc(a.action)}</td></tr>`));
  const of = S.of; const live = of ? `<div class="kpis">${kpi('Order-flow score', fmt(of.score, 0))}${kpi('5-min aggressor flow', pct(of.flow5, 0))}${kpi('Depth vs avg', pct(of.withdraw, 0))}${kpi('Adverse selection', of.advSel != null ? fmt(of.advSel, 2) + 'bp' : 'warming up')}${kpi('GEX now', S.feed?.gex ? sgn(S.feed.gex.norm, 3) : '—')}${kpi('MAP', S.feed?.map?.terrain || '—')}${kpi('Inventory', M.status === 'paper' && S.paper ? fmt(S.paper.ledger.position, 0) + ' sh' : 'external')}</div>` : '';
  return panel('Grid Monitor — ' + S.sym, status + ctl + box + live) + `<div class="cols">${panel('Current signals (5-second check)', now || '<div class="note">All clear.</div>')}${panel('Alert history', hist)}</div>`;
}
function R_gexRegime() { const R = marketRegime(); return `<div class="rec" style="margin:6px 0;${R.cls === 'up' ? 'border-color:#1a5c3e;background:#06150e' : R.cls === 'dn' ? 'border-color:#6b1d24;background:#1a070a' : ''}"><b class="${R.cls}">MARKET REGIME: ${R.label}</b><div class="mu">SPY GEX ${R.spy != null ? R.spy.toFixed(3) : '—'} · QQQ GEX ${R.qqq != null ? R.qqq.toFixed(3) : '—'} · IWM GEX ${R.iwm != null ? R.iwm.toFixed(3) : '—'} · +GEX breadth ${R.breadth != null ? pct(R.breadth, 0) + ' of ' + R.n + ' stocks' : '—'} (same reading as your Zone Monitor)</div></div>`; }

/* ===== Live Ticker: order flow + options flow + gamma, START GRID / TOP FORMED decision ===== */
function liveDecision() {
  const f = S.feed && !S.feed.error ? S.feed : null, of = S.of, px = mid(); if (!px) return null;
  const thr = +store.get('gexThr', 0.1), g = f?.gex?.norm ?? null, dir = g == null ? 0 : g >= thr ? 1 : g <= -thr ? -1 : 0;
  const fl = f?.flow || {}, rows = fl.rows || [], last = rows[rows.length - 1], sig1h = S.fc[60]?.champion?.sigmaH || 0.006;
  const glog = f?.gexLog || []; const gNow = glog.length ? glog[glog.length - 1][1] : g, g30 = glog.length > 6 ? glog[Math.max(0, glog.length - 12)][1] : null;
  const pulled = side => OF.wallEvents.filter(e => Date.now() - e.t < 120e3 && e.kind.startsWith('PULLED') && e.side === side).length;
  const T = [], B = []; const c = (arr, ok, why) => { if (ok) arr.push(why); };
  // TOP / distribution
  c(T, fl.hod && px >= fl.hod * (1 - 0.3 * sig1h), `price at/near high of day ${fl.hod?.toFixed(2)}`);
  c(T, f?.map?.callWall && px >= f.map.callWall * 0.997, `at/above call wall ${f?.map?.callWall}`);
  c(T, fl.vwap && (px / fl.vwap - 1) > 1.5 * sig1h, `extended ${(((px / (fl.vwap || px)) - 1) * 100).toFixed(2)}% above VWAP`);
  c(T, fl.sig15Ratio != null && fl.sig15Ratio < -0.1 && last && last[1] >= (rows[rows.length - 4]?.[1] ?? 0), `selling into strength: 15-min tape ${(fl.sig15Ratio * 100).toFixed(0)}% net while price holds up`);
  c(T, last && last[3] >= 1.8 && last[4] < 0, `climax volume: RVOL ${last?.[3]}× on a net-sell 5-min bar`);
  c(T, of && of.flow5 < -0.25 && Math.abs(of.dP5) < 0.5 * sig1h, `live: sellers aggressive (${(of?.flow5 * 100).toFixed(0)}%) but offers absorb — distribution`);
  c(T, of && of.score < -35, `live order-flow score ${of?.score.toFixed(0)}`);
  c(T, pulled('bid') >= 4, `${pulled('bid')} large bids pulled in 2 min`);
  c(T, g30 != null && gNow != null && gNow < g30 - 0.1, `GEX falling ${g30?.toFixed(2)} → ${gNow?.toFixed(2)} in 30 min`);
  c(T, f?.gai?.up?.verdict === 'TRAP', 'GAI up-side verdict TRAP');
  const OFw = f?.optFlow && !f.optFlow.warming ? f.optFlow : null; const gross = x => x ? x.callAsk + x.callBid + x.putAsk + x.putBid : 0;
  c(T, OFw && gross(OFw.cycle) > 2.5e5 && OFw.cycle.net < -0.25 * gross(OFw.cycle), `options flow bearish: ${OFw ? usd(OFw.cycle.net, 0) : ''} net premium in the last ${OFw?.windowMin} min (puts bought / calls sold)`);
  // BOTTOM / accumulation (mirror)
  c(B, fl.lod && px <= fl.lod * (1 + 0.3 * sig1h), `price at/near low of day ${fl.lod?.toFixed(2)}`);
  c(B, f?.map?.putWall && px <= f.map.putWall * 1.003, `at/below put wall ${f?.map?.putWall}`);
  c(B, fl.vwap && (1 - px / fl.vwap) > 1.5 * sig1h, `stretched ${((1 - px / (fl.vwap || px)) * 100).toFixed(2)}% below VWAP`);
  c(B, fl.sig15Ratio != null && fl.sig15Ratio > 0.1 && last && last[1] <= (rows[rows.length - 4]?.[1] ?? Infinity), `buying into weakness: 15-min tape +${(fl.sig15Ratio * 100).toFixed(0)}% while price holds down`);
  c(B, last && last[3] >= 1.8 && last[4] > 0, `climax volume: RVOL ${last?.[3]}× on a net-buy 5-min bar`);
  c(B, of && of.flow5 > 0.25 && Math.abs(of.dP5) < 0.5 * sig1h, `live: buyers aggressive (${(of?.flow5 * 100).toFixed(0)}%) but bids absorb — accumulation`);
  c(B, of && of.score > 35, `live order-flow score +${of?.score.toFixed(0)}`);
  c(B, pulled('ask') >= 4, `${pulled('ask')} large offers pulled in 2 min`);
  c(B, g30 != null && gNow != null && gNow > g30 + 0.1, `GEX rising ${g30?.toFixed(2)} → ${gNow?.toFixed(2)}`);
  c(B, f?.gai?.down?.verdict === 'TRAP', 'GAI down-side verdict TRAP');
  c(B, OFw && gross(OFw.cycle) > 2.5e5 && OFw.cycle.net > 0.25 * gross(OFw.cycle), `options flow bullish: +${OFw ? usd(OFw.cycle.net, 0) : ''} net premium in the last ${OFw?.windowMin} min (calls bought / puts sold)`);
  const PT = patternsNow(); for (const e of PT.recent) { if (e.bias < 0 && e.strength >= 0.45) T.push(`pattern: ${e.name} (${e.tf})`); if (e.bias > 0 && e.strength >= 0.45) B.push(`pattern: ${e.name} (${e.tf})`); }
  const GS = regimeNow();
  // START GRID checklist
  const fresh = f && Date.now() - Date.parse(f.at) < 12 * 6e4; const rth = Q.usSession() === 'RTH';
  const hz = typeof planHorizon === 'function' ? planHorizon() : null;
  const chk = [
    ['US regular session', rth, Q.usSession()],
    ['Engine data fresh (<12 min)', !!fresh, f ? ago(Date.parse(f.at)) : 'no feed'],
    ['GEX gives a direction (|GEX| ≥ ' + thr + ')', dir !== 0, g == null ? 'GEX unavailable' : `GEX ${g.toFixed(3)} → ${dir > 0 ? 'NET LONG' : dir < 0 ? 'NET SHORT' : 'NEUTRAL (hedged grid only)'}`],
    ['No top/bottom forming against the direction', dir > 0 ? T.length < 3 : dir < 0 ? B.length < 3 : (T.length < 3 && B.length < 3), `top ${T.length}/10 · bottom ${B.length}/10`],
    ['RVOL not extreme (< 3×)', !(fl.rvol5 >= 3), `RVOL ${fl.rvol5 ?? '—'}×`],
    ['Live order flow not strongly against', !(of && of.score * (dir || 1) < -40), `score ${of ? of.score.toFixed(0) : '—'}`],
    ['Price inside predicted range', !hz || (px > hz.lo && px < hz.hi), hz ? `${hz.lo.toFixed(2)} – ${hz.hi.toFixed(2)} (${hz.label})` : '—'],
    ['Regime suits a grid (score ≥ 45)', GS.score >= 45, `${GS.score}/100 ${GS.label}`],
    ['Spread normal (< 5 bp)', S.mkt.bid ? (S.mkt.ask - S.mkt.bid) / px * 1e4 < 5 : false, S.mkt.bid ? ((S.mkt.ask - S.mkt.bid) / px * 1e4).toFixed(2) + ' bp' : '—']];
  const allOk = chk.every(x => x[1]);
  let verdict, cls, action;
  if (T.length >= 3) { verdict = 'TOP FORMED — distribution'; cls = 'dn'; action = dir >= 0 ? `Exit / take profit on longs near ${px.toFixed(2)}${fl.vwap ? `; if not filled, exit on a retest of VWAP ${fl.vwap.toFixed(2)}` : ''}. Stop accumulating. Don't start a long grid here.` : `Supports your NET SHORT: start/add the short grid near ${px.toFixed(2)}.`; }
  else if (B.length >= 3) { verdict = 'BOTTOM FORMED — accumulation'; cls = 'up'; action = dir <= 0 ? `Cover shorts near ${px.toFixed(2)}; stop adding shorts.` : `Supports your NET LONG: start/add the long grid near ${px.toFixed(2)}.`; }
  else if (allOk) { verdict = `START GRID — ${dir > 0 ? 'NET LONG' : 'NET SHORT'}`; cls = dir > 0 ? 'up' : 'dn'; action = 'All checks pass. Open AI Grid Plan → Approve to start (paper), then the Grid Monitor watches it every 5 s.'; }
  else { verdict = 'WAIT'; cls = 'wa'; action = 'Not all conditions are in place: ' + chk.filter(x => !x[1]).map(x => x[0]).join(' · '); }
  return { verdict, cls, action, dir, g, top: T, bottom: B, chk, px };
}
function R_live() {
  const f = S.feed && !S.feed.error ? S.feed : null, of = S.of, D = liveDecision(); const syms = (S.universe || []).map(u => u.name);
  const pick = `<div class="row"><label style="width:180px">Ticker<select onchange="switchSym(this.value)">${syms.map(x => `<option ${x === S.sym ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
    <span class="mu">Live order flow (Hyperliquid book & trades) every 5 s · options, GEX, RVOL, tape from the engine every ~2 min (Cboe/Nasdaq/Yahoo — same sources as your dashboard) · ${f ? 'engine ' + ago(Date.parse(f.at)) : S.feed?.error ? `<b class="wa">${esc(S.feed.error)}</b>` : 'engine feed loading…'}</span></div>`;
  const strip = (S.board.rows || []).filter(r => ['SPY', 'QQQ', 'IWM'].includes(r.symbol)).map(r => `<div class="kpi"><span>${r.symbol} · GEX ${r.gex ? sgn(r.gex.norm, 2) : '—'}</span><b style="white-space:nowrap">${fmt(r.spot, 2)} <span class="${(r.flow?.last / r.flow?.open - 1) >= 0 ? 'up' : 'dn'}" style="font-size:12px;white-space:nowrap">${r.flow?.open ? sgn((r.flow.last / r.flow.open - 1) * 100, 2) + '%' : ''}</span></b><span>tape ${r.flow?.sigRatio != null ? pct(r.flow.sigRatio, 0) : '—'} · RVOL ${r.flow?.rvol5 ?? '—'}×</span></div>`).join('');
  const dec = !D ? '<div class="note">waiting for live price…</div>' : `<div class="rec ${D.cls === 'dn' ? 'no' : ''}" style="${D.cls === 'up' ? 'border-color:#1a5c3e;background:#06150e' : ''}"><div class="big ${D.cls}">${D.verdict}</div><div class="ac" style="margin-top:4px"><b>What to do:</b> ${esc(D.action)}</div>
     <div class="cols" style="margin-top:6px"><div><h4>Top / distribution evidence (${D.top.length} — 3 = TOP FORMED)</h4><ul class="ev">${D.top.map(x => `<li class="dn">${esc(x)}</li>`).join('') || '<li class="mu">none</li>'}</ul></div>
     <div><h4>Bottom / accumulation evidence (${D.bottom.length})</h4><ul class="ev">${D.bottom.map(x => `<li class="up">${esc(x)}</li>`).join('') || '<li class="mu">none</li>'}</ul></div>
     <div><h4>Start-grid checklist</h4><ul class="ev">${D.chk.map(x => `<li class="${x[1] ? 'up' : 'dn'}">${x[1] ? '✓' : '✗'} ${esc(x[0])} <span class="mu">— ${esc(x[2])}</span></li>`).join('')}</ul></div></div>
     <div class="row" style="margin-top:6px"><button class="pri" onclick="openPlanFor('${S.sym}')">Open AI Grid Plan ▸</button><button onclick="ACTIVE='mon';renderActive()">Grid Monitor ▸</button></div></div>`;
  const ofp = of ? `<div class="kpis">${kpi('Order-flow score', `<span class="${of.score >= 0 ? 'up' : 'dn'}">${fmt(of.score, 0)}</span>`)}${kpi('Aggressive buy / sell 1m', `${fmt(of.buy1, 2)} / ${fmt(of.sell1, 2)}`)}${kpi('5-min aggressor flow', pct(of.flow5, 0))}${kpi('CVD (session)', fmt(of.cvd, 2))}${kpi('Book imbalance top-20', pct(of.i20, 0))}${kpi('Depth ±0.5% vs avg', pct(of.withdraw, 0))}${kpi('Trade velocity', fmt(of.velocity, 1) + '/s')}${kpi('Adverse selection', of.advSel != null ? fmt(of.advSel, 2) + 'bp' : 'warming up')}</div>
    <ul class="ev">${of.ev.map(e => `<li>${esc(e)}</li>`).join('')}</ul>${tbl(['Wall', 'Side', 'Size', 'Traded', 'Age s'], of.walls.slice(0, 6).map(w => `<tr><td>${fp(w.px)}</td><td class="${w.side === 'bid' ? 'up' : 'dn'}">${w.side}</td><td>${fmt(w.sz, 2)}</td><td>${fmt(w.traded, 2)}</td><td>${((Date.now() - w.first) / 1000).toFixed(0)}</td></tr>`))}
    <h4>Wall events (pulled vs executed)</h4>${tbl(['Time', 'Price', 'Side', 'Interpretation'], OF.wallEvents.slice(0, 6).map(e => `<tr><td>${ts(e.t)}</td><td>${fp(e.px)}</td><td>${e.side}</td><td style="text-align:left">${e.kind}</td></tr>`))}` : '<div class="note">connecting to live book…</div>';
  const I = S.opt.intel; const uw = Array.isArray(f?.uwFlow) ? f.uwFlow : [];
  const opp = f ? `<div class="kpis">${kpi('GEX score', f.gex ? sgn(f.gex.norm, 3) : '—')}${kpi('MAP', `${f.map.terrain} · ${f.map.loc}`)}${kpi('Gamma flip', fmt(f.map.flip, 2))}${kpi('Call / put wall', `${f.map.callWall ?? '—'} / ${f.map.putWall ?? '—'}`)}${kpi('Put/Call vol · OI', I ? `${fmt(I.pcVol, 2)} · ${fmt(I.pcOI, 2)}` : '—')}${kpi('Front 25Δ skew', I?.front?.rr25 != null ? sgn(I.front.rr25 * 100, 1) + ' vol' : '—')}${kpi('ATM IV', f.iv?.front != null ? fmt(f.iv.front, 1) + '%' : '—')}${kpi('GAI up / down', `${f.gai?.up?.verdict || '—'} / ${f.gai?.down?.verdict || '—'}`)}</div>
    <h4>Expiries — net dealer $Γ per 1% move, biggest strike, 1-σ expected range</h4>${tbl(['Expiry', 'DTE', 'Net $Γ', 'Biggest strike', 'ATM IV', 'Expected range'], (f.expTab || []).map(e => `<tr><td>${e.exp}</td><td>${e.dte}</td><td class="${e.net >= 0 ? 'up' : 'dn'}">${usd(e.net, 0)}</td><td>${e.strike ? `${e.strike.K} (${sgn(e.strike.dist, 2)}%, ${fmt(e.strike.c, 0)}c / ${fmt(e.strike.p, 0)}p)` : '—'}</td><td>${e.atmIv != null ? pct(e.atmIv) : '—'}</td><td>${e.lo != null ? `${fmt(e.lo, 2)} – ${fmt(e.hi, 2)}` : '—'}</td></tr>`))}
    <h4>Unusual activity (volume > 2× OI)</h4>${tbl(['Contract', 'Vol', 'OI', 'IV'], (I?.unusual || []).slice(0, 8).map(x => `<tr><td>${x.name}</td><td>${fmt(x.vol, 0)}</td><td>${fmt(x.oi, 0)}</td><td>${pct(x.iv)}</td></tr>`))}
    ${(() => { const X = f.optFlow; if (!X || X.warming) return '<h4>Options flow (free — from volume changes between engine cycles)</h4><div class="note">Warming up: needs two engine cycles (~2–4 min) during the session.</div>'; const row = (n, x) => `<tr><td>${n}</td><td class="up">${usd(x.callAsk, 0)}</td><td class="dn">${usd(x.callBid, 0)}</td><td class="dn">${usd(x.putAsk, 0)}</td><td class="up">${usd(x.putBid, 0)}</td><td class="${x.net >= 0 ? 'up' : 'dn'}"><b>${usd(x.net, 0)}</b></td></tr>`;
      return `<h4>Options flow (free — new volume between engine cycles, side from last trade vs bid/ask)</h4>${tbl(['Window', 'Calls bought (ask)', 'Calls sold (bid)', 'Puts bought (ask)', 'Puts sold (bid)', 'Net bullish premium'], [row(`last ${X.windowMin} min`, X.cycle), row('today', X.day)])}${tbl(['Contract', 'New contracts', 'Price', 'Premium', 'Side', ''], X.top.slice(0, 10).map(p => `<tr><td>${p.c}</td><td>${fmt(p.dv, 0)}</td><td>${usd(p.px)}</td><td>${usd(p.prem, 0)}</td><td class="${(p.cp === 'C') === (p.side === 'ask') ? 'up' : p.side === 'mid' ? 'mu' : 'dn'}">${p.side === 'ask' ? 'BOUGHT (ask)' : p.side === 'bid' ? 'SOLD (bid)' : 'mid'}</td><td>${p.otm ? 'OTM' : 'ITM'}</td></tr>`))}<div class="note">Inferred from Yahoo's ~15-min-delayed quotes: side is estimated, and opening vs closing is unknown.</div>`; })()}
    ${uw.length ? `<h4>Unusual Whales flow alerts</h4>${tbl(['Time', 'Type', 'Strike', 'Expiry', 'Premium', 'Ask-side', 'Bid-side', 'Rule'], uw.slice(0, 10).map(a => `<tr><td>${a.at ? ts(Date.parse(a.at)) : '—'}</td><td>${esc(a.type || '')}</td><td>${a.strike ?? '—'}</td><td>${esc(a.expiry || '')}</td><td>${usd(a.premium, 0)}</td><td>${usd(a.ask_side, 0)}</td><td>${usd(a.bid_side, 0)}</td><td>${esc(a.rule || '')}${a.sweep ? ' · sweep' : ''}</td></tr>`))}` : ''}
    <div class="note">Source: ${esc(f.source)}</div>` : `<div class="note w">${S.feed?.error ? esc(S.feed.error) : 'Engine feed not loaded'}</div>`;
  const near = (mins) => { const L = f?.gexLog || []; let best = null; for (const x of L) if (x[0] <= mins + 5) best = x; return best; };
  const rows = (f?.flow?.rows || []).slice().reverse().map((r, i, a) => { const gx = near(r[0]), prev = a[i + 1] ? near(a[i + 1][0]) : null; const read = r[4] > 0 && (a[i + 1] ? r[1] >= a[i + 1][1] : true) ? 'buyers lifting' : r[4] < 0 && (a[i + 1] ? r[1] <= a[i + 1][1] : true) ? 'sellers hitting' : r[4] > 0 ? 'buying absorbed' : r[4] < 0 ? 'selling absorbed' : '—';
    const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    return `<tr><td>${hm(r[0])}–${hm(r[0] + 5)}</td><td>${fmt(r[1], 2)}</td><td>${gx ? `${gx[3] ?? '—'} / ${gx[4] ?? '—'}` : '—'}</td><td>${fmt(r[2], 0)}</td><td class="${r[3] >= 2 ? 'ac' : ''}">${r[3] != null ? fmt(r[3], 2) + '×' : '—'}</td><td class="${r[4] >= 0 ? 'up' : 'dn'}">${fmt(r[4], 0)}</td><td class="${r[5] >= 0 ? 'up' : 'dn'}">${fmt(r[5], 0)}</td><td style="text-align:left">${read}</td><td>${gx ? sgn(gx[1], 3) : '—'}</td><td>${gx && prev ? sgn(gx[1] - prev[1], 3) : '—'}</td></tr>`; });
  const fl = f?.flow; const sess = (f?.gammaSessions || []).map(x => `<span class="pill ${x.norm > 0 ? 'live' : 'stale'}" style="animation:none">${x.day.slice(5)} ${x.norm > 0 ? '+γ' : '−γ'}</span>`).join(' ');
  const scan = (S.board.rows || []).filter(r => r.flow).map(r => ({ r, rv: r.flow.rvol5, z: r.flow.z5 })).sort((a, b) => (b.rv ?? 0) - (a.rv ?? 0)).slice(0, 15)
    .map(({ r }) => { const F2 = r.flow; const gates = [F2.rvol5 >= 2, F2.z5 >= 2, F2.stack >= 1.5]; const side = F2.sigRatio > 0.05 ? 'BUY' : F2.sigRatio < -0.05 ? 'SELL' : '—';
      return `<tr${r.symbol === S.sym ? ' class="hl"' : ''}><td>${(S.universe || []).some(u => u.name === r.symbol) ? `<button onclick="switchSym('${r.symbol}')">${r.symbol}</button>` : r.symbol}</td><td>${fmt(F2.last, 2)}</td><td class="${F2.last >= F2.open ? 'up' : 'dn'}">${F2.open ? sgn((F2.last / F2.open - 1) * 100, 2) + '%' : '—'}</td><td>${F2.rvol5 ?? '—'}×</td><td>${F2.z5 ?? '—'}</td><td>${gates.map(x => x ? '✓' : '·').join(' ')}</td><td>${F2.stack ?? '—'}×</td><td>${F2.last > F2.pdh ? '<span class="up">> PDH</span>' : F2.last < F2.pdl ? '<span class="dn">< PDL</span>' : 'inside'}</td><td class="${side === 'BUY' ? 'up' : side === 'SELL' ? 'dn' : ''}">${side}</td><td class="${F2.sigRatio >= 0 ? 'up' : 'dn'}">${pct(F2.sigRatio, 0)}</td><td>${r.gex ? sgn(r.gex.norm, 2) : '—'}</td></tr>`; });
  return panel(`Live ticker — ${S.sym} · ${fp(mid())}`, pick + (strip ? `<div class="kpis" style="margin-top:6px">${strip}</div>` : '') + '<div style="margin-top:8px"></div>' + dec)
    + R_extra() + `<div class="cols">${panel('Order flow — live every 5 s (Hyperliquid)', ofp)}${panel('Options flow & gamma (engine)', opp)}</div>`
    + panel(`${S.sym} — by 5-minute interval${fl ? ` · VWAP ${fmt(fl.vwap, 2)} · HOD ${fmt(fl.hod, 2)} / LOD ${fmt(fl.lod, 2)} · PDH ${fmt(fl.pdh, 2)} · PDL ${fmt(fl.pdl, 2)} · RVOL base ${fl.sessions} sessions` : ''}`, rows.length ? tbl(['Interval', 'Price', 'Walls (call / put)', 'Vol', 'RVOL', 'Signed vol', 'Running', 'Read', '$Γ at spot', 'Δ$Γ'], rows) : '<div class="note">No intraday rows yet (fills in during the US session).</div>')
    + `<div class="cols">${panel('Gamma by session — last 20 (stored by the engine)', sess || '<div class="note">Builds up one session per day from now.</div>')}${panel('Candidate scan — RVOL ≥ 2× · z ≥ 2 · day stack ≥ 1.5×', tbl(['Sym', 'Last', 'Day', 'RVOL 5m', 'z', 'Gates', 'Stack', 'PDH/PDL', 'Side', 'Tape', 'GEX'], scan))}</div>`;
}

/* ===== patterns, regime and probabilities for the Live Ticker ===== */
function engineBars() { const f = S.feed && !S.feed.error ? S.feed : null; const R = f?.flow?.rows || [];
  return R.map((r, i) => ({ mins: r[0], c: r[1], v: r[2], rvol: r[3], sig: r[4], h: r[6] ?? r[1], l: r[7] ?? r[1], o: r[8] ?? (R[i - 1] ? R[i - 1][1] : r[1]) })); }
function patternsNow() {
  const f = S.feed && !S.feed.error ? S.feed : null, fl = f?.flow || {};
  const p5 = Q.detectPatterns(engineBars(), { pdh: fl.pdh, pdl: fl.pdl, vwap: fl.vwap }).map(e => ({ ...e, tf: '5-min stock (engine)' }));
  const b1 = (OF.bars1 || []).slice(0, -1); const p1 = Q.detectPatterns(b1, { lookback: 15 }).map(e => ({ ...e, tf: '1-min perp (live)' }));
  const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const all = [...p1.map(e => ({ ...e, when: ts(e.t), age: (Date.now() - e.t) / 6e4 })), ...p5.map(e => ({ ...e, when: hm(e.mins) + ' ET', age: (() => { const n = Q.usSession() === 'RTH' ? (new Date().getUTCHours() * 60 + new Date().getUTCMinutes()) : null; return null; })() }))];
  const recent = [...p1.filter(e => (Date.now() - e.t) < 30 * 6e4), ...p5.slice(-4)]; // live events < 30 min, last few engine events
  const score = Q.sum(recent.map(e => e.bias * e.strength));
  return { all: all.sort((a, b) => (b.t || 0) - (a.t || 0)), recent, score, p1, p5 };
}
function regimeNow() {
  const f = S.feed && !S.feed.error ? S.feed : null; const fb = S.feedBars?.sym === S.sym ? S.feedBars.bars : null;
  const r5 = fb ? Q.logReturns(fb.slice(-78 * 10).map(b => b.c)) : (S.candles1m.length > 300 ? Q.logReturns(S.candles1m.filter((b, i) => i % 5 === 0).slice(-780).map(b => b.c)) : []);
  const vr = Q.varianceRatio(r5, 6); const todays = engineBars().map(b => b.c); const er = todays.length >= 6 ? Q.efficiencyRatio(todays) : (OF.bars1?.length > 30 ? Q.efficiencyRatio(OF.bars1.slice(-60).map(b => b.c)) : null);
  const rtoday = Q.logReturns(todays); const rv = rtoday.length > 5 ? Q.std(rtoday) * Math.sqrt(78 * 252) : null; const iv = f?.iv?.front ?? f?.iv?.mid; const ivRv = iv && rv ? (iv / 100) / rv : null;
  const spyG = (S.board.rows || []).find(r => r.symbol === 'SPY')?.gex?.norm ?? null; const R = marketRegime();
  const g = Q.gridSuitability({ terrain: f?.map?.terrain, gex: f?.gex?.norm ?? null, spyGex: spyG, hmmHigh: S.hmm?.pHigh, vr, er, rvol: f?.flow?.rvol5 ?? null, withdraw: S.of?.withdraw, ivRv });
  return { ...g, vr, er, ivRv, rv, iv, market: R, terrain: f?.map?.terrain, hmm: S.hmm };
}
function probsNow() {
  if (!S.sim || !mid()) return null; const px = mid(); const p = S.plan && !S.plan.error ? S.plan : null; const hz = planHorizon();
  const upper = p?.upper ?? hz?.hi, lower = p?.lower ?? hz?.lo; if (!upper || !lower) return null;
  const step = p?.step ?? S.cfg.step, target = p?.target ?? S.cfg.target;
  const P2 = Q.gridProbabilities(S.sim, { S0: px, upper, lower, firstBid: px * (1 - step / 100), firstAsk: px * (1 + step / 100), targetPct: target, steps: 120 });
  const P4 = Q.gridProbabilities(S.sim, { S0: px, upper, lower, firstBid: px * (1 - step / 100), firstAsk: px * (1 + step / 100), targetPct: target, steps: 240 });
  const dir = Object.fromEntries(Object.entries(S.ml?.models || {}).filter(([, m]) => !m.error && m.live).map(([H, m]) => [ML_H[H], { pUp: m.live.pUp, auc: m.dir.auc, valid: m.dir.valid, b80: m.live.b80, pHold: m.live.pHold, hold: m.hold }]));
  return { P2, P4, upper, lower, step, target, dir, fromPlan: !!p };
}
function R_extra() {
  const P = patternsNow(), G = regimeNow(), PR = probsNow(); const col = x => x > 0 ? 'up' : x < 0 ? 'dn' : 'mu';
  const reg = `<div class="row" style="align-items:flex-end"><div class="big ${G.score >= 65 ? 'up' : G.score >= 45 ? 'wa' : 'dn'}">${G.score}/100</div><div><b class="${G.score >= 65 ? 'up' : G.score >= 45 ? 'wa' : 'dn'}">${G.label}</b><div class="mu">grid-suitability score</div></div></div>
    <div class="bar" style="margin:6px 0"><i style="width:${G.score}%;background:${G.score >= 65 ? 'var(--up)' : G.score >= 45 ? 'var(--wa)' : 'var(--dn)'}"></i></div>
    <div class="kpis">${kpi('Ticker gamma (MAP)', G.terrain || '—')}${kpi('Market gamma', `<span class="${G.market.cls}">${G.market.label.split(' —')[0]}</span>`)}${kpi('Volatility regime (HMM)', G.hmm ? `${G.hmm.regime} ${pct(G.hmm.pHigh, 0)}` : '—')}${kpi('Trend vs mean-revert (VR)', G.vr != null ? `${G.vr.toFixed(2)} ${G.vr < 0.9 ? '· mean-reverting' : G.vr > 1.15 ? '· trending' : '· random walk'}` : '—')}${kpi('Day type (efficiency)', G.er != null ? `${G.er.toFixed(2)} ${G.er > 0.5 ? '· trend day' : G.er < 0.25 ? '· rotational' : '· mixed'}` : '—')}${kpi('Implied / realised vol', G.ivRv != null ? G.ivRv.toFixed(2) : '—')}</div>
    <ul class="ev">${G.why.map(([d, t]) => `<li class="${d > 0 ? 'up' : d < 0 ? 'dn' : 'mu'}">${d > 0 ? '+' : ''}${d.toFixed(0)} · ${esc(t)}</li>`).join('')}</ul>`;
  const pat = `<div class="kpis">${kpi('Net pattern pressure', `<span class="${col(P.score)}">${P.score >= 0 ? '+' : ''}${P.score.toFixed(2)}</span> ${P.score > 0.5 ? '· accumulation / absorption of selling' : P.score < -0.5 ? '· distribution / absorption of buying' : '· balanced'}`)}${kpi('Live 1-min events (30 min)', P.p1.filter(e => (Date.now() - e.t) < 30 * 6e4).length)}${kpi('Engine 5-min events today', P.p5.length)}</div>
    ${tbl(['When', 'Timeframe', 'Pattern', 'Bias', 'Strength', 'Evidence'], P.all.slice(0, 14).map(e => `<tr><td>${e.when}</td><td>${e.tf}</td><td><b>${esc(e.name)}</b></td><td class="${col(e.bias)}">${e.bias > 0 ? 'BULLISH' : e.bias < 0 ? 'BEARISH' : 'NEUTRAL'}</td><td>${pct(e.strength, 0)}</td><td style="text-align:left;white-space:normal">${esc(e.why)}</td></tr>`))}
    <div class="note">Absorption = heavy one-sided aggression that price doesn't follow (the passive side is absorbing). Distribution / accumulation = price at highs / lows while cumulative delta diverges. Upthrust / spring = failed breakout / breakdown on volume. Live events use 1-min bars built from the Hyperliquid tape; engine events use the stock's 5-min bars with same-slot RVOL.</div>`;
  const pr = !PR ? `<div class="note">${S.candles1m.length && S.candles1m.length < 1000 ? `${S.sym} has only ${S.candles1m.length} minutes of Hyperliquid price history — the forecast models need 1,000. Probabilities appear once enough history exists; GEX, flow and patterns still work.` : 'computing forecast paths…'}</div>` : `<div class="kpis">${kpi('P(touch grid top) 2h / 4h', `${pct(PR.P2.pTop, 0)} / ${pct(PR.P4.pTop, 0)}`)}${kpi('P(touch grid bottom) 2h / 4h', `${pct(PR.P2.pBottom, 0)} / ${pct(PR.P4.pBottom, 0)}`)}${kpi('P(stays inside range) 2h / 4h', `${pct(PR.P2.pInside, 0)} / ${pct(PR.P4.pInside, 0)}`)}${kpi('P(≥1 round trip) 2h / 4h', `${pct(PR.P2.pRoundTrip, 0)} / ${pct(PR.P4.pRoundTrip, 0)}`)}${kpi('P(above now at 4h)', pct(PR.P4.pUpAtEnd, 0))}</div>
    ${tbl(['ML horizon', 'P(range holds ±1.5σ)', 'Range-hold AUC', 'P(up)', 'Direction AUC', 'Used?', '80% range'], Object.entries(PR.dir).map(([h, d]) => `<tr><td>${h}</td><td>${d.pHold != null ? pct(d.pHold, 0) : '—'} <span class="mu">(base ${d.hold ? pct(d.hold.base, 0) : '—'})</span></td><td>${d.hold ? d.hold.auc.toFixed(3) + (d.hold.valid ? ' <span class="up">good</span>' : ' <span class="mu">weak</span>') : '—'}</td><td>${pct(d.pUp, 0)}</td><td>${d.auc.toFixed(3)} ${d.auc > 0.55 ? '<span class="up">good</span>' : d.auc > 0.52 ? '<span class="wa">weak</span>' : '<span class="dn">coin-flip</span>'}</td><td>${d.valid ? '<span class="up">yes</span>' : '<span class="mu">no — below bar</span>'}</td><td>${fp(mid() * Math.exp(d.b80[0]))} – ${fp(mid() * Math.exp(d.b80[1]))}</td></tr>`))}
    <div class="note">Range ${fp(PR.lower)} – ${fp(PR.upper)} ${PR.fromPlan ? '(your AI plan)' : '(forecast 90% band)'}, step ${PR.step.toFixed(3)}%, target ${PR.target.toFixed(3)}%. Path probabilities come from 400 calibrated GARCH-FHS simulations; P(up) from the gradient-boosted classifier, shown with its out-of-sample AUC (0.5 = coin flip).</div>`;
  return `<div class="cols">${panel('Regime & grid suitability', reg)}${panel('Probabilities (ML + simulation)', pr)}</div>${panel('Absorption / distribution patterns', pat)}`;
}

/* ======================= NEXT-DAY OUTLOOK (engine: engine/outlook.js) ======================= */
S.ol = { live: null, final: null, stats: null, at: 0, err: null, busy: false, view: store.get('olView', 'final'), filter: 'all', sort: 'score', q: '', pick: '', sig: '', open: new Set() };
async function loadOutlook(force = false) {
  if (!FEEDCFG.base || S.ol.busy || (!force && Date.now() - S.ol.at < 60e3)) return; S.ol.busy = true;
  const b = FEEDCFG.base.replace(/\/$/, ''), tq = `t=${Math.floor(Date.now() / 30000)}`;
  const get = async f => { try { const r = await fetch(`${b}/${f}?${tq}`); if (!r.ok) return null; const j = await r.json(); return j && !j.error ? j : null; } catch { return null; } };
  try { const [l, f, s] = await Promise.all([get('outlook.json'), get('outlook-final.json'), get('outlook-stats.json')]); S.ol.live = l; S.ol.final = f; S.ol.stats = s; S.ol.err = !l && !f ? 'No outlook published yet — the engine builds it from 11:00 ET on trading days and freezes it at 15:45 ET.' : null; S.ol.at = Date.now(); }
  finally { S.ol.busy = false; if (ACTIVE === 'outlook' || ACTIVE === 'learn') renderActive(); }
}
const bigTickerSel = (list, cur, js) => `<label style="display:flex;align-items:center;gap:8px;font-weight:600">Ticker <select onchange="${js}" style="min-width:130px;font:700 16px var(--mono);padding:6px 10px;border-radius:8px;border:1px solid #f0a50088;background:#141a23;color:var(--tx)"><option value="">All tickers</option>${[...list].sort().map(t => `<option value="${t}" ${cur === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`;
const OLC = { bull: '#1fc27a', bear: '#ff5c6c', neu: '#8b95a5', amb: '#f0a500' };
const olTone = s => s >= 20 ? 'bull' : s <= -20 ? 'bear' : 'neu';
const olDay = d => { if (!d) return '—'; const x = new Date(d + 'T12:00:00Z'); return x.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }); };
function olSet(k, v) { S.ol[k] = v; if (k === 'view') store.set('olView', v); renderActive(); }
function olToggle(t) { S.ol.open.has(t) ? S.ol.open.delete(t) : S.ol.open.add(t); renderActive(); }
function olRuler(it) {
  const em = it.em; if (!em) return '';
  const lv = (it.levels || []).filter(([, v]) => v >= em.lo80 - em.sd && v <= em.hi80 + em.sd);
  const lo = Math.min(em.lo80, ...lv.map(x => x[1])) - em.sd * 0.15, hi = Math.max(em.hi80, ...lv.map(x => x[1])) + em.sd * 0.15, X = v => ((v - lo) / (hi - lo) * 100).toFixed(2);
  const col = n => /Put wall|support/.test(n) ? OLC.bull : /Call wall|resistance/.test(n) ? OLC.bear : /flip/i.test(n) ? OLC.amb : '#6b7685';
  const ab = n => /Put wall/.test(n) ? 'PW' : /Call wall/.test(n) ? 'CW' : /flip/i.test(n) ? 'FLIP' : /high/.test(n) ? 'H' : /low/.test(n) ? 'L' : /VWAP/.test(n) ? 'VW' : /Prev close/.test(n) ? 'PC' : /above/.test(n) ? '▲' : '▼';
  const lvS = [...lv].sort((a, b) => a[1] - b[1]); let lastX = -99, row = 0; const rowOf = new Map(); for (const l of lvS) { const x = +X(l[1]); row = x - lastX < 7 ? (row + 1) % 3 : 0; rowOf.set(l, row); if (!row) lastX = x; else lastX = Math.max(lastX, x - 7 * row); }
  const ticks = lvS.map(l => { const [n, v] = l, ry = 44 + rowOf.get(l) * 10; return `<g><title>${esc(n)} ${fmt(v, 2)}</title><line x1="${X(v)}%" x2="${X(v)}%" y1="10" y2="${ry - 8}" stroke="${col(n)}" stroke-width="2" opacity=".9"/><text x="${X(v)}%" y="${ry}" fill="${col(n)}" font-size="9" text-anchor="middle" font-family="var(--mono)">${ab(n)}</text></g>`; }).join('');
  return `<svg width="100%" height="68" style="display:block;overflow:visible"><rect x="${X(em.lo80)}%" y="16" width="${X(em.hi80) - X(em.lo80)}%" height="12" rx="3" fill="${OLC.amb}" opacity=".16"/><rect x="${X(em.lo1)}%" y="16" width="${X(em.hi1) - X(em.lo1)}%" height="12" rx="3" fill="${OLC.amb}" opacity=".38"/>${ticks}<line x1="${X(it.spot)}%" x2="${X(it.spot)}%" y1="6" y2="38" stroke="#fff" stroke-width="2.5"/><text x="${X(it.spot)}%" y="6" fill="#fff" font-size="9" text-anchor="middle" font-family="var(--mono)">now</text></svg>`;
}
function olOdds(it) {
  const o = it.odds, R = S.ol.mlr || {}; if (!o) return '';
  const ok = k => (R[k]?.auc ?? 0) >= 0.58, pc = v => Math.round(v * 100) + '%';
  const cell = (k, lab, v, good) => `<div title="${esc(R[k] ? `${R[k].name}: test AUC ${R[k].auc}` : '')}" style="flex:1;min-width:0;background:#0f141c;border:1px solid var(--ln);border-radius:6px;padding:5px 7px;opacity:${ok(k) ? 1 : 0.55}"><div class="mu" style="font-size:10px;letter-spacing:.04em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${lab}</div><div style="font:700 15px var(--mono);color:${good}">${pc(v)}</div></div>`;
  const tag = o.big < 0.33 && o.hi < 0.45 && o.lo < 0.45 ? ['RANGE DAY LIKELY — grid-friendly', OLC.bull] : o.big >= 0.5 ? ['EXPANSION RISK — widen / hedge grid', OLC.bear] : o.hi - o.lo >= 0.2 ? ['UPSIDE BREAK FAVOURED', OLC.bull] : o.lo - o.hi >= 0.2 ? ['DOWNSIDE BREAK FAVOURED', OLC.bear] : null;
  return `<div style="margin-top:4px"><div class="mu" style="font-size:10px;letter-spacing:.08em;margin-bottom:3px">TOMORROW vs TODAY'S HIGH / LOW (ML)${tag ? ` · <b style="color:${tag[1]}">${tag[0]}</b>` : ''}</div>
    <div style="display:flex;gap:6px">${cell('hi', '▲ ABOVE ' + (it.dayHi ? fmt(it.dayHi, 2) : 'HIGH'), o.hi, o.hi >= 0.6 ? OLC.bull : 'var(--tx)')}${cell('lo', '▼ BELOW ' + (it.dayLo ? fmt(it.dayLo, 2) : 'LOW'), o.lo, o.lo >= 0.6 ? OLC.bear : 'var(--tx)')}${cell('big', 'MOVE >' + (it.sd20 ? fmt(it.sd20, 1) + '%' : '1σ'), o.big, o.big >= 0.5 ? OLC.amb : 'var(--tx)')}</div></div>`;
}
function olCard(it) {
  const tone = olTone(it.score), c = OLC[tone], em = it.em, o = it.outcome, open = S.ol.open.has(it.t);
  const w = Math.min(50, Math.abs(it.score) / 2), bar = `<div style="position:relative;height:8px;background:#1a2230;border-radius:4px;margin:8px 0 4px"><div style="position:absolute;left:50%;top:-2px;bottom:-2px;width:1px;background:#556"></div><div style="position:absolute;top:0;bottom:0;${it.score >= 0 ? 'left:50%' : `left:${50 - w}%`};width:${w}%;background:${c};border-radius:4px"></div></div>`;
  const chips = it.drivers.slice(0, 4).map(d => `<span style="display:inline-block;margin:2px 4px 2px 0;padding:2px 7px;border-radius:10px;font-size:11px;border:1px solid ${d.v > 0.1 ? OLC.bull : d.v < -0.1 ? OLC.bear : '#3a4454'};color:${d.v > 0.1 ? OLC.bull : d.v < -0.1 ? OLC.bear : 'var(--mu)'}">${d.v > 0.1 ? '▲' : d.v < -0.1 ? '▼' : '•'} ${esc(d.name)}</span>`).join('');
  const out = o ? `<div style="margin-top:6px;font-size:12px">Actual ${olDay(o.day)}: <b class="${o.ret >= 0 ? 'up' : 'dn'}">${sgn(o.ret, 2)}%</b> ${o.hit == null ? '<span class="mu">(neutral call)</span>' : o.hit ? '<b class="up">✓ direction right</b>' : '<b class="dn">✗ direction wrong</b>'} ${o.inRange ? '<span class="mu">· inside 1σ</span>' : '<span class="wa">· outside 1σ</span>'}</div>` : '';
  const det = open ? `<div style="margin-top:8px;border-top:1px solid var(--ln);padding-top:8px">
    <div class="mu" style="font-size:11px;letter-spacing:.08em;margin-bottom:4px">ALL DRIVERS (weight · signal)</div>
    ${it.drivers.map(d => `<div style="display:flex;gap:8px;align-items:flex-start;margin:4px 0;font-size:12px"><span style="min-width:62px;font-family:var(--mono);color:${d.v > 0.1 ? OLC.bull : d.v < -0.1 ? OLC.bear : 'var(--mu)'}">${d.v >= 0 ? '+' : ''}${(d.v * 100).toFixed(0)} ×${d.w}</span><span><b>${esc(d.name)}</b> — ${esc(d.text || '')}</span></div>`).join('')}
    <div class="mu" style="font-size:11px;letter-spacing:.08em;margin:8px 0 4px">KEY LEVELS FOR TOMORROW</div>
    <div style="display:grid;grid-template-columns:1fr auto;gap:2px 10px;font-size:12px;font-family:var(--mono)">${(it.levels || []).slice().sort((a, b) => b[1] - a[1]).map(([n, v]) => `<span style="color:${v > it.spot ? OLC.bear : OLC.bull}">${esc(n)}</span><span>${fmt(v, 2)} <span class="mu">(${sgn((v / it.spot - 1) * 100, 2)}%)</span></span>`).join('')}</div>
    ${it.patterns?.length ? `<div class="mu" style="font-size:11px;letter-spacing:.08em;margin:8px 0 4px">PATTERNS LATE IN THE DAY</div>${it.patterns.map(p => `<div style="font-size:12px;color:${p.bias > 0 ? OLC.bull : OLC.bear}">${String(Math.floor(p.mins / 60)).padStart(2, '0')}:${String(p.mins % 60).padStart(2, '0')} ET · ${esc(p.name)} (${Math.round(p.s * 100)}%)</div>`).join('')}` : ''}
    <div style="margin-top:8px;font-size:12px" class="mu">Expected move source: ${em ? `${em.src}${em.straddle ? ` $${fmt(em.straddle, 2)} (${em.K} strike, exp ${em.exp}, ${em.days} trading day${em.days > 1 ? 's' : ''})` : ''}${em.iv ? ` · ATM IV ${(em.iv * 100).toFixed(1)}%` : ''}` : 'no option chain'}${it.histMedAbs != null ? ` · typical day (20d median) ${fmt(it.histMedAbs, 2)}%` : ''} · agreement ${it.agree}/${it.nDrivers} drivers</div>
    <button style="margin-top:8px" onclick="event.stopPropagation();ACTIVE='live';[...$('nav').children].forEach(b=>b.classList.toggle('on',b.dataset.t==='live'));switchSym('${it.t}')">Open ${it.t} in Live Ticker ▸</button></div>` : '';
  return `<div onclick="olToggle('${it.t}')" style="cursor:pointer;background:linear-gradient(180deg, ${c}14, transparent 60%);border:1px solid ${c}66;border-left:4px solid ${c};border-radius:8px;padding:12px 14px">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
      <div><div style="font:700 20px var(--mono);letter-spacing:.02em">${it.t}</div><div style="font-family:var(--mono);font-size:13px">${fmt(it.spot, 2)} <span class="${(it.dayChg || 0) >= 0 ? 'up' : 'dn'}">${it.dayChg != null ? sgn(it.dayChg, 2) + '%' : ''}</span></div></div>
      <div style="text-align:right"><div style="display:inline-block;padding:4px 10px;border-radius:6px;background:${c};color:#06080b;font:800 13px var(--mono);letter-spacing:.04em">${it.label}</div>
        <div style="font-size:11px;margin-top:4px" class="mu">score <b style="color:${c}">${it.score > 0 ? '+' : ''}${it.score}</b> · ${it.conf} confidence</div></div></div>
    ${bar}
    <div style="display:flex;justify-content:space-between;font-size:12px;margin-top:6px"><span>Expected move <b style="font-family:var(--mono)">±$${em ? fmt(em.move ?? em.sd * 0.8, 2) : '—'}</b> <span class="mu">(${em ? fmt(em.movePct ?? em.pct * 0.8, 2) + '%' : '—'})</span></span><span class="mu" style="font-family:var(--mono)">1σ ${em ? fmt(em.lo1, 2) + ' – ' + fmt(em.hi1, 2) : '—'}</span></div>
    ${olRuler(it)}
    ${olOdds(it)}
    <div style="margin-top:2px">${chips}</div>
    <div style="display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11px;margin-top:6px" class="mu"><span>ML P(up) <b style="color:${it.pUp == null ? 'var(--mu)' : it.pUp >= 0.5 ? OLC.bull : OLC.bear}">${it.pUp != null ? (it.pUp * 100).toFixed(0) + '%' : '—'}</b></span><span>GEX <b style="color:${(it.gex || 0) >= 0.1 ? OLC.bull : (it.gex || 0) <= -0.1 ? OLC.bear : 'var(--tx)'}">${it.gex != null ? sgn(it.gex, 2) : '—'}</b> ${esc(it.terrain || '')}</span><span>Day RVOL ${it.rvolDay != null ? fmt(it.rvolDay, 2) + '×' : '—'}</span><span style="margin-left:auto">${open ? '▲ less' : '▼ details'}</span></div>
    ${out}${det}</div>`;
}
function R_outlook() {
  loadOutlook(); const O = S.ol;
  const snap = O.view === 'live' ? (O.live || O.final) : (O.final || O.live);
  if (!snap) return panel('Next-Day Outlook', `<div class="note">${esc(O.err || 'Loading outlook…')}</div>`);
  const isFinal = !!snap.final, np = (() => { const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date()); return +p.find(x => x.type === 'hour').value * 60 + +p.find(x => x.type === 'minute').value; })();
  const items = snap.items || []; const cnt = { bull: items.filter(i => i.score >= 20).length, bear: items.filter(i => i.score <= -20).length }; cnt.neu = items.length - cnt.bull - cnt.bear;
  const strongB = items.filter(i => i.score >= 45).length, strongS = items.filter(i => i.score <= -45).length;
  const idx = ['SPY', 'QQQ', 'IWM'].map(t => items.find(i => i.t === t)).filter(Boolean);
  const ml = snap.ml || O.stats?.ml || {}; const st = O.stats?.total; S.ol.mlr = ml.range || {};
  const hdr = `<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between">
    <div><div style="font:700 18px var(--mono)">${isFinal ? '🔒 Frozen 15:45 ET snapshot' : '● Live — provisional'} <span class="mu" style="font:400 13px var(--sans)">· data ${olDay(snap.forDay)} → outlook for <b style="color:var(--tx)">${olDay(snap.nextDay)}</b></span></div>
      <div class="mu" style="font-size:12px;margin-top:2px">${isFinal ? `Frozen ${new Date(snap.frozenAt || snap.at).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' })} ET from the whole session (open → 15 min before close). Won't change.` : `Updated ${ago(Date.parse(snap.at))} · rebuilt every engine cycle · freezes at 15:45 ET${np < 945 ? ` (in ${Math.floor((945 - np) / 60)}h ${(945 - np) % 60}m)` : ''}.`}</div></div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${(() => { const opts = [['', 'All signals', 'var(--tx)'], ['STRONG BULLISH', '▲▲ Strong Bullish', OLC.bull], ['BULLISH', '▲ Bullish', OLC.bull], ['NEUTRAL', '• Neutral', OLC.neu], ['BEARISH', '▼ Bearish', OLC.bear], ['STRONG BEARISH', '▼▼ Strong Bearish', OLC.bear]];
      const cur = opts.find(o => o[0] === O.sig) || opts[0]; const cnt = l => l ? items.filter(i => i.label === l).length : items.length;
      return `<label style="display:flex;align-items:center;gap:8px;font-weight:600">Signal <select onchange="S.ol.sig=this.value;S.ol.pick='';renderActive()" style="min-width:190px;font:700 16px var(--mono);padding:6px 10px;border-radius:8px;border:1px solid ${cur[2] === 'var(--tx)' ? '#f0a50088' : cur[2]};background:#141a23;color:${cur[2]}">${opts.map(o => `<option value="${o[0]}" ${O.sig === o[0] ? 'selected' : ''}>${o[1]} (${cnt(o[0])})</option>`).join('')}</select></label>`; })()}${bigTickerSel(items.map(i => i.t), O.pick, "S.ol.pick=this.value;if(this.value)S.ol.open.add(this.value);renderActive()")}${O.final ? `<button class="${O.view !== 'live' ? 'pri' : ''}" onclick="olSet('view','final')">Frozen 15:45</button>` : ''}${O.live ? `<button class="${O.view === 'live' ? 'pri' : ''}" onclick="olSet('view','live')">Live</button>` : ''}<button onclick="loadOutlook(true)">↻</button></div></div>`;
  const box = (l, v, col, sub = '') => `<div style="background:#0f141c;border:1px solid var(--ln);border-radius:8px;padding:10px 12px;min-width:0"><div class="mu" style="font-size:11px;letter-spacing:.08em">${l}</div><div style="font:700 24px var(--mono);color:${col}">${v}</div><div class="mu" style="font-size:11px">${sub}</div></div>`;
  const mlEdge = ml.error ? 'not trained yet' : ml.auc >= 0.55 && ml.skill > 0 ? 'has an edge — full weight' : ml.auc >= 0.52 && ml.skill > 0 ? 'weak edge — half weight' : 'no edge yet — shown, not scored';
  const summary = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-top:10px">
    ${box('BULLISH', cnt.bull, OLC.bull, `${strongB} strong`)}${box('NEUTRAL', cnt.neu, OLC.neu, 'mixed / pinned')}${box('BEARISH', cnt.bear, OLC.bear, `${strongS} strong`)}
    ${box('TRACK RECORD', st && st.calls ? Math.round(st.hits / st.calls * 100) + '%' : '—', st && st.calls ? (st.hits / st.calls >= 0.55 ? OLC.bull : st.hits / st.calls < 0.5 ? OLC.bear : OLC.amb) : 'var(--mu)', st && st.calls ? `${st.hits}/${st.calls} direction calls right · ${st.scored ? Math.round(st.inRange / st.scored * 100) : 0}% inside 1σ` : 'builds up after the first scored day')}
    ${box('ML DAILY MODEL', ml.auc != null ? 'AUC ' + fmt(ml.auc, 3) : '—', ml.auc >= 0.55 && ml.skill > 0 ? OLC.bull : ml.auc >= 0.52 && ml.skill > 0 ? OLC.amb : 'var(--mu)', ml.error ? esc(ml.error) : `${mlEdge} · ${(ml.n || 0).toLocaleString()} ticker-days · test hit ${ml.hit != null ? Math.round(ml.hit * 100) + '%' : '—'}${ml.conf20Hit != null ? ` · most confident 20%: ${Math.round(ml.conf20Hit * 100)}%` : ''}`)}</div>
    ${idx.length ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px">${idx.map(i => `<span style="padding:4px 10px;border-radius:14px;border:1px solid ${OLC[olTone(i.score)]};color:${OLC[olTone(i.score)]};font:600 12px var(--mono)">${i.t} ${i.label} ${i.score > 0 ? '+' : ''}${i.score} · ±${i.em ? fmt(i.em.movePct ?? i.em.pct * 0.8, 2) : '—'}%</span>`).join('')}<span class="mu" style="font-size:12px;align-self:center">market backdrop</span></div>` : ''}`;
  const R = ml.range; const grade = a => a >= 0.65 ? ['STRONG', OLC.bull] : a >= 0.58 ? ['USEFUL', OLC.amb] : ['WEAK', 'var(--mu)'];
  const rangeBox = R ? `<div style="margin-top:10px"><div class="mu" style="font-size:11px;letter-spacing:.08em;margin-bottom:6px">ML RANGE MODELS — TOMORROW (walk-forward test on ${(ml.nTest || 0).toLocaleString()} unseen ticker-days since ${olDay(ml.testFrom)})</div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px">${['hi', 'lo', 'big'].map(k => { const m = R[k]; if (!m) return ''; const [g, gc] = grade(m.auc);
      return `<div style="background:#0f141c;border:1px solid var(--ln);border-radius:8px;padding:10px 12px"><div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:13px">${esc(m.name)}</b><span style="font:700 11px var(--mono);color:${gc};border:1px solid ${gc};border-radius:10px;padding:1px 7px">${g}</span></div>
        <div style="font:700 22px var(--mono);color:${gc};margin-top:2px">AUC ${fmt(m.auc, 3)}</div>
        <div style="font-size:12px;margin-top:4px">When it said <b>${Math.round(m.top20p * 100)}%</b> (its top 20%) → happened <b class="up">${Math.round(m.top20 * 100)}%</b></div>
        <div style="font-size:12px">When it said <b>${Math.round(m.bot20p * 100)}%</b> (bottom 20%) → happened <b class="dn">${Math.round(m.bot20 * 100)}%</b></div>
        <div class="mu" style="font-size:11px;margin-top:3px">base rate ${Math.round(m.base * 100)}% · skill ${sgn(m.skill * 100, 1)}% · top drivers ${m.importance.slice(0, 3).map(x => x[0]).join(', ')}</div>
        ${(() => { const L = O.stats?.rangeLive?.[k]; return L && L.n ? `<div style="font-size:11px;margin-top:3px">Live track record: ${L.n >= 20 ? `AUC ${fmt(L.auc, 3)}${L.whenHigh ? ` · said ≥65% → ${Math.round(L.whenHigh[1] * 100)}% (n=${L.whenHigh[0]})` : ''}` : `${L.n} scored so far (shows at 20)`}</div>` : '<div class="mu" style="font-size:11px;margin-top:3px">Live track record starts after the first scored day</div>'; })()}</div>`; }).join('')}</div></div>` : '';
  const B = O.stats?.buckets; const bline = B ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;font-size:12px"><span class="mu">Direction hit rate by confidence:</span>${[['strong', 'Strong |score| ≥ 45'], ['medium', 'Medium 35–44'], ['weak', 'Weak 20–34']].map(([k, l]) => `<span style="border:1px solid var(--ln);border-radius:12px;padding:2px 9px">${l}: <b class="${B[k][1] && B[k][0] / B[k][1] >= 0.55 ? 'up' : B[k][1] && B[k][0] / B[k][1] < 0.5 ? 'dn' : ''}">${B[k][1] ? `${B[k][0]}/${B[k][1]} (${Math.round(B[k][0] / B[k][1] * 100)}%)` : 'pending'}</b></span>`).join('')}</div>` : '';
  const fb = (k, l) => `<button class="${O.filter === k ? 'pri' : ''}" onclick="olSet('filter','${k}')">${l}</button>`;
  const ctl = `<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:12px 0 8px">${fb('all', 'All ' + items.length)}${fb('bull', '▲ Bullish ' + cnt.bull)}${fb('bear', '▼ Bearish ' + cnt.bear)}${fb('neu', 'Neutral ' + cnt.neu)}${fb('strong', 'Strong only')}
    <label style="display:flex;align-items:center;gap:6px;margin-left:auto">Ticker <select id="ol_pick" onchange="S.ol.pick=this.value;if(this.value)S.ol.open.add(this.value);renderActive();window.scrollTo(0,0)" style="min-width:110px"><option value="">All tickers</option>${items.map(i => i.t).sort().map(t => `<option value="${t}" ${O.pick === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <select id="ol_sort" onchange="olSet('sort',this.value)"><option value="score" ${O.sort === 'score' ? 'selected' : ''}>Strongest signal</option><option value="em" ${O.sort === 'em' ? 'selected' : ''}>Biggest expected move</option><option value="conf" ${O.sort === 'conf' ? 'selected' : ''}>Confidence</option><option value="az" ${O.sort === 'az' ? 'selected' : ''}>A–Z</option></select>
    <input id="ol_q" placeholder="Search ticker" value="${esc(O.q)}" oninput="S.ol.q=this.value.toUpperCase();clearTimeout(window.__olq);window.__olq=setTimeout(()=>{renderActive();const e=$('ol_q');if(e){e.focus();e.setSelectionRange(e.value.length,e.value.length)}},250)" style="width:130px"></div>`;
  let L = O.pick ? items.filter(i => i.t === O.pick) : items.filter(i => (!O.sig || i.label === O.sig) && (O.filter === 'all' || (O.filter === 'strong' ? Math.abs(i.score) >= 45 : olTone(i.score) === O.filter)) && (!O.q || i.t.includes(O.q)));
  const cr = { High: 3, Medium: 2, Low: 1 };
  L.sort(O.sort === 'em' ? (a, b) => (b.em?.pct || 0) - (a.em?.pct || 0)  : O.sort === 'az' ? (a, b) => a.t < b.t ? -1 : 1 : O.sort === 'conf' ? (a, b) => (cr[b.conf] - cr[a.conf]) || Math.abs(b.score) - Math.abs(a.score) : (a, b) => Math.abs(b.score) - Math.abs(a.score));
  const pickBar = !O.pick && O.sig ? `<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px"><span class="mu">Showing <b style="color:${O.sig.includes('BULL') ? OLC.bull : O.sig.includes('BEAR') ? OLC.bear : 'var(--tx)'}">${O.sig}</b> only — ${L.length} tickers</span><button onclick="S.ol.sig='';renderActive()">✕ All signals</button></div>` : O.pick ? `<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px"><span class="mu">Showing <b style="color:var(--tx)">${O.pick}</b> only</span><button onclick="S.ol.pick='';renderActive()">✕ Show all tickers</button></div>` : '';
  const grid = pickBar + (L.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:10px">${L.map(olCard).join('')}</div>` : '<div class="note">No tickers match.</div>');
  const legend = `<div class="note" style="margin-top:10px;font-size:12px">How it's built: each ticker gets a score from −100 to +100 from the whole session — <b>options flow</b> (net bullish premium, 20), <b>day tape</b> (signed volume, 15), <b>closing strength</b> in the day's range (15), <b>VWAP</b> (10), <b>dealer gamma & walls</b> (10), <b>late-day patterns</b> (10), <b>ML daily model</b> (10, only when its out-of-sample test shows an edge: AUC ≥ 0.52 and positive skill), <b>last-hour tape</b> (8), <b>relative strength vs SPY</b> (6). ≥ +20 bullish, ≤ −20 bearish, beyond ±45 strong. Expected move = the market's average next-session move from the nearest-expiry ATM straddle (fallback ATM IV); 1σ band = expected move ÷ 0.8 (≈ 68% of days close inside). Ruler: amber = 1σ / 80% range, white = now, PW/CW = put/call wall, FLIP = gamma flip, H/L = today's high/low. Range odds (ML) = pooled gradient-boosted models across all tickers on 2 years of daily bars: will tomorrow trade above today's high, below today's low, or move more than its 20-day 1σ? Faded when a model's test AUC is below 0.58. Every frozen snapshot is scored against the next day's real high, low and close (track record above). This is a statistical read of today's data, not a certainty or a trade instruction.</div>`;
  const days = O.stats?.days || [];
  const track = days.length ? panel('Track record — frozen outlooks vs the real next-day close', tbl(['Data day', 'For', 'Bull / Bear calls', 'Direction right', 'Strong calls right', 'Inside 1σ'], days.map(d => `<tr><td>${olDay(d.day)}</td><td>${olDay(d.next)}</td><td><span class="up">${d.bull}</span> / <span class="dn">${d.bear}</span></td><td>${d.calls ? `<b class="${d.hits / d.calls >= 0.5 ? 'up' : 'dn'}">${d.hits}/${d.calls}</b> (${Math.round(d.hits / d.calls * 100)}%)` : d.scored ? '—' : '<span class="mu">pending</span>'}</td><td>${d.strongCalls ? `${d.strongHits}/${d.strongCalls}` : '—'}</td><td>${d.scored ? `${d.inRange}/${d.scored}` : '<span class="mu">pending</span>'}</td></tr>`))) : '';
  return panel('Next-Day Outlook — every ticker, from today\'s full session', hdr + summary + bline + rangeBox + ctl + grid + legend) + track;
}
