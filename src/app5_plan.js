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
  const head = `<div class="kpis">${kpi('Bias (GEX rule)', `<span class="${col}">${b}</span>`)}${kpi('GEX score', p.gex != null ? sgn(p.gex, 3) : '—')}${kpi('Start grid at (anchor)', fp(p.cfg.anchor))}${kpi('Initial inventory', p.initialQty ? `<span class="${col}">${p.initialQty > 0 ? 'BUY' : 'SELL'} ${Math.abs(p.initialQty)} sh</span>` : 'flat')}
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
