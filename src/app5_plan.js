/* ===== APP PART 5: engine feed, ML models, AI grid planner ===== */
const FEEDCFG = store.get('feedcfg', { base: /^https?:/.test(location.protocol) && !/localhost|127\.0\.0\.1/.test(location.hostname) ? location.origin + '/feed' : '' }); // on Cloudflare Pages the feed is same-origin
S.feed = null; S.ml = {}; S.mlT = 0; S.plan = null; S.planApproved = store.get('planApproved', null); S.planHedge = null;
async function loadFeed() {
  if (!FEEDCFG.base) { S.feed = null; return; }
  try { const b = FEEDCFG.base.replace(/\/$/, ''); const r = await fetch(`${b}/${S.sym}.json?t=${Math.floor(Date.now() / 30000)}`); if (!r.ok) throw new Error('HTTP ' + r.status);
    const f = await r.json(); if (f.error) throw new Error(f.error); S.feed = { ...f, fetchedAt: Date.now() }; if (!OPTCFG.key) refreshOptions(true);
    if (!S.feedBars || S.feedBars.sym !== S.sym || Date.now() - S.feedBars.at > 10 * 6e4) { try { const rb = await fetch(`${b}/${S.sym}.bars5.json?t=${Math.floor(Date.now() / 6e5)}`); if (rb.ok) { const j = await rb.json(); S.feedBars = { sym: S.sym, at: Date.now(), bars: j.bars.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4], v: x[5] })) }; } } catch { } }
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
  const rows = Q.buildIntradayDataset(nb, { horizons: [6, 12, 24] }); const out = { src, n: rows.length, models: {} };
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
  const rows = Object.entries(m.models).map(([H, x]) => x.error ? `<tr><td>${ML_H[H]}</td><td colspan="8" class="mu">${esc(x.error)}</td></tr>` : `<tr><td>${ML_H[H]}</td><td style="text-align:left">${x.champion}</td><td>${fmt(x.pinballGbm * 1e4, 2)}</td><td>${fmt(x.pinballBase * 1e4, 2)}</td><td>${pct(x.coverage.gbm[0.9], 0)} / ${pct(x.coverage.base[0.9], 0)}</td><td>${pct(x.coverage.gbm[0.8], 0)} / ${pct(x.coverage.base[0.8], 0)}</td><td>${fmt(x.dir.auc, 3)}</td><td>${sgn(x.dir.skill * 100, 1)}%</td><td>${x.dir.valid ? '<span class="up">used</span>' : '<span class="mu">off</span>'}</td></tr>`);
  const imp = m.models[12] && !m.models[12].error ? m.models[12].importance.slice(0, 10).map(([k, v]) => `<tr><td>${k}</td><td><div class="bar"><i style="width:${(v * 100).toFixed(0)}%;background:var(--ac)"></i></div></td><td>${pct(v, 0)}</td></tr>`) : [];
  return `<div class="cols">${panel('Gradient-boosted quantile + direction models (walk-forward, conformal)', tbl(['Horizon', 'Champion', 'Pinball GBM ×1e4', 'Pinball baseline', 'Cov 90% GBM/base', 'Cov 80% GBM/base', 'Dir AUC', 'Brier skill', 'Direction'], rows) + `<div class="note">Data: ${esc(m.src)} · ${m.n} samples · trained ${ago(S.mlT)}. Train 60% / calibrate 20% / test 20% (time-ordered, no shuffling). GBM must beat the volatility baseline on test pinball AND stay calibrated to become champion; direction is used only if AUC > 0.53 and Brier beats climatology. GEX/MAP/GAI history features join once the engine has logged ~60 sessions.</div>`)}${panel('What the 1h model relies on (feature importance)', tbl(['Feature', '', 'Share'], imp))}</div>`;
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
