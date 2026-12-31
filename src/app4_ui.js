/* ===== APP PART 4: rendering, charts, init ===== */
const TABS = [['outlook', 'Next-Day Outlook'], ['gex', 'GEX Board'], ['live', 'Live Ticker'], ['plan', 'AI Grid Plan'], ['mon', 'Grid Monitor'], ['cmd', 'Command'], ['mkt', 'Market & Order Flow'], ['fc', 'AI Price Range'], ['grid', 'Grid & Simulator'], ['rec', 'AI Recommendation'], ['opt', 'Options Flow'], ['hedge', 'Hedge Optimiser'],
  ['pnl', 'P&L & Round Trips'], ['risk', 'Risk'], ['intel', 'GAI · MAP · Intelligence'], ['bt', 'Backtest'], ['ml', 'Model Performance'], ['logs', 'Journal & Logs'], ['cycles', 'Swing Cycles'], ['gridml', 'Grid-Profit ML'], ['regime', 'Market Regime'], ['learn', 'Self-Learning'], ['gridml2', 'Grid ML · Swing Step'], ['auto', 'Auto Trader'], ['desk', 'Trade Desk'], ['dips', 'Index Dips'], ['tdips', 'Ticker Dips'], ['turns', 'Tops & Bottoms'], ['mldip', 'ML Dips']];
let ACTIVE = 'gex';
const panel = (title, body, right = '') => `<section class="panel"><h3>${title}<span>${right}</span></h3><div class="pb">${body}</div></section>`;
const kpi = (l, v) => `<div class="kpi"><span>${l}</span><b>${v}</b></div>`;
const tbl = (head, rows, cls = '') => `<div class="scroll ${cls}"><table><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
const srcTag = () => `<span class="mu">src: ${S.mkt.src || '—'}${S.mkt.restFallback ? ' (REST fallback)' : ' WS'} · book ${ts(S.mkt.tBook)}</span>`;

/* ---------- canvas helpers ---------- */
function cv(id, h) { const c = $(id); if (!c) return null; const dpr = window.devicePixelRatio || 1; const w = c.clientWidth || 600; c.width = w * dpr; c.height = h * dpr; c.style.height = h + 'px'; const x = c.getContext('2d'); x.scale(dpr, dpr); x.font = '10px ui-monospace,Menlo,monospace'; return { x, w, h }; }
function drawPriceChart(id, h = 360) {
  const g = cv(id, h); if (!g) return; const { x, w } = g; const bars = S.candles1m.slice(-180); const m = mid();
  if (!bars.length) { x.fillStyle = '#7d8a99'; x.fillText('waiting for candles…', 10, 20); return; }
  const fc = [15, 30, 60].map(k => S.fc[k] && !S.fc[k].error ? { k, iv: Q.intervalsFromAnchor(S.fc[k], S.cfg.anchor, m || bars[bars.length - 1].c) } : null).filter(Boolean);
  const gcfg = S.paper && S.cfg.mode === 'paper' ? S.paper.strat.workingOrders() : new Q.GridStrategy(gridCfg(), new Q.Ledger()).workingOrders();
  let lo = Math.min(...bars.map(b => b.l)), hi = Math.max(...bars.map(b => b.h));
  fc.forEach(f => { lo = Math.min(lo, f.iv.levels[0.95].lo); hi = Math.max(hi, f.iv.levels[0.95].hi); });
  const inGrid = gcfg.filter(o => o.price > lo * 0.995 && o.price < hi * 1.005); inGrid.forEach(o => { lo = Math.min(lo, o.price); hi = Math.max(hi, o.price); });
  if (S.cfg.anchor) { lo = Math.min(lo, S.cfg.anchor); hi = Math.max(hi, S.cfg.anchor); }
  const pad = (hi - lo) * 0.05; lo -= pad; hi += pad; const L = 8, R = 70, plotW = w - L - R, histW = plotW * 0.72, fw = plotW - histW;
  const Y = p => 8 + (h - 24) * (1 - (p - lo) / (hi - lo)), X = i => L + histW * i / bars.length;
  x.strokeStyle = '#1f2a37'; x.fillStyle = '#7d8a99'; for (let i = 0; i <= 6; i++) { const p = lo + (hi - lo) * i / 6; x.beginPath(); x.moveTo(L, Y(p)); x.lineTo(w - R, Y(p)); x.stroke(); x.fillText(fp(p), w - R + 4, Y(p) + 3); }
  // forecast bands (future area)
  const x0 = L + histW; const fx = k => x0 + fw * k / 60;
  [[0.95, '#4aa3ff18'], [0.8, '#4aa3ff28'], [0.5, '#4aa3ff40']].forEach(([lv, col]) => { x.fillStyle = col; x.beginPath(); x.moveTo(x0, Y(m)); fc.forEach(f => x.lineTo(fx(f.k), Y(f.iv.levels[lv].hi))); for (let i = fc.length - 1; i >= 0; i--) x.lineTo(fx(fc[i].k), Y(fc[i].iv.levels[lv].lo)); x.closePath(); x.fill(); });
  x.fillStyle = '#4aa3ff'; fc.forEach(f => x.fillText(hName(f.k), fx(f.k) - 10, h - 4));
  // candles
  const cw = Math.max(1, histW / bars.length * 0.7);
  bars.forEach((b, i) => { const up = b.c >= b.o; x.strokeStyle = x.fillStyle = up ? '#1fc27a' : '#f0545c'; const cx = X(i) + cw / 2; x.beginPath(); x.moveTo(cx, Y(b.h)); x.lineTo(cx, Y(b.l)); x.stroke(); x.fillRect(X(i), Math.min(Y(b.o), Y(b.c)), cw, Math.max(1, Math.abs(Y(b.o) - Y(b.c)))); });
  // grid lines
  for (const o of gcfg) { if (o.price < lo || o.price > hi) continue; x.strokeStyle = o.side === 'buy' ? '#1fc27a99' : '#f0545c99'; x.setLineDash(o.kind === 'tp' ? [2, 3] : [6, 3]); x.beginPath(); x.moveTo(L, Y(o.price)); x.lineTo(w - R, Y(o.price)); x.stroke(); }
  x.setLineDash([]);
  if (S.cfg.anchor) { x.strokeStyle = '#f0a500'; x.lineWidth = 1.5; x.beginPath(); x.moveTo(L, Y(S.cfg.anchor)); x.lineTo(w - R, Y(S.cfg.anchor)); x.stroke(); x.lineWidth = 1; x.fillStyle = '#f0a500'; x.fillText('ANCHOR', L + 2, Y(S.cfg.anchor) - 3); }
  if (m) { x.fillStyle = '#d6dde6'; x.fillRect(w - R, Y(m) - 7, R, 14); x.fillStyle = '#000'; x.fillText(fp(m), w - R + 4, Y(m) + 3); }
  if (S.paper?.ledger.avgEntry()) { const a = S.paper.ledger.avgEntry(); x.strokeStyle = '#a78bfa'; x.beginPath(); x.moveTo(L, Y(a)); x.lineTo(w - R, Y(a)); x.stroke(); x.fillStyle = '#a78bfa'; x.fillText('AVG ENTRY', L + 60, Y(a) - 3); }
}
/* ===== Order-book depth: heatmap · ladder · cumulative curve ===== */
const DC = { bid: '#1fc27a', ask: '#f0545c', wall: '#f0a500', grid: '#4aa3ff', mu: '#7d8a99', tx: '#d6dde6', ln: '#1f2a37' };
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
const kfmt = v => v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : v.toFixed(0);
function depthStats() {
  const b = S.book.bids, a = S.book.asks; if (!b.length || !a.length) return null; const m = (b[0][0] + a[0][0]) / 2;
  const dep = (side, n) => Q.sum(side.slice(0, n).map(x => x[0] * x[1])); const wid = n => Math.max(a[Math.min(n, a.length) - 1][0] - m, m - b[Math.min(n, b.length) - 1][0]) / m * 1e4;
  const bd = Q.sum(b.slice(0, 20).map(x => x[0] * x[1])), ad = Q.sum(a.slice(0, 20).map(x => x[0] * x[1]));
  return { m, spread: a[0][0] - b[0][0], sbp: (a[0][0] - b[0][0]) / m * 1e4, bd, ad, imb: (bd - ad) / (bd + ad || 1), d10: [dep(b, 5), dep(a, 5)], d25: [dep(b, 10), dep(a, 10)], d50: [dep(b, 20), dep(a, 20)], w5: wid(5), w10: wid(10), w20: wid(20), walls: OF.walls.size };
}
function depthHeader() {
  const d = depthStats(); if (!d) return '<div class="note">waiting for the order book…</div>';
  const bp = (d.imb + 1) / 2 * 100; const lean = d.imb > 0.15 ? `<span class="up">BID-HEAVY ${pct(d.imb, 0)}</span>` : d.imb < -0.15 ? `<span class="dn">ASK-HEAVY ${pct(-d.imb, 0)}</span>` : '<span class="mu">BALANCED</span>';
  const pair = (l, v) => `<div class="kpi"><span>${l}</span><b style="font-size:13px;white-space:nowrap"><span class="up">$${kfmt(v[0])}</span><span class="mu"> · </span><span class="dn">$${kfmt(v[1])}</span></b></div>`;
  return `<div class="kpis">${kpi('Mid', fp(d.m))}${kpi('Spread', `${fp(d.spread)} · ${d.sbp.toFixed(2)}bp`)}${pair(`Top 5 levels (±${d.w5.toFixed(1)}bp)`, d.d10)}${pair(`Top 10 (±${d.w10.toFixed(1)}bp)`, d.d25)}${pair(`Top 20 (±${d.w20.toFixed(1)}bp)`, d.d50)}${kpi('Walls tracked', `<span class="ac">${d.walls}</span>`)}</div>
   <div style="margin:8px 0 2px;display:flex;justify-content:space-between;font:600 10.5px var(--mono)"><span class="up">BIDS $${kfmt(d.bd)}</span><span>top-20 imbalance · ${lean}</span><span class="dn">ASKS $${kfmt(d.ad)}</span></div>
   <div style="height:10px;border-radius:5px;overflow:hidden;display:flex;background:#0b0f14;border:1px solid var(--ln)"><i style="width:${bp}%;background:linear-gradient(90deg,#0d5c3a,${DC.bid})"></i><i style="width:${100 - bp}%;background:linear-gradient(90deg,${DC.ask},#6b1d24)"></i></div>`;
}
function drawDepth(id, h) { // ladder
  const g = cv(id, h); if (!g) return; const { x, w } = g; const N = 14; const b = S.book.bids.slice(0, N), a = S.book.asks.slice(0, N); if (!b.length || !a.length) return;
  const walls = OF.walls; const tick = S.spec.tick || 0.01; const orders = (S.paper && S.cfg.mode === 'paper' ? S.paper.strat.workingOrders() : []);
  const sq = v => Math.sqrt(v); const mx = sq(Math.max(...b.map(v => v[1]), ...a.map(v => v[1])));
  const head = 18, rows = a.length + b.length + 1, rh = Math.max(12, (h - head - 4) / rows), cw = 86, cx = w / 2, half = cx - cw / 2 - 4;
  x.font = '600 9.5px ui-monospace,Menlo,monospace'; x.fillStyle = DC.mu; x.textAlign = 'right'; x.fillText('BID SIZE · CUM $', cx - cw / 2 - 6, 11); x.textAlign = 'center'; x.fillText('PRICE', cx, 11); x.textAlign = 'left'; x.fillText('ASK SIZE · CUM $', cx + cw / 2 + 6, 11);
  let cumA = 0; const aRows = a.map(r => (cumA += r[0] * r[1], [...r, cumA])).reverse(); let cumB = 0; const bRows = b.map(r => (cumB += r[0] * r[1], [...r, cumB]));
  const row = (r, i, side) => {
    const y = head + i * rh, isWall = walls.has(r[0]), col = side === 'ask' ? DC.ask : DC.bid, len = half * sq(r[1]) / mx;
    if (i % 2) { x.fillStyle = 'rgba(255,255,255,0.018)'; x.fillRect(0, y, w, rh); }
    const gr = side === 'ask' ? x.createLinearGradient(cx + cw / 2, 0, cx + cw / 2 + len, 0) : x.createLinearGradient(cx - cw / 2, 0, cx - cw / 2 - len, 0);
    gr.addColorStop(0, rgba(isWall ? DC.wall : col, 0.85)); gr.addColorStop(1, rgba(isWall ? DC.wall : col, 0.25)); x.fillStyle = gr;
    if (side === 'ask') x.fillRect(cx + cw / 2 + 2, y + 2, len, rh - 4); else x.fillRect(cx - cw / 2 - 2 - len, y + 2, len, rh - 4);
    if (isWall) { x.strokeStyle = DC.wall; x.lineWidth = 1.2; x.strokeRect(2, y + 1, w - 4, rh - 2); x.lineWidth = 1; }
    x.fillStyle = isWall ? 'rgba(240,165,0,0.14)' : side === 'ask' ? 'rgba(240,84,92,0.08)' : 'rgba(31,194,122,0.08)'; x.fillRect(cx - cw / 2, y + 1, cw, rh - 2);
    x.font = `${i === (side === 'ask' ? aRows.length - 1 : 0) ? '700' : '500'} 11px ui-monospace,Menlo,monospace`; x.textAlign = 'center'; x.fillStyle = isWall ? DC.wall : col; x.fillText(fp(r[0]), cx, y + rh / 2 + 4);
    x.font = '10px ui-monospace,Menlo,monospace'; x.fillStyle = DC.tx;
    if (side === 'ask') { x.textAlign = 'left'; x.fillText(fmt(r[1], r[1] >= 100 ? 0 : 2), cx + cw / 2 + 6, y + rh / 2 + 4); x.textAlign = 'right'; x.fillStyle = DC.mu; x.fillText('$' + kfmt(r[2]), w - 6, y + rh / 2 + 4); }
    else { x.textAlign = 'right'; x.fillText(fmt(r[1], r[1] >= 100 ? 0 : 2), cx - cw / 2 - 6, y + rh / 2 + 4); x.textAlign = 'left'; x.fillStyle = DC.mu; x.fillText('$' + kfmt(r[2]), 6, y + rh / 2 + 4); }
    if (isWall) { x.font = '700 9px ui-monospace,Menlo,monospace'; x.fillStyle = DC.wall; x.textAlign = side === 'ask' ? 'right' : 'left'; x.fillText('WALL', side === 'ask' ? w - 52 : 52, y + rh / 2 + 4); }
    const o = orders.find(o => Math.abs(o.price - r[0]) < tick / 2 + 1e-9); if (o) { x.fillStyle = DC.grid; x.beginPath(); const px = side === 'ask' ? cx + cw / 2 - 6 : cx - cw / 2 + 6; x.arc(px, y + rh / 2, 3.5, 0, 7); x.fill(); }
  };
  aRows.forEach((r, i) => row(r, i, 'ask'));
  const ys = head + aRows.length * rh; const d = depthStats();
  x.fillStyle = '#0b0f14'; x.fillRect(0, ys, w, rh); x.strokeStyle = DC.ln; x.beginPath(); x.moveTo(0, ys); x.lineTo(w, ys); x.moveTo(0, ys + rh); x.lineTo(w, ys + rh); x.stroke();
  x.font = '600 10px ui-monospace,Menlo,monospace'; x.textAlign = 'center'; x.fillStyle = DC.tx; x.fillText(`MID ${fp(d.m)} · SPREAD ${d.sbp.toFixed(2)}bp`, cx, ys + rh / 2 + 4);
  bRows.forEach((r, i) => row(r, aRows.length + 1 + i, 'bid')); x.textAlign = 'left';
}
function drawCumDepth(id, h) {
  const g = cv(id, h); if (!g) return; const { x, w } = g; const b = S.book.bids.slice(0, 25), a = S.book.asks.slice(0, 25); if (!b.length || !a.length) return; const d = depthStats();
  let cb = 0; const B = b.map(r => [r[0], (cb += r[0] * r[1])]); let ca = 0; const A = a.map(r => [r[0], (ca += r[0] * r[1])]);
  const lo = B[B.length - 1][0], hi = A[A.length - 1][0], ym = Math.max(cb, ca) * 1.08; const L = 46, R = 8, T = 10, Bt = 20;
  const X = p => L + (w - L - R) * (p - lo) / (hi - lo || 1), Y = v => T + (h - T - Bt) * (1 - v / ym);
  x.strokeStyle = DC.ln; x.fillStyle = DC.mu; x.font = '9.5px ui-monospace,Menlo,monospace';
  for (let i = 0; i <= 3; i++) { const v = ym * i / 3; x.beginPath(); x.moveTo(L, Y(v)); x.lineTo(w - R, Y(v)); x.stroke(); x.fillText('$' + kfmt(v), 2, Y(v) + 3); }
  const wr = Math.max(hi - d.m, d.m - lo) / d.m; const marks = [0.0001, 0.0002, 0.0005, 0.001, 0.0025, 0.005, 0.01].filter(p => p < wr * 0.95).slice(-3);
  for (const p of marks) for (const sgn2 of [-1, 1]) { const px = d.m * (1 + sgn2 * p); if (px < lo || px > hi) continue; x.setLineDash([2, 3]); x.strokeStyle = 'rgba(125,138,153,.45)'; x.beginPath(); x.moveTo(X(px), T); x.lineTo(X(px), h - Bt); x.stroke(); x.setLineDash([]); x.fillStyle = DC.mu; x.fillText((sgn2 > 0 ? '+' : '−') + (p * 1e4).toFixed(0) + 'bp', X(px) - 12, h - 6); }
  const area = (pts, col, dir) => { const gr = x.createLinearGradient(0, T, 0, h - Bt); gr.addColorStop(0, rgba(col, 0.55)); gr.addColorStop(1, rgba(col, 0.05));
    x.beginPath(); x.moveTo(X(dir < 0 ? pts[0][0] : pts[0][0]), Y(0)); let prevY = Y(0); for (const [p, v] of pts) { x.lineTo(X(p), prevY); x.lineTo(X(p), Y(v)); prevY = Y(v); } x.lineTo(X(pts[pts.length - 1][0]), Y(0)); x.closePath(); x.fillStyle = gr; x.fill();
    x.beginPath(); prevY = Y(0); x.moveTo(X(pts[0][0]), Y(0)); for (const [p, v] of pts) { x.lineTo(X(p), prevY); x.lineTo(X(p), Y(v)); prevY = Y(v); } x.strokeStyle = col; x.lineWidth = 1.6; x.stroke(); x.lineWidth = 1; };
  area(B, DC.bid, -1); area(A, DC.ask, 1);
  x.strokeStyle = DC.tx; x.setLineDash([4, 3]); x.beginPath(); x.moveTo(X(d.m), T); x.lineTo(X(d.m), h - Bt); x.stroke(); x.setLineDash([]);
  for (const [p, wl] of OF.walls) { if (p < lo || p > hi) continue; const v = (wl.side === 'bid' ? B : A).find(r => r[0] === p)?.[1]; if (v == null) continue; x.fillStyle = DC.wall; x.beginPath(); x.moveTo(X(p), Y(v) - 6); x.lineTo(X(p) + 5, Y(v)); x.lineTo(X(p), Y(v) + 6); x.lineTo(X(p) - 5, Y(v)); x.closePath(); x.fill(); }
  x.fillStyle = DC.bid; x.fillText('cum. bids $' + kfmt(cb), L + 4, T + 10); x.fillStyle = DC.ask; x.textAlign = 'right'; x.fillText('cum. asks $' + kfmt(ca), w - R - 4, T + 10); x.textAlign = 'left';
}
function drawHeat(id, h) {
  const g = cv(id, h); if (!g) return; const { x, w } = g; const D = OF.snaps || []; if (D.length < 3) { x.fillStyle = DC.mu; x.font = '11px ui-monospace,Menlo,monospace'; x.fillText('building liquidity history… (1 snapshot / second)', 10, 20); return; }
  const last = D[D.length - 1]; const span = Math.max(...last.b.slice(0, 20).map(r => last.mid - r[0]), ...last.a.slice(0, 20).map(r => r[0] - last.mid)) || last.mid * 0.002;
  const mids = D.map(s => s.mid); const pLo = Math.min(last.mid - span, Math.min(...mids) - span * 0.15), pHi = Math.max(last.mid + span, Math.max(...mids) + span * 0.15), t0 = D[0].t, t1 = last.t + 1000; const L = 4, R = 58, T = 6, B = 16, pw = w - L - R, ph = h - T - B;
  const X = t => L + pw * (t - t0) / (t1 - t0), Y = p => T + ph * (1 - (p - pLo) / (pHi - pLo)); const tick = S.spec.tick || 0.01, rowH = Math.max(1.5, ph * tick / (pHi - pLo));
  let mx = 0; for (const s of D) for (const r of [...s.b, ...s.a]) mx = Math.max(mx, r[1]); const lm = Math.log1p(mx);
  x.fillStyle = '#05080c'; x.fillRect(L, T, pw, ph);
  for (let i = 0; i < D.length; i++) { const s = D[i], xa = X(s.t), xb = i + 1 < D.length ? X(D[i + 1].t) : X(t1), cw = Math.max(1, xb - xa + 0.5);
    for (const [side, arr] of [['bid', s.b], ['ask', s.a]]) for (const [p, sz] of arr) { if (p < pLo || p > pHi) continue; const k = Math.log1p(sz) / lm; if (k < 0.18) continue;
      x.fillStyle = k > 0.82 ? rgba(DC.wall, Math.min(1, k)) : rgba(side === 'bid' ? DC.bid : DC.ask, 0.12 + 0.8 * k * k); x.fillRect(xa, Y(p) - rowH / 2, cw, rowH); } }
  x.strokeStyle = '#ffffff'; x.lineWidth = 1.4; x.beginPath(); D.forEach((s, i) => i ? x.lineTo(X(s.t), Y(s.mid)) : x.moveTo(X(s.t), Y(s.mid))); x.stroke(); x.lineWidth = 1;
  const trs = S.trades.filter(t => t.t >= t0 && t.px >= pLo && t.px <= pHi); const smx = Math.max(...trs.map(t => t.sz), 1e-9);
  for (const t of trs) { x.fillStyle = t.side > 0 ? 'rgba(31,194,122,0.75)' : 'rgba(240,84,92,0.75)'; x.beginPath(); x.arc(X(t.t), Y(t.px), 1.5 + 6 * Math.sqrt(t.sz / smx), 0, 7); x.fill(); }
  x.fillStyle = DC.mu; x.font = '9.5px ui-monospace,Menlo,monospace'; for (let i = 0; i <= 4; i++) { const p = pLo + (pHi - pLo) * i / 4; x.fillText(fp(p), w - R + 4, Y(p) + 3); }
  x.fillStyle = '#d6dde6'; x.fillRect(w - R, Y(last.mid) - 7, R, 14); x.fillStyle = '#000'; x.fillText(fp(last.mid), w - R + 4, Y(last.mid) + 3);
  x.fillStyle = DC.mu; x.fillText(`−${Math.round((t1 - t0) / 1000)}s`, L + 2, h - 4); x.textAlign = 'right'; x.fillText('now', w - R - 2, h - 4); x.textAlign = 'left';
}
function depthPanel() {
  return panel('Order book depth', depthHeader() + `<div class="cols" style="grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);margin-top:8px">
    <div><h4>Liquidity heatmap — resting orders over time · trades as bubbles</h4><canvas id="cvHeat"></canvas><div class="mu" style="font-size:10.5px;margin-top:3px"><span class="up">■</span> bids <span class="dn">■</span> asks <span class="ac">■</span> walls (largest resting size) · white = mid · bubbles = trades (size-scaled, green buy / red sell)</div></div>
    <div><h4>Depth ladder — top 14 levels</h4><canvas id="cvDepth"></canvas><div class="mu" style="font-size:10.5px;margin-top:3px"><span class="ac">▭ WALL</span> = ≥5× median size · <span class="bl">●</span> your working grid order · bars √-scaled</div></div></div>
    <h4>Cumulative depth — $ resting within each distance of mid (<span class="ac">◆</span> walls · dashed = mid)</h4><canvas id="cvCum"></canvas>`, `<span class="mu">${S.mkt.restFallback ? 'REST' : 'WS'} · ${ts(S.mkt.tBook)}</span>`);
}
function drawLines(id, h, series, opts = {}) {
  const g = cv(id, h); if (!g) return; const { x, w } = g; const all = series.flatMap(s => s.pts); if (!all.length) return;
  let xl = Math.min(...all.map(p => p[0])), xh = Math.max(...all.map(p => p[0])), yl = Math.min(...all.map(p => p[1]), 0), yh = Math.max(...all.map(p => p[1]), 0); const pad = (yh - yl) * 0.08 || 1; yl -= pad; yh += pad;
  const L = 64, R = 8, T = 8, B = 18; const X = v => L + (w - L - R) * (v - xl) / (xh - xl || 1), Y = v => T + (h - T - B) * (1 - (v - yl) / (yh - yl));
  if (opts.band) { x.fillStyle = '#4aa3ff14'; x.fillRect(X(opts.band[0]), T, X(opts.band[1]) - X(opts.band[0]), h - T - B); }
  x.strokeStyle = '#1f2a37'; x.fillStyle = '#7d8a99'; for (let i = 0; i <= 4; i++) { const v = yl + (yh - yl) * i / 4; x.beginPath(); x.moveTo(L, Y(v)); x.lineTo(w - R, Y(v)); x.stroke(); x.fillText(opts.yfmt ? opts.yfmt(v) : fmt(v, 0), 2, Y(v) + 3); }
  x.strokeStyle = '#7d8a99'; x.beginPath(); x.moveTo(L, Y(0)); x.lineTo(w - R, Y(0)); x.stroke();
  for (let i = 0; i <= 4; i++) { const v = xl + (xh - xl) * i / 4; x.fillText(opts.xfmt ? opts.xfmt(v) : fmt(v, 0), X(v) - 20, h - 4); }
  if (opts.vline) { x.strokeStyle = '#f0a500'; x.setLineDash([3, 3]); x.beginPath(); x.moveTo(X(opts.vline), T); x.lineTo(X(opts.vline), h - B); x.stroke(); x.setLineDash([]); }
  series.forEach(s => { x.strokeStyle = s.col; x.lineWidth = s.w || 1.5; x.setLineDash(s.dash || []); x.beginPath(); s.pts.forEach((p, i) => i ? x.lineTo(X(p[0]), Y(p[1])) : x.moveTo(X(p[0]), Y(p[1]))); x.stroke(); });
  x.setLineDash([]); x.lineWidth = 1; let lx = L + 6; series.forEach(s => { x.fillStyle = s.col; x.fillRect(lx, T + 2, 10, 3); x.fillStyle = '#d6dde6'; x.fillText(s.name, lx + 14, T + 7); lx += x.measureText(s.name).width + 30; });
}

/* ---------- tab renderers ---------- */
function rangeRows(fcObj, anchor, ref) {
  return HORIZONS.map(hz => { const f = fcObj[hz.m]; if (!f || f.error) return `<tr><td>${hName(hz.m)}</td><td colspan="9" class="mu">${f?.error || 'pending'}</td></tr>`;
    const iv = Q.intervalsFromAnchor(f, anchor, ref);
    return `<tr><td>${hName(hz.m)}</td><td>${fp(iv.center)}</td>${Q.LEVELS.map(L => `<td>${fp(iv.levels[L].lo)} – ${fp(iv.levels[L].hi)}<br><span class="mu">test cov ${pct(iv.levels[L].testCoverage, 0)}</span></td>`).join('')}<td class="up">${pct(f.pUp, 0)}</td><td class="dn">${pct(f.pDown, 0)}</td><td>${pct(f.pSide, 0)}</td></tr>`; });
}
function R_cmd() {
  if (needSizes()) return panel('Set your share sizes first', `<div class="note w" style="font-size:13px">${needSizes()}</div><div class="note">Fill <b>Shares / bid level</b>, <b>Shares / ask level</b>, <b>Max long / short inventory</b> — or type a different size for each level in <b>Custom bid/ask sizes</b> (e.g. 10, 15, 20, 30) — then press <b>Apply config to grid</b>. Forecasts, order flow and options still run meanwhile in the other tabs.</div>`) + panel('Price & forecast cone', '<canvas id="cvPrice"></canvas>');
  const m = mid(), c = S.cfg, f60 = S.fc[60], f4 = S.fc[240]; const iv = f60 && !f60.error ? Q.intervalsFromAnchor(f60, c.anchor, m) : null; const iv4 = f4 && !f4.error ? Q.intervalsFromAnchor(f4, c.anchor, m) : null;
  const lad = Q.ladderTable(gridCfg(), { makerFee: c.maker / 100 }); const p = portfolio(); const rec = S.rec; const hd = rec?.hedge?.best;
  const st = S.stressCache;
  const q = [
    ['Current anchor', `${fp(c.anchor)} <span class="mu">(live ${fp(m)}, ${m && c.anchor ? sgn((m / c.anchor - 1) * 100, 2) + '%' : ''})</span>`],
    ['Predicted upside (80%, 1h / 4h)', iv ? `${fp(iv.levels[0.8].hi)} / ${iv4 ? fp(iv4.levels[0.8].hi) : '—'}` : 'forecast pending'],
    ['Predicted downside (80%, 1h / 4h)', iv ? `${fp(iv.levels[0.8].lo)} / ${iv4 ? fp(iv4.levels[0.8].lo) : '—'}` : 'forecast pending'],
    ['Where to place bids', `${fp(lad.rows.filter(r => r.side === 'BID')[0]?.price)} → ${fp(lad.lowestBid)} (${c.nBid} levels, ${c.step}% step)`],
    ['Where to place asks', `${fp(lad.rows.filter(r => r.side === 'ASK')[0]?.price)} → ${fp(lad.highestAsk)} (${c.nAsk} levels)`],
    ['Max accumulation / distribution', `${fmt(lad.maxLongQty, 4)} long (${usd(lad.maxLongNotional, 0)}) / ${fmt(lad.maxShortQty, 4)} short`],
    ['Max inventory limits', `long ${c.maxL} · short ${c.short === '0' ? 0 : c.maxS}`],
    ['Round-trip earnings (per filled level)', `${usd(lad.rows[0]?.tpProfit)} net of maker fees, before adverse selection`],
    ['If market only goes DOWN', st ? `${usd(st['Trend down (−4%)']?.net)} (−4% trend) · ${usd(st['Flash crash (−10% then +5%)']?.net)} flash crash` : 'run simulator'],
    ['If market only goes UP', st ? `${usd(st['Trend up (+4%)']?.net)} (+4% trend)` : 'run simulator'],
    ['Options hedge to use', hd ? `${hd.name}` : (S.opt.chain.length ? 'run AI recommendation' : 'options data not connected — add key in Options Flow')],
    ['Contracts / hedge cost', hd ? `${hd.legs.map(l => `${l.side} ${l.qty} ${l.opt.name}`).join(', ') || '—'} · cost ${usd(hd.cost)}` : '—'],
    ['Max portfolio loss (scenario)', rec?.best ? `${usd(rec.best.res.cvar5)} CVaR5% over 4h (grid)` + (hd ? ` · hedged CVaR ${usd(hd.cvar5)}` : '') : '—'],
    ['Expected portfolio reward (4h)', rec?.best ? usd(rec.best.res.mean) : '—'],
    ['Futures P&L', p.fut ? sgnUsd(p.fut.net) : '<span class="mu">paper not running</span>'],
    ['Options P&L', sgnUsd(p.op.net)],
    ['Combined net P&L (after all costs)', `<b>${sgnUsd((p.fut?.net || 0) + p.op.net)}</b>`]
  ];
  const recBox = !rec ? '<div class="note">Recommendation engine runs every 60s once forecasts are ready.</div>' : rec.status !== 'ok' ? `<div class="note">${rec.msg || ''}</div>` : rec.doNotMM ? `<div class="rec no"><b class="dn">DO NOT MARKET MAKE — RISK IS TOO HIGH</b><ul class="ev">${rec.noTrade.map(r => `<li>${esc(r)}</li>`).join('')}</ul></div>` :
    `<div class="rec"><b class="ac">AI: market-making conditions acceptable</b><div class="mu">step ${rec.best.step}% · target ${rec.best.target}% · ${rec.best.n}×${rec.best.n} · E[4h] ${usd(rec.best.res.mean)} · CVaR5 ${usd(rec.best.res.cvar5)}</div></div>`;
  return `<div class="cols" style="grid-template-columns:minmax(0,2fr) minmax(300px,1fr)">${panel('Price · anchor · grid · forecast cone', `<canvas id="cvPrice"></canvas><div class="note">Bands: 50/80/95% calibrated intervals at 15m/30m/1h. Dashed lines: working bids (green) / asks (red); dotted: take-profits. ${srcTag()}</div>`, `<span class="pill ${feedClass()}">${feedText()}</span>`)}
  ${panel('Status', recBox + (S.kill.reasons.length ? `<div class="note e"><b>Risk controls active:</b><br>${S.kill.reasons.map(esc).join('<br>')}</div>` : '') + (S.holdAlert ? `<div class="note w">${S.holdAlert}</div>` : '') + `<div class="kpis" style="margin-top:6px">${kpi('Position', fmt(p.pos, 4))}${kpi('Net delta', fmt(p.netDelta, 4))}${kpi('Margin util', pct(p.util))}${kpi('Equity P&L', sgnUsd(p.eq))}</div>`)}</div>
  ${panel('At a glance', tbl(['Question', 'Answer'], q.map(r => `<tr><td>${r[0]}</td><td style="text-align:left;white-space:normal">${r[1]}</td></tr>`)))}`;
}
function feedClass() { const age = (Date.now() - S.mkt.tBook) / 1000; return !S.mkt.tBook ? 'off' : age > (S.cfg?.stale || 5) ? 'stale' : S.mkt.restFallback ? 'warn' : 'live'; }
function feedText() { const age = (Date.now() - S.mkt.tBook) / 1000; return !S.mkt.tBook ? 'NO DATA' : age > (S.cfg?.stale || 5) ? `STALE ${age.toFixed(0)}s` : S.mkt.restFallback ? 'REST' : 'LIVE'; }
function R_mkt() {
  const k = S.mkt, of = S.of; const rv = S.fc[1440]?.champion ? S.fc[1440].champion.sigmaH * Math.sqrt(365) : null; const hv = S.candles1h.length > 200 ? Q.std(Q.logReturns(S.candles1h.slice(-24 * 30).map(c => c.c))) * Math.sqrt(24 * 365) : null;
  const rv1 = S.candles1m.length > 100 ? Q.std(Q.logReturns(S.candles1m.slice(-240).map(c => c.c))) * Math.sqrt(1440 * 365) : null;
  const atm = S.opt.intel?.front?.atmIv;
  const ov = `<div class="kpis">${kpi('Mark', fp(k.mark))}${kpi('Last', fp(k.last))}${kpi('Oracle (stock ref)', fp(k.index))}${kpi('Best bid', fp(k.bid))}${kpi('Best ask', fp(k.ask))}${kpi('Spread', k.bid ? fmt((k.ask - k.bid) / mid() * 1e4, 2) + ' bp' : '—')}
   ${kpi(`Funding (per ${k.fundingIntervalH}h)`, k.funding != null ? fmt(k.funding * 100, 5) + '%' : '—')}${kpi('Funding APR', k.funding != null ? pct(k.funding / k.fundingIntervalH * 24 * 365) : '—')}${kpi('Open interest', usd(k.oi, 0))}${kpi('24h volume', usd(k.vol24, 0))}
   ${kpi('Realised vol (4h, ann.)', pct(rv1))}${kpi('Historical vol (30d, ann.)', pct(hv))}${kpi('Forecast vol (24h, ann.)', pct(rv))}${kpi('ATM implied vol', atm ? pct(atm) : '<span class="mu">n/a</span>')}
   ${kpi('Tick / lot', `${S.spec.tick} / ${S.spec.lot}`)}${kpi('Max leverage', S.spec.maxLev + '×')}${kpi('US session', Q.usSession())}</div>
   <div class="note">${srcTag()} · ctx ${ts(k.tCtx)} · last trade ${ts(k.tTrade)}. US session: <b>${Q.usSession()}</b>. Oracle = Hyperliquid's stock reference price; outside regular hours the perp can drift from the last stock print and gap at the open. Hyperliquid publishes no public liquidation stream.</div>`;
  const sc = tbl(['Ticker', 'Mark', '24h vol', 'Funding', 'OI'], S.scanner.slice(0, 15).map(u => `<tr${u.name === S.sym ? ' class="hl"' : ''}><td><a href="#" onclick="switchSym('${u.name}');return false" style="color:var(--bl)">${u.name}</a></td><td>${fmt(+u.ctx.markPx, 4)}</td><td>${usd(+u.ctx.dayNtlVlm, 0)}</td><td>${u.ctx.funding != null ? fmt(+u.ctx.funding * 100, 4) + '%' : '—'}</td><td>${u.ctx.openInterest != null ? usd(+u.ctx.openInterest * +u.ctx.markPx, 0) : '—'}</td></tr>`));
  let flow = '<div class="note">Waiting for order book…</div>';
  if (of) flow = `<div class="row"><div class="big ${of.score >= 0 ? 'up' : 'dn'}">${fmt(of.score, 0)}</div><div class="mu">Order Flow Intelligence Score (−100 sell pressure … +100 buy pressure)<br>${of.ic.n < 30 ? `Live IC validation: ${of.ic.n}/30 samples — score NOT yet validated, weight 0` : `Live IC ${fmt(of.ic.ic, 3)} (t=${fmt(of.ic.t, 1)}) → ${of.ic.valid ? 'validated' : 'not significant'}`}</div></div>
   <h4>Evidence</h4><ul class="ev">${of.ev.map(e => `<li>${esc(e)}</li>`).join('')}</ul><h4>Implications for the grid</h4><ul class="ev">${of.act.map(e => `<li class="ac">${esc(e)}</li>`).join('')}</ul>
   <div class="kpis">${kpi('Aggr. buy 1m', fmt(of.buy1, 3))}${kpi('Aggr. sell 1m', fmt(of.sell1, 3))}${kpi('CVD (session)', fmt(of.cvd, 3))}${kpi('Adverse sel. (60s)', of.advSel != null ? fmt(of.advSel, 2) + ' bp' : 'warming up')}</div>
   <h4>Liquidity concentration</h4><div class="mu">Buyers stacked at ${of.bidClusters.map(b => fp(b[0]) + ' (' + fmt(b[1], 2) + ')').join(', ')}<br>Sellers stacked at ${of.askClusters.map(b => fp(b[0]) + ' (' + fmt(b[1], 2) + ')').join(', ')}</div>
   <h4>Walls (≥5× median level size) — tracked for cancels vs executions</h4>${tbl(['Price', 'Side', 'Size', 'Max', 'Traded at px', 'Age s', 'Replenished'], of.walls.map(w => `<tr><td>${fp(w.px)}</td><td class="${w.side === 'bid' ? 'up' : 'dn'}">${w.side}</td><td>${fmt(w.sz, 3)}</td><td>${fmt(w.max, 3)}</td><td>${fmt(w.traded, 3)}</td><td>${((Date.now() - w.first) / 1000).toFixed(0)}</td><td>${w.replenish}×</td></tr>`))}
   <h4>Wall events</h4>${tbl(['Time', 'Price', 'Side', 'Max size', 'Executed', 'Life s', 'Interpretation'], OF.wallEvents.slice(0, 12).map(e => `<tr><td>${ts(e.t)}</td><td>${fp(e.px)}</td><td>${e.side}</td><td>${fmt(e.max, 3)}</td><td>${fmt(e.traded, 3)}</td><td>${e.life.toFixed(0)}</td><td style="text-align:left">${e.kind}</td></tr>`))}
   <h4>Large prints (≥ ${usd(of.bigThr, 0)})</h4>${tbl(['Time', 'Side', 'Price', 'Size', 'Notional'], of.large.map(t => `<tr><td>${ts(t.t)}</td><td class="${t.side > 0 ? 'up' : 'dn'}">${t.side > 0 ? 'BUY' : 'SELL'}</td><td>${fp(t.px)}</td><td>${fmt(t.sz, 4)}</td><td>${usd(t.sz * t.px, 0)}</td></tr>`))}`;
  return `<div class="cols">${panel('Market overview — ' + S.sym, ov)}${panel('Major-liquidity scanner', sc, `<span class="mu">US stocks & ETFs on Hyperliquid xyz · ${ts(S.scanT)}</span>`)}</div>
  ${depthPanel()}${panel('Order flow intelligence', flow)}`;
}
function R_fc() {
  const m = mid(), c = S.cfg;
  const head = ['Horizon', 'Central', ...Q.LEVELS.map(L => `${L * 100}% PI`), 'Bull', 'Bear', 'Sideways'];
  const hits = S.hits ? tbl(['Level', 'Side', 'Price', 'P(15m)', 'P(30m)', 'P(1h)', 'P(4h)', 'P(8h)', 'P(24h)', 'Median time to hit'], S.hits.slice().sort((a, b) => b.price - a.price).map(h => `<tr><td>${h.id}</td><td class="${h.side === 'buy' ? 'up' : 'dn'}">${h.side === 'buy' ? 'BID' : 'ASK'}</td><td>${fp(h.price)}</td>${h.pHit.map(p => `<td>${pct(p, 0)}</td>`).join('')}<td>${h.medianStepsToHit ? (h.medianStepsToHit < 60 ? h.medianStepsToHit + 'm' : (h.medianStepsToHit / 60).toFixed(1) + 'h') : '—'}</td></tr>`)) : '<div class="note">pending</div>';
  const f60 = S.fc[60]; const iv = f60 && !f60.error ? Q.intervalsFromAnchor(f60, c.anchor, m) : null; const f24 = S.fc[1440];
  const brk = S.sim ? (() => { const st = S.sim.steps, n = S.sim.nPaths; const i80 = iv; let br = 0; if (!i80) return null; for (let p = 0; p < n; p++) for (let s = 0; s < 60; s++) { const x = S.sim.paths[p * st + s] * (m / S.sim.S0); if (x > i80.levels[0.8].hi || x < i80.levels[0.8].lo) { br++; break; } } return br / n; })() : null;
  const summary = iv ? `<div class="kpis">${kpi('Anchor', fp(c.anchor))}${kpi('Expected upside (1h, 80%)', `${fp(iv.levels[0.8].hi)} <span class="mu">(${sgn(iv.upsideFromAnchor, pxd())})</span>`)}${kpi('Expected downside (1h, 80%)', `${fp(iv.levels[0.8].lo)} <span class="mu">(${sgn(-iv.downsideFromAnchor, pxd())})</span>`)}
    ${kpi('Most probable range (1h, 50%)', `${fp(iv.levels[0.5].lo)} – ${fp(iv.levels[0.5].hi)}`)}${kpi('Expected vol (1h σ)', pct(iv.sigmaH, 3))}${kpi('P(breach 80% band intrahour)', pct(brk, 0))}
    ${kpi('Bull / Bear / Side (1h)', `<span class="up">${pct(f60.pUp, 0)}</span> / <span class="dn">${pct(f60.pDown, 0)}</span> / ${pct(f60.pSide, 0)}`)}${kpi('Model agreement (σ spread)', (() => { const s = f60.models.map(x => x.sigmaH); return pct(1 - (Math.max(...s) - Math.min(...s)) / Q.mean(s), 0); })())}
    ${kpi('Reliability (90% PI test coverage)', pct(f60.champion.coverage[0.9], 0))}${kpi('Regime (HMM)', S.hmm ? S.hmm.regime : '—')}</div>` : '';
  return `${panel('AI price-range prediction from your anchor', summary + `<div class="note">Intervals are conditioned on the live price (${fp(m)}); “from anchor” values are differences to your anchor. Direction “Bull/Bear” = move beyond ±0.5σ of the horizon. Drift is not assumed; directional probabilities come from the calibration window and currently show ${f60 && !f60.error ? (f60.brier < f60.brierClimo ? 'some' : 'NO') : '—'} skill over a coin-flip on unseen data — treat them as uninformative unless skill is positive.</div>`, `<span class="mu">updated ${ago(S.fcT)}</span>`)}
  ${panel('Calibrated prediction intervals by horizon', tbl(head, rangeRows(S.fc, c.anchor, m)) + `<div class="note">Method: GARCH(1,1) / EWMA / rolling-σ volatility models fitted on the first 50% of history only; split-conformal quantiles of normalised returns from the next 25%; coverage shown is measured on the final 25% the models never saw. Champion = lowest out-of-sample pinball loss. “95% interval” ≠ “95% accurate”.</div>`)}
  ${panel('Probability of reaching each grid level (Monte-Carlo, 400 GARCH-FHS paths)', hits)}`;
}
function R_grid() {
  if (needSizes()) return panel('Grid & simulator', `<div class="note w">${needSizes()}</div>`);
  const c = S.cfg; const lad = Q.ladderTable(gridCfg(), { makerFee: c.maker / 100 }); const hm = new Map((S.hits || []).map(h => [Math.round(h.price / S.spec.tick), h]));
  const rows = lad.rows.map(r => { const h = hm.get(Math.round(r.price / S.spec.tick)); const p4 = h ? h.pHit[3] : null;
    return `<tr><td>${r.side === 'BID' ? 'B' : 'A'}${r.level}</td><td>${fp(r.price)}</td><td class="${r.side === 'BID' ? 'up' : 'dn'}">${r.side}</td><td>${fmt(r.qty, 4)}</td><td>${fmt(r.cumQty, 4)}</td><td>${fp(r.avgEntry)}</td><td>${pct(p4, 0)}</td><td>${usd(r.tpProfit)}</td><td>${p4 != null ? usd(p4 * r.tpProfit) : '—'}</td><td>${sgnUsd(r.exitAtAnchor)}</td></tr>`; });
  const notional = Math.max(lad.maxLongNotional, lad.maxShortNotional);
  const sum = `<div class="kpis">${kpi('Max accumulated (long)', fmt(lad.maxLongQty, 4))}${kpi('Max distributed (short)', fmt(lad.maxShortQty, 4))}${kpi('Total buying exposure', usd(lad.maxLongNotional, 0))}${kpi('Total selling exposure', usd(lad.maxShortNotional, 0))}
   ${kpi('Max margin required', usd(notional / c.lev, 0))}${kpi('Capital required (1×)', usd(notional, 0))}${kpi('Break-even RT target', fmt(2 * c.maker + (2 * c.slip + 2 * c.adv) / 100, 3) + '%')}${kpi('Your RT target', c.target + '%')}</div>`;
  const mc = S.mcCache; const st = S.stressCache;
  const mcHtml = mc ? `<div class="kpis">${kpi('E[net P&L]', sgnUsd(mc.mean))}${kpi('Median', sgnUsd(mc.median))}${kpi('5th pct', sgnUsd(mc.p5))}${kpi('CVaR 5%', sgnUsd(mc.cvar5))}${kpi('P(loss)', pct(mc.pLoss, 0))}${kpi('Expected round trips', fmt(mc.meanRT, 1))}${kpi('E[RT net profit]', usd(mc.meanRtNet))}${kpi('Fees', usd(mc.meanFees))}${kpi('95% max long inv.', fmt(mc.p95Long, 4))}${kpi('95% max short inv.', fmt(mc.p95Short, 4))}</div>
    <div class="note">${mc.paths} simulated ${mc.h}-paths from the calibrated GARCH-FHS model; each path runs the actual grid engine (fills only on trade-through, take-profits never fill in the bar they are created, inventory limits & skew applied), then any open inventory is closed at the end with taker fee + slippage. Adverse selection charged at ${fmt(mc.adv, 2)} bp per fill. No matched fill is assumed.</div>` : '<div class="note">Press “Run simulation”.</div>';
  const stHtml = st ? tbl(['Scenario', 'Net P&L', 'Round trips', 'Max long', 'Max short', 'End inventory', 'Worst equity', 'Funding'], Object.entries(st).map(([k, r]) => `<tr><td>${k}</td><td>${sgnUsd(r.net)}</td><td>${r.roundTrips}</td><td>${fmt(r.maxLong, 4)}</td><td>${fmt(-r.maxShort, 4)}</td><td>${fmt(r.endInv, 4)}</td><td>${sgnUsd(r.worstEquity)}</td><td>${usd(r.funding)}</td></tr>`)) + '<div class="note">Funding-rate spike scenario uses 0.1%/h for the whole path on the down-trend; liquidity-disappearance uses 5-tick trade-through fills and 50 bp exit slippage.</div>' : '';
  return `<div class="cols" style="grid-template-columns:minmax(0,2fr) minmax(300px,1fr)">${panel('Dynamic grid on live price', '<canvas id="cvPrice"></canvas>')}${panel('Grid summary', sum + (S.paper && c.mode === 'paper' ? `<h4>Working paper orders</h4>${tbl(['Id', 'Side', 'Price', 'Qty', 'Type'], S.paper.strat.workingOrders().sort((a, b) => b.price - a.price).map(o => `<tr><td>${o.id}</td><td class="${o.side === 'buy' ? 'up' : 'dn'}">${o.side}</td><td>${fp(o.price)}</td><td>${fmt(o.qty, 4)}</td><td>${o.kind === 'tp' ? 'take-profit' : 'grid'}</td></tr>`))}${S.paper.strat.blockedReason ? `<div class="note w">Blocked: ${S.paper.strat.blockedReason}</div>` : ''}` : '<div class="note">Analytics mode: grid is simulated only.</div>'))}</div>
  ${panel('Grid profitability simulator — per level', tbl(['Lvl', 'Price', 'Side', 'Qty', 'Cum qty', 'Avg entry', 'P(hit 4h)', 'TP profit (net fees)', 'Expected (1 cycle)', 'P&L if returns to anchor'], rows) + '<div class="note">“Expected (1 cycle)” = P(hit in 4h) × one take-profit cycle — an approximation; the Monte-Carlo below is authoritative because it includes inventory that never round-trips.</div>')}
  <div class="cols">${panel('Monte-Carlo outcome distribution', `<div class="row"><label style="width:130px">Horizon<select id="mcH"><option value="60">1h</option><option value="240" selected>4h</option><option value="480">8h</option><option value="1440">24h</option></select></label><button class="pri" onclick="runMC()">Run simulation</button></div>` + mcHtml)}
  ${panel('Stress scenarios (deterministic paths)', stHtml || '<div class="note">Runs with the simulation.</div>')}</div>`;
}
async function runMC() {
  if (needSizes()) return alert(needSizes());
  if (!S.sim) return alert('Forecast/MC paths not ready yet'); const hz = +($('mcH')?.value || 240); const m = mid(); const nP = hz > 480 ? 80 : 150;
  const sim = subSim(nP, hz, m); const adv = Math.max(S.cfg.adv, S.of?.advSel || 0); const cst = { ...costs(), fundingPerStep: fundingPerHour() / 60 };
  const cfg = { ...gridCfg(S.cfg, S.cfg.anchor), advSelBp: adv }; await sleep(0);
  const r = Q.mcGridEval(cfg, sim, cst); r.outs = null; S.mcCache = { ...r, paths: nP, h: hName(hz), adv };
  const sp = Q.stressPaths(S.cfg.anchor, 240, S.cfg.step, { volPerStep: S.fc[60]?.champion ? S.fc[60].champion.sigmaH / Math.sqrt(60) : 0.0008 });
  const st = {}; for (const [k, p] of Object.entries(sp)) st[k] = Q.runGridOnPath(cfg, p, cst);
  st['Funding-rate spike (0.1%/h, down-trend)'] = Q.runGridOnPath(cfg, sp['Trend down (−4%)'], { ...cst, fundingPerStep: 0.001 / 60 });
  st['Liquidity disappearance (flash crash, thin fills)'] = Q.runGridOnPath({ ...cfg, throughTicks: 5 }, sp['Flash crash (−10% then +5%)'], { ...cst, exitSlipBp: 50 });
  S.stressCache = st; renderActive();
}
function R_rec() {
  const r = S.rec; const ctl = `<div class="row"><label style="width:200px">Risk aversion λ (score = E + λ·CVaR)<input id="lam" type="number" step="0.1" value="${$('lam')?.value || 0.5}"></label><button class="pri" onclick="runRecommendation().then(renderActive)">Re-run now</button>${S.recBusy ? `<span class="wa">optimising… ${pct(S.recProgress || 0, 0)}</span>` : `<span class="mu">auto every 60s · last ${ago(r?.t)}</span>`}</div>`;
  if (!r || r.status !== 'ok') return panel('AI market-making recommendation', ctl + `<div class="note">${r?.msg || 'pending forecast'}</div>`);
  const b = r.best, mres = r.manual.res; const hd = r.hedge?.best; const U = r.unsized ? ' <span class="mu">per 1 sh/level</span>' : '';
  const banner = (r.unsized ? `<div class="note w">No share sizes entered — spreads, step, target and levels are ranked using <b>1 share per level</b>; dollar figures are per 1 share per level and scale with your size. Approving applies only spread/step/levels/anchor; you enter the share sizes.</div>` : '')
    + (r.anchorGap != null && Math.abs(r.anchorGap) > 2 * r.sig ? `<div class="note e">Your saved anchor ${fp(S.cfg.anchor)} is ${sgn(r.anchorGap, 2)}% from the live price — stale. Tap <b>= live mid</b> or approve below to re-anchor at ${fp(r.mid)}.</div>` : '');
  const head = r.doNotMM ? `<div class="rec no"><div class="big dn">DO NOT MARKET MAKE — RISK IS TOO HIGH</div><ul class="ev">${r.noTrade.map(x => `<li>${esc(x)}</li>`).join('')}</ul><div class="mu">The best candidate is still shown for reference; applying it is not recommended.</div></div>` : '';
  const card = b ? `<div class="rec" style="margin-top:6px"><table>
   <tr><td>Anchor (live mid)</td><td>${fp(r.mid)}</td></tr><tr><td>Predicted upside / downside (1h, 80%)</td><td><span class="up">${fp(r.iv.levels[0.8].hi)}</span> / <span class="dn">${fp(r.iv.levels[0.8].lo)}</span></td></tr>
   ${r.iv4 ? `<tr><td>Predicted upside / downside (4h, 80%)</td><td><span class="up">${fp(r.iv4.levels[0.8].hi)}</span> / <span class="dn">${fp(r.iv4.levels[0.8].lo)}</span></td></tr>` : ''}
   <tr><td>Recommended bid / ask spread (first level)</td><td>${b.step}% / ${b.step}%</td></tr><tr><td>Grid levels</td><td>${b.n} bids / ${S.cfg.short === '0' ? 0 : b.n} asks · step ${b.step}%</td></tr>
   <tr><td>Quantity per bid / ask</td><td>${r.unsized ? '<span class="wa">your choice — enter in config</span>' : `${fmt(b.cfg.qtyBid, 4)} / ${fmt(b.cfg.qtyAsk, 4)} (growth ×${b.gr})`}</td></tr><tr><td>Round-trip target</td><td>${b.target}%</td></tr>
   <tr><td>Max long / short inventory (your limits)</td><td>${r.unsized ? '<span class="wa">not set</span>' : `${S.cfg.maxL} / ${S.cfg.short === '0' ? 0 : S.cfg.maxS}`}</td></tr>
   <tr><td>Expected net futures P&L (4h)</td><td>${sgnUsd(b.res.mean)} <span class="mu">(median ${usd(b.res.median)})</span>${U}</td></tr>
   <tr><td>Maximum adverse scenario (CVaR 5%)</td><td>${sgnUsd(b.res.cvar5)}${U}</td></tr><tr><td>P(loss) · expected round trips</td><td>${pct(b.res.pLoss, 0)} · ${fmt(b.res.meanRT, 1)}</td></tr>
   <tr><td>Recommended hedge</td><td>${hd ? esc(hd.name) : r.unsized ? '<span class="mu">sized once you enter max inventory</span>' : (S.opt.status === 'unavailable' ? 'no options market' : '—')}</td></tr>
   ${hd ? `<tr><td>Hedge cost (live quotes) · hedged CVaR</td><td>${usd(hd.cost)} · ${usd(hd.cvar5)} <span class="mu">(for ${fmt(r.hedge.inv, 4)} units, 95th-pct inventory)</span></td></tr>` : ''}
   <tr><td>Risk / reward (E / |CVaR|)</td><td>${fmt(b.res.mean / Math.abs(b.res.cvar5 || 1), 2)}</td></tr></table>
   ${r.doNotMM ? '' : `<div class="row" style="margin-top:6px"><button class="pri" onclick="applyRecommendation()">Approve & apply grid</button><span class="mu">Requires your approval; previous config is saved.${r.unsized ? ' Sizes stay blank for you to fill.' : ''}</span></div>`}</div>` : '';
  const why = b ? `<h4>Why this spread?</h4><div>1h σ = ${fmt(r.sig, 3)}%. Step ${b.step}% (${fmt(b.step / r.sig, 2)}σ) was the best of ${r.nCands} candidates on 120 simulated 4h paths. Break-even target after fees, ${fmt(S.cfg.slip, 2)}bp slippage and ${fmt(r.adv, 2)}bp adverse selection${r.liveAdv != null ? ' (live markout estimate)' : ' (config — live estimate warming up)'} is ${fmt(r.minTarget, 3)}%.</div>
   <h4>Why this quantity & levels?</h4><div>${r.unsized ? `${b.n} levels per side covers about ${fmt(b.n * b.step / r.sig, 1)}σ of 1h movement. Enter your max inventory to get sizes split across the levels.` : `Sizes split your max inventory across ${b.n} levels (growth ×${b.gr}) so the grid can absorb a move to ${fp(Q.ladderTable(b.cfg).lowestBid)} without breaching the ${S.cfg.maxL} limit. 95th-pct peak long inventory in simulation: ${fmt(b.res.p95Long, 4)}.`}</div>
   <h4>Why this hedge?</h4><div>${hd ? `Best risk-adjusted of ${r.hedge.all.length} candidates (incl. no hedge) at λ=${r.lam}: E ${usd(hd.expected)}, CVaR ${usd(hd.cvar5)} vs unhedged ${usd(r.hedge.unhedged.cvar5)}.` : 'No options data for this market.'}</div>
   <h4>What can go wrong?</h4><ul class="ev"><li>One-directional trend: inventory accumulates to the limit without round trips (see stress tests).</li><li>Volatility regime change makes the 1h σ stale — the model refits every 5 minutes.</li><li>Real adverse selection exceeding ${fmt(r.adv, 2)}bp; queue position (fills assumed only on trade-through).</li><li>Gap/oracle jumps (equity perps outside US hours).</li></ul>
   <h4>Invalidation conditions</h4><ul class="ev"><li>Price leaves the 95% 1h band (${fp(r.iv.levels[0.95].lo)} – ${fp(r.iv.levels[0.95].hi)}).</li><li>HMM high-vol probability > 85% with one-sided flow, stale data, or any risk limit breach.</li><li>Live markout > ${fmt(b.target * 50, 1)}bp (half the target).</li></ul>` : '';
  const cmp = tbl(['Config', 'Step %', 'Target %', 'Levels', 'Growth', 'E[4h]', 'CVaR5', 'P(loss)', 'RTs', 'Score'], [`<tr class="hl"><td>Your manual config</td><td>${S.cfg.step}</td><td>${S.cfg.target}</td><td>${S.cfg.nBid}</td><td>${S.cfg.growth}</td><td>${sgnUsd(mres.mean)}</td><td>${usd(mres.cvar5)}</td><td>${pct(mres.pLoss, 0)}</td><td>${fmt(mres.meanRT, 1)}</td><td>${fmt(r.manual.score, 2)}</td></tr>`,
    ...r.ranked.map((x, i) => `<tr><td>#${i + 1}</td><td>${x.step}</td><td>${x.target}</td><td>${x.n}</td><td>${x.gr}</td><td>${sgnUsd(x.res.mean)}</td><td>${usd(x.res.cvar5)}</td><td>${pct(x.res.pLoss, 0)}</td><td>${fmt(x.res.meanRT, 1)}</td><td>${fmt(x.score, 2)}</td></tr>`)]);
  return `<div class="cols">${panel('AI market-making recommendation', ctl + banner + head + card)}${panel('Explanation', why)}</div>${panel('Candidates vs your manual config (same simulated paths)', cmp)}`;
}
function R_opt() {
  const o = S.opt, I = o.intel; const st = `<span class="pill ${o.status === 'live' ? 'live' : o.status === 'error' ? 'stale' : 'off'}">${o.status}</span>`;
  const cfg = `<div class="grid3"><label>Provider<select id="o_prov"><option value="md" ${OPTCFG.provider === 'md' ? 'selected' : ''}>MarketData.app (token)</option><option value="av" ${OPTCFG.provider === 'av' ? 'selected' : ''}>Alpha Vantage (premium key)</option></select></label>
    <label>API key / token<input id="o_key" type="password" value="${esc(OPTCFG.key)}" autocomplete="off"></label><label>Refresh (seconds)<input id="o_ref" type="number" value="${OPTCFG.refresh}"></label>
    <label>Risk-free rate %<input id="o_r" type="number" step="any" value="${OPTCFG.r}"></label><label>Dividend yield % (${S.sym})<input id="o_q" type="number" step="any" value="${OPTCFG.q}"></label><label>Commission $/contract<input id="o_c" type="number" step="any" value="${OPTCFG.commission}"></label></div>
    <div class="row" style="margin-top:6px"><button class="pri" onclick="saveOptCfg()">Save & load chain</button><span class="mu">Key is stored only in this browser on this device and sent only to the provider you pick.</span></div>`;
  if (!I) return panel('US options — settings & chain', cfg + `<div class="note ${o.status === 'error' ? 'e' : 'w'}">${esc(o.note || 'Loading…')}</div>`, st);
  const term = tbl(['Expiry', 'Days', 'ATM IV', '25Δ RR', 'OI', 'Volume'], I.term.slice(0, 12).map(t => `<tr><td>${new Date(t.e).toISOString().slice(0, 10)}</td><td>${fmt(t.days, 1)}</td><td>${pct(t.atmIv)}</td><td>${t.rr25 != null ? sgn(t.rr25 * 100, 1) + '%' : '—'}</td><td>${fmt(t.oi, 0)}</td><td>${fmt(t.vol, 0)}</td></tr>`));
  const un = tbl(['Contract', 'Volume', 'OI', 'Vol/OI', 'Mid', 'IV', 'Premium traded'], I.unusual.map(x => `<tr><td>${x.name}</td><td>${fmt(x.vol, 0)}</td><td>${fmt(x.oi, 0)}</td><td>${fmt(x.vol / x.oi, 1)}×</td><td>${usd(x.mark)}</td><td>${pct(x.iv)}</td><td>${usd(x.vol * x.mark * 100, 0)}</td></tr>`));
  return `<div class="cols">${panel('US options intelligence — ' + S.sym, `<div class="kpis">${kpi('Underlying ref', fp(I.F))}${kpi('Put/Call volume', fmt(I.pcVol, 2))}${kpi('Put/Call OI', fmt(I.pcOI, 2))}${kpi('Front ATM IV', pct(I.front?.atmIv))}${kpi('IV rank', I.ivRank != null ? pct(I.ivRank, 0) : `<span class="mu">logging ${ivHist(S.sym).length}/20 days</span>`)}${kpi('Gamma flip (model)', I.flip ? fmt(I.flip, 2) : '—')}${kpi('Forecast vol 24h', pct(I.rv))}${kpi('Contracts loaded', o.chain.length)}</div>
    <h4>Signals</h4><ul class="ev">${I.sig.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
    <h4>Price magnets (largest OI strikes)</h4><div class="mu">${I.magnets.map(m => `${fmt(m.K, 2)} (C ${fmt(m.callOI, 0)} / P ${fmt(m.putOI, 0)})`).join(' · ')}</div>
    <h4>Expiry concentration</h4><div class="mu">${I.expConc.map(e => `${new Date(e.e).toISOString().slice(0, 10)}: ${fmt(e.oi, 0)}`).join(' · ')}</div>
    ${o.note ? `<div class="note w">${esc(o.note)}</div>` : ''}<div class="note">Source: ${esc(o.src || '')}. Trade-level flow (sweeps, blocks, aggressor side) needs an OPRA trade feed, which isn't connected — so the terminal does not label any flow bullish/bearish or opening/closing. GEX assumes dealers long calls / short puts.</div>`, st + ` <span class="mu">${ts(o.summaryT)}</span>`)}
    ${panel('Term structure & skew', term)}</div>
    <div class="cols">${panel('Open interest & model GEX by strike (±25%)', '<canvas id="cvOI"></canvas>')}${panel('Unusual activity (volume > 2× OI)', un)}</div>
    <details class="panel pb"><summary>Options data settings</summary>${cfg}</details>`;
}
function saveOptCfg() { Object.assign(OPTCFG, { provider: $('o_prov').value, key: $('o_key').value.trim(), refresh: Math.max(30, +$('o_ref').value || 300), r: +$('o_r').value, q: +$('o_q').value, commission: +$('o_c').value }); store.set('optcfg', OPTCFG); refreshOptions(true).then(() => renderActive()); }
let HEDGE = null;
function R_hedge() {
  const p = portfolio(); const invDefault = p.pos || S.cfg.maxL || 0;
  const ctl = `<div class="row"><label style="width:160px">Inventory to hedge (shares, ±)<input id="hInv" type="number" step="any" value="${$('hInv')?.value ?? fmt(invDefault, 4).replace(/,/g, '')}"></label><label style="width:120px">Holding period (days)<input id="hDays" type="number" step="any" value="${$('hDays')?.value ?? Math.max(1, S.cfg.hold / 24)}"></label><label style="width:120px">Risk aversion λ<input id="lam" type="number" step="0.1" value="${$('lam')?.value || 0.5}"></label><button class="pri" onclick="calcHedge()">Optimise hedge</button></div>
   <div class="note">Defaults to your current paper inventory (${fmt(p.pos, 4)}); if flat, to your max long inventory so you can plan the hedge in advance. Hedge sized on total inventory in whole 100-share contracts (never over-hedged) — not per fill. American options priced with Barone-Adesi–Whaley (r ${OPTCFG.r}%, q ${OPTCFG.q}%). ${Q.HEDGE_NOTE}</div>`;
  if (!S.opt.chain.length) return panel('Options hedge optimiser', ctl + `<div class="note w">${esc(S.opt.note || 'Options chain not loaded.')} Set it up in the Options Flow tab.</div>`);
  if (!HEDGE) return panel('Options hedge optimiser', ctl + '<div class="note">Press “Optimise hedge”.</div>');
  const H = HEDGE; const show = [H.best, ...H.alternatives]; const n0 = H.unhedged;
  const row = (h, tag) => `<tr${tag ? ' class="hl"' : ''}><td style="text-align:left;white-space:normal">${tag ? '★ ' : ''}${esc(h.name)}${h.tailUnbounded ? ' <span class="dn">(unbounded tail)</span>' : ''}</td><td>${h.nLegs}</td><td>${sgnUsd(-h.premium)}</td><td>${usd(h.fees)}</td><td>${sgnUsd(h.expected)}</td><td>${sgnUsd(h.cvar5)}</td><td>${sgnUsd(h.maxLoss99)}</td><td>${sgnUsd(h.maxProfit99)}</td><td>${sgnUsd(h.gapDown)}</td><td>${h.breakevens.map(b => fmt(b, 0)).join(', ') || '—'}</td><td>${fmt(h.greeks.delta, 3)}</td><td>${fmt(h.greeks.gamma, 6)}</td><td>${usd(h.greeks.theta)}</td><td>${usd(h.greeks.vega)}</td><td>${isFinite(h.efficiency) ? fmt(h.efficiency, 2) : '∞'}</td><td>${fmt(h.score, 0)}</td></tr>`;
  const legs = H.best.legs.length ? tbl(['Side', 'Contract', 'Contracts', 'Shares covered', 'Price / share', 'Cost', 'IV'], H.best.legs.map(l => `<tr><td class="${l.side === 'buy' ? 'up' : 'dn'}">${l.side.toUpperCase()}</td><td>${l.opt.name}</td><td>${fmt(l.qty / 100, 0)}</td><td>${fmt(l.qty, 0)}</td><td>${usd(l.side === 'buy' ? l.opt.ask : l.opt.bid)}</td><td>${usd((l.side === 'buy' ? l.opt.ask : l.opt.bid) * l.qty, 0)}</td><td>${pct(l.opt.iv)}</td></tr>`)) + `<div class="mu">Actual coverage: ${pct(H.best.actualCoverage, 0)} of ${fmt(Math.abs(H.inv), 0)} shares.</div>` : (Math.abs(H.inv) < 100 ? '<div class="note w">Inventory is below one option contract (100 shares) — options cannot hedge it without over-hedging. Reduce via the grid or hold a larger book.</div>' : '<div class="note">Recommendation: NO HEDGE — expected hedge cost exceeds the value of its risk reduction at this λ.</div>');
  const why = H.best.structure === 'none' ? `At λ=${H.lam}, every hedge's cost exceeded λ × its CVaR reduction. ${S.opt.intel?.front && S.opt.intel.rv ? `Front ATM IV ${pct(S.opt.intel.front.atmIv)} vs forecast vol ${pct(S.opt.intel.rv)}.` : ''} Raise λ if you want protection regardless of cost.` :
    `${esc(H.best.name)} gives the highest E + λ·CVaR: it cuts 5% CVaR from ${usd(n0.cvar5)} to ${usd(H.best.cvar5)} for ${usd(H.best.cost)} all-in (efficiency ${fmt(H.best.efficiency, 2)} $ tail-risk saved per $ spent). ${H.best.nLegs > 1 ? 'Short legs finance the protection' + (H.best.structure === '3-leg' ? ' while keeping the structure bounded.' : '.') : ''} Scenario basis: ${H.basis}.`;
  return `${panel('Options hedge optimiser', ctl + `<div class="kpis">${kpi('Inventory', fmt(H.inv, 4))}${kpi('Underlying', fp(H.F))}${kpi('Unhedged E / CVaR5', `${usd(n0.expected)} / ${usd(n0.cvar5)}`)}${kpi('Unhedged gap (−30%)', usd(n0.gapDown))}</div>
    <h4>Recommended: ${esc(H.best.name)}</h4>${legs}<div class="note">${why}</div><div class="row"><button class="ok" onclick="paperExecuteHedge(HEDGE.best)" ${H.best.legs.length ? '' : 'disabled'}>Paper-execute recommended hedge…</button>${H.alternatives.map((a, i) => `<button onclick="paperExecuteHedge(HEDGE.alternatives[${i}])">Paper-execute alt ${i + 1}</button>`).join('')}<span class="mu">Separate approval per hedge; no live orders.</span></div>`)}
   ${panel('Portfolio scenario simulator — payoff at horizon (futures + options)', '<canvas id="cvPay"></canvas><div class="note">Shaded = 80% forecast range. Curves include premium, fees and exit spread; a hedge that protects the downside can still lose from theta / IV crush or a strong upside move.</div>')}
   ${panel('Recommended + alternatives', tbl(['Structure', 'Legs', 'Premium', 'Fees', 'E[P&L]', 'CVaR5', 'Max loss (1–99%)', 'Max profit (1–99%)', 'Gap −30%', 'Breakevens', 'Δ', 'Γ', 'Θ/day', 'Vega/1pt', 'Efficiency', 'Score'], [row(H.best, true), ...H.alternatives.map(a => row(a)), row(n0)]))}
   <details class="panel pb"><summary>All ${H.all.length} evaluated candidates</summary>${tbl(['Structure', 'Legs', 'Premium', 'Fees', 'E[P&L]', 'CVaR5', 'Max loss', 'Max profit', 'Gap −30%', 'Breakevens', 'Δ', 'Γ', 'Θ', 'Vega', 'Eff.', 'Score'], H.all.map(h => row(h)))}</details>`;
}
function calcHedge() { const inv = parseFloat($('hInv').value), d = parseFloat($('hDays').value); if (!S.opt.chain.length) return alert('Options chain not loaded'); if (!(Object.keys(S.fc).length)) return alert('Forecast not ready'); HEDGE = hedgeFor(inv, d); renderActive(); }
function R_pnl() {
  const p = portfolio(), f = p.fut, o = p.op;
  if (!f) return panel('P&L', '<div class="note">Switch engine mode to <b>Paper trading</b> (left panel) to start the live paper book.</div>');
  const rows = [['Futures realised P&L (gross)', f.realizedGross], ['Futures unrealised P&L', f.unrealized], ['Futures fees (maker+taker)', -f.fees], ['Funding', -f.funding], ['Slippage', -f.slippage], ['<b>Net futures P&L</b>', f.net],
    ['Options realised P&L', o.realized], ['Options unrealised P&L (mark)', o.unreal], ['Premium paid / received', null, `${usd(o.premPaid)} / ${usd(o.premRecv)}`], ['Options fees', -o.fees], ['<b>Net options P&L</b>', o.net], ['<b class="ac">COMBINED NET P&L</b>', f.net + o.net],
    ['Total portfolio exposure (notional)', null, usd(p.notional, 0)], ['Net delta (futures + options)', null, fmt(p.netDelta, 4)]];
  const rts = S.paper.ledger.roundTrips.slice(-200).reverse();
  return `<div class="cols">${panel('Combined portfolio P&L', tbl(['Metric', 'Live value'], rows.map(r => `<tr><td>${r[0]}</td><td>${r[2] ?? sgnUsd(r[1])}</td></tr>`)) + '<div class="note">Premium is counted once (in options P&L via entry price); fees are tracked separately; open futures inventory appears only in unrealised P&L, never as round-trip profit.</div>')}
   ${panel('Round-trip analytics', `<div class="kpis">${kpi('Completed RTs', f.roundTrips)}${kpi('Winning / losing', `${f.wins} / ${f.losses}`)}${kpi('Avg RT net', sgnUsd(f.avgRt))}${kpi('Median RT net', sgnUsd(f.medRt))}${kpi('Best / worst', `${usd(f.bestRt)} / ${usd(f.worstRt)}`)}${kpi('Total RT gross', usd(f.rtGross))}${kpi('Total RT fees', usd(f.rtFees))}${kpi('Total RT net', sgnUsd(f.rtNet))}${kpi('Avg holding', (f.avgHoldMs / 6e4).toFixed(1) + ' min')}${kpi('Unmatched inventory', fmt(f.unmatchedQty, 4) + (f.avgEntry ? ' @ ' + fp(f.avgEntry) : ''))}</div>
   <div class="row" style="margin-top:8px"><button class="dng" onclick="if(confirm('Paper-flatten the whole futures position at market (taker)?'))flattenPaper()">Flatten paper position…</button><button onclick="if(confirm('Reset the paper book? All paper fills will be cleared.')){store.set(paperKey(),null);startPaper(false)}">Reset paper book</button><span class="mu">Accounting: ${S.cfg.acct}</span></div>`)}</div>
   ${panel('Round-trip ledger (most recent 200)', tbl(['Side', 'Qty', 'Entry', 'Exit', 'Gross', 'Entry fee', 'Exit fee', 'Funding', 'Slippage', 'Net', 'Held', 'Closed'], rts.map(r => `<tr><td>${r.side}</td><td>${fmt(r.qty, 4)}</td><td>${fp(r.entryPx)}</td><td>${fp(r.exitPx)}</td><td>${sgnUsd(r.gross)}</td><td>${usd(r.entryFee, 4)}</td><td>${usd(r.exitFee, 4)}</td><td>${usd(r.funding, 4)}</td><td>${usd(r.slippage, 4)}</td><td>${sgnUsd(r.net, 4)}</td><td>${(r.holdMs / 6e4).toFixed(1)}m</td><td>${ts(r.exitT)}</td></tr>`)))}
   ${panel('Options positions (paper)', tbl(['Contract', 'Contracts', 'Entry/sh', 'Mark/sh', 'IV', 'Unrealised', ''], o.rows.map((r, i) => `<tr><td>${r.name}</td><td>${fmt(r.qty / 100, 0)}</td><td>${usd(r.entry)}</td><td>${usd(r.mark)}</td><td>${pct(r.iv)}</td><td>${sgnUsd(r.unreal)}</td><td><button onclick="closeOption(${i})">close…</button></td></tr>`)))}`;
}
function R_risk() {
  const p = portfolio(), c = S.cfg; const sc = Q.riskScenarios(p.pf); const of = S.of; const fwd = S.fc[60];
  const lim = [['Max long inventory', fmt(S.paper?.ledger.maxLong || 0, 4), c.maxL > 0 ? c.maxL : 'not set'], ['Max short inventory', fmt(-(S.paper?.ledger.maxShort || 0), 4), c.maxS > 0 ? c.maxS : 'not set'], ['Net delta', fmt(p.netDelta, 4), c.ud > 0 ? c.ud : (c.maxL > 0 ? c.maxL + ' (= max long)' : '—')], ['Gross notional', usd(p.notional, 0), usd(c.cap * c.lev, 0)], ['Margin utilisation', pct(p.util), c.mu + '%'],
    ['Liquidation (approx., isolated)', p.liq ? fp(p.liq) + ` (${pct(Math.abs(p.liq / p.m - 1))} away)` : '—', ''], ['Drawdown from peak', usd(p.eq - (S.peakEq || 0)), usd(-c.dd)], ['Day P&L', usd(p.eq - (S.dayStartEq ?? p.eq)), usd(-c.dloss)],
    ['Funding exposure / day', usd(-p.pos * (p.m || 0) * fundingPerHour() * 24), ''], ['Option Γ / vega / θ', `${fmt(p.op.gamma, 6)} / ${usd(p.op.vega)} / ${usd(p.op.theta)}`, ''],
    ['Nearest option expiry', S.optPos.length ? new Date(Math.min(...S.optPos.map(o => o.expiry))).toISOString().slice(0, 16) : '—', ''], ['Liquidity risk (depth ±0.5%)', of ? usd(of.d50.bid + of.d50.ask, 0) + (of.withdraw < -0.3 ? ' <span class="dn">WITHDRAWING</span>' : '') : '—', ''],
    ['Concentration', `100% ${S.sym}`, ''], ['Correlation / beta risk', `single-name book — market (SPY/QQQ) beta not hedged`, ''], ['US session / gap risk', Q.usSession(), 'RTH'], ['Model uncertainty (1h 90% PI test coverage)', fwd && !fwd.error ? pct(fwd.champion.coverage[0.9], 0) : '—', '90%']];
  return `<div class="cols">${panel('Risk limits & exposures', tbl(['Metric', 'Current', 'Limit'], lim.map(r => `<tr><td style="white-space:normal">${r[0]}</td><td style="white-space:normal">${r[1]}</td><td>${r[2]}</td></tr>`)) + (S.kill.reasons.length ? `<div class="note e"><b>Risk-increasing quotes STOPPED:</b><br>${S.kill.reasons.map(esc).join('<br>')}</div>` : '<div class="note">All risk controls clear.</div>') + '<div class="note">Breaches stop new risk-increasing quotes only. Nothing is liquidated or hedged automatically — those require your explicit action.</div>')}
   ${panel('Scenario-based portfolio valuation (full revaluation of options)', tbl(['Scenario', 'Price', 'Portfolio P&L'], sc.map(s => `<tr><td style="white-space:normal">${s.name}</td><td>${fp(s.S)}</td><td>${sgnUsd(s.pnl)}</td></tr>`)) + '<div class="note">Futures linear, options repriced with Black-76 at shocked spot and IV — not delta-approximated.</div>')}</div>`;
}
function R_intel() {
  const it = intelTable();
  const extCfg = k => { const e = EXT[k]; return `<div class="grid2"><label>JSON endpoint URL<input id="x_${k}_url" value="${esc(e.url || '')}" placeholder="https://…/gai.json"></label><label>Field path (e.g. data.value)<input id="x_${k}_path" value="${esc(e.path || '')}"></label><label>Or manual value<input id="x_${k}_manual" value="${esc(e.manual ?? '')}"></label><label>Higher value is<select id="x_${k}_dir"><option value="1" ${e.bullHigh ? 'selected' : ''}>bullish</option><option value="0" ${!e.bullHigh ? 'selected' : ''}>bearish</option></select></label></div>
    <div class="row" style="margin-top:4px"><button onclick="saveExt('${k}')">Save & poll</button><span class="mu">${e.value != null ? `last ${fmt(e.value, 4)} · ${ago(e.t)}` : 'not connected'}${e.err ? ' · <span class="dn">' + esc(e.err) + '</span>' : ''} · logged ${e.log.length}</span></div>`; };
  return `${panel('Combined intelligence', tbl(['Input', 'Signal', 'Current reading', 'Reliability (out-of-sample)', 'Weight'], it.rows.map(r => `<tr><td>${r.name}</td><td>${r.sig == null ? '—' : sgn(r.sig, 2)}</td><td style="text-align:left;white-space:normal">${r.txt}</td><td style="text-align:left;white-space:normal">${r.rel}</td><td>${r.risk ? 'risk filter' : pct(r.wn, 0)}</td></tr>`)) +
    `<div class="note">Weights are non-zero only for inputs with statistically significant out-of-sample predictive power (|t| > 2 on live-logged IC, or positive Brier skill). Nothing is weighted by assumption. Combined directional signal: <b>${it.comb == null ? 'none validated yet' : sgn(it.comb, 2)}</b>.</div>`)}
   ${S.feed && !S.feed.error ? panel('GAI & MAP', '<div class="note">GAI and MAP now come from the engine — computed with your QuantSignal portal\'s own code (terrain-math.js: first-hour ignition verdicts; dealer-gamma terrain, walls, flip). See the rows above and the Live Ticker page.</div>') : ''}<div class="cols" style="${S.feed && !S.feed.error ? 'display:none' : ''}">${panel('GAI adapter', `<div class="note w">I couldn't inspect GAI's definition — your QuantSignal Terminal requires sign-in. Point this adapter at the GAI output (or type values) and the terminal will log it against forward returns to measure its real predictive value.</div>` + extCfg('GAI'))}${panel('MAP adapter', '<div class="note w">Same for MAP — definition not assumed.</div>' + extCfg('MAP'))}</div>`;
}
function saveExt(k) { const e = EXT[k]; e.url = $(`x_${k}_url`).value.trim(); e.path = $(`x_${k}_path`).value.trim(); e.manual = $(`x_${k}_manual`).value.trim(); e.bullHigh = $(`x_${k}_dir`).value === '1'; store.set('ext_' + k, e); pollExt(k).then(renderActive); }
function R_bt() {
  const b = S.bt; const ctl = `<div class="row"><label style="width:260px">Data<select id="btSrc"><option value="HL4h">Hyperliquid perp 4h — up to 12 months</option><option value="HL1h">Hyperliquid perp 1h — ~7 months</option></select></label><label style="width:170px">Bars<select id="btRth"><option value="0">all hours</option><option value="1">US regular hours only</option></select></label><button class="pri" onclick="runBacktest().then(renderActive)">Run backtest</button><span class="mu">uses your config (qty, limits, fees, step)</span></div>
   <div class="note w">Type: <b>OHLCV simulation</b> — not tick-level, not order-book replay. Intrabar path is assumed adverse (O→L→H→C on up bars); fills require trade-through; take-profits can't fill in the bar they are placed. Options-hedged / 2-leg / 3-leg backtests are <b>not performed</b>: historical option chains aren't connected (needs a historical US options vendor, e.g. ORATS, Cboe DataShop or Polygon). Parameters are fixed a priori; GARCH refits walk-forward using only past bars.</div>`;
  if (!b) return panel('Strategy backtesting', ctl);
  if (b.status !== 'done') return panel('Strategy backtesting', ctl + `<div class="note">${b.status === 'error' ? 'Error: ' + esc(b.msg) : b.status}</div>`);
  const rows = b.res.map(r => `<tr><td style="text-align:left">${r.name}</td><td>${sgnUsd(r.net, 0)}</td><td>${pct(r.annReturn)}</td><td>${fmt(r.sharpe, 2)}</td><td>${fmt(r.sortino, 2)}</td><td>${usd(r.maxDD, 0)}</td><td>${fmt(r.calmar, 2)}</td><td>${r.roundTrips}</td><td>${pct(r.winRate, 0)}</td><td>${usd(r.avgRt)}</td><td>${fmt(r.profitFactor, 2)}</td><td>${fmt(r.turnover, 1)}×</td><td>${usd(r.fees, 0)}</td><td>${usd(r.maxNotional, 0)}</td><td>${usd(r.tail5, 0)}</td><td>${sgnUsd(r.h1.net, 0)} / ${sgnUsd(r.h2.net, 0)}</td></tr>`);
  return `${panel(`Backtest — ${b.label}`, ctl + `<div class="kpis">${kpi('Bars', b.bars)}${kpi('From', new Date(b.from).toISOString().slice(0, 10))}${kpi('To', new Date(b.to).toISOString().slice(0, 10))}${kpi('Underlying move', sgn(b.bh * 100, 1) + '%')}</div>` +
    tbl(['Strategy', 'Net P&L', 'Ann. return', 'Sharpe', 'Sortino', 'Max DD', 'Calmar', 'RTs', 'Win rate', 'Avg RT', 'Profit factor', 'Turnover', 'Fees', 'Worst exposure', 'Tail day (5%)', '1st half / 2nd half'], rows) + '<div class="note">Net P&L is after maker/taker fees, slippage, adverse-selection charge and funding at today\'s rate (historical funding not replayed). Open inventory at the end is marked to market.</div>')}
   ${panel('Equity curves', '<canvas id="cvEq"></canvas>')}`;
}
function R_ml() {
  const rows = []; for (const h of HORIZONS) { const f = S.fc[h.m]; if (!f || f.error) continue; for (const m of f.models) rows.push(`<tr${m === f.champion ? ' class="hl"' : ''}><td>${hName(h.m)}</td><td style="text-align:left">${m === f.champion ? '★ champion — ' : ''}${m.name}</td>${Q.LEVELS.map(L => `<td class="${Math.abs(m.coverage[L] - L) < 0.07 ? '' : 'wa'}">${pct(m.coverage[L], 0)}</td>`).join('')}<td>${fmt(m.pinball * 1e4, 2)}</td><td>${m.nCalib}/${m.nTest}</td><td>${pct(m.sigmaH, 3)}</td></tr>`); }
  const dir = HORIZONS.map(h => S.fc[h.m]).filter(f => f && !f.error).map(f => `<tr><td>${hName(HORIZONS.find(h => S.fc[h.m] === f).m)}</td><td>${fmt(f.brier, 4)}</td><td>${fmt(f.brierClimo, 4)}</td><td>${sgn((1 - f.brier / f.brierClimo) * 100, 1)}%</td></tr>`);
  const g = S.fc[60]?.garch; const of = S.of?.ic;
  return `${panel('Range-model validation (walk-forward, test set never seen in fitting)', tbl(['Horizon', 'Model', ...Q.LEVELS.map(L => `cov ${L * 100}%`), 'Pinball ×1e4', 'n calib/test', 'σ_h now'], rows) + '<div class="note">Champion/challenger: the model with lowest out-of-sample pinball loss is used in production; challengers keep running in shadow on every refresh. Amber = coverage more than 7 pts from nominal. Rolling σ is the naive baseline every model must beat.</div>')}
   <div class="cols">${panel('Directional skill (Brier score vs coin-flip)', tbl(['Horizon', 'Model Brier', 'Climatology', 'Skill'], dir) + '<div class="note">Skill ≤ 0 means directional probabilities add nothing over 50/50 — the terminal then gives them zero weight.</div>')}
   ${panel('Model internals', `<div class="kpis">${kpi('GARCH α', fmt(g?.alpha, 3))}${kpi('GARCH β', fmt(g?.beta, 3))}${kpi('Persistence', fmt(g?.persistence, 3))}${kpi('HMM P(high-vol)', pct(S.hmm?.pHigh, 0))}${kpi('Order-flow IC', of?.ic != null ? fmt(of.ic, 3) : `${of?.n || 0}/30`)}${kpi('Last refit', ago(S.fcT))}</div>
   `)}</div>` + R_mlx();
}
function R_logs() {
  const fills = S.paper ? S.paper.ledger.fills.slice(-300).reverse() : [];
  return `<div class="cols">${panel('Trade journal (paper fills)', tbl(['Time', 'Side', 'Qty', 'Price', 'Fee', 'Liquidity', 'Tag'], fills.map(f => `<tr><td>${ts(f.t)}</td><td class="${f.side === 'buy' ? 'up' : 'dn'}">${f.side}</td><td>${fmt(f.qty, 4)}</td><td>${fp(f.px)}</td><td>${usd(f.fee, 4)}</td><td>${f.liquidity}</td><td>${f.tag}</td></tr>`)))}
   ${panel('Execution & system log', '<div id="log"></div>', '<button onclick="S.logs=[];store.set(\'logs\',[]);renderLogs()">clear</button>')}</div>`;
}
function renderLogs() { const el = $('log'); if (el) el.innerHTML = S.logs.slice(0, 300).map(l => `<span class="${l.lvl === 'err' ? 'dn' : l.lvl === 'warn' ? 'wa' : l.lvl === 'fill' ? 'bl' : 'mu'}">${new Date(l.t).toLocaleTimeString('en-GB')}  ${esc(l.msg)}</span>`).join('\n'); }

/* ---------- render loop ---------- */
const RENDER = { mldip: R_mldip, turns: R_turns, tdips: R_tdips, dips: R_dips, desk: R_desk, auto: R_auto, gridml2: R_gridml2, cycles: R_cycles, gridml: R_gridml, regime: R_regime, learn: R_learn, outlook: R_outlook, gex: R_gex, live: R_live, plan: R_plan, mon: R_mon, cmd: R_cmd, mkt: R_mkt, fc: R_fc, grid: R_grid, rec: R_rec, opt: R_opt, hedge: R_hedge, pnl: R_pnl, risk: R_risk, intel: R_intel, bt: R_bt, ml: R_ml, logs: R_logs };
const STATIC_TABS = new Set(['mldip', 'turns', 'tdips', 'dips', 'desk', 'auto', 'gridml2', 'cycles', 'gridml', 'regime', 'learn', 'outlook', 'hedge', 'intel', 'bt', 'rec', 'grid', 'plan', 'gex']); // re-render less often (have inputs)
let lastStatic = 0;
/* on-screen horizontal scroll control (iPad Safari hides native scrollbars): ◀ slider ▶ under any element wider than its box */
function hbar(el) {
  if (!el) return; let bar = el.nextElementSibling?.classList?.contains('hbar') ? el.nextElementSibling : null;
  const over = el.scrollWidth - el.clientWidth;
  if (over <= 4) { if (bar) bar.remove(); return; }
  if (!bar) { bar = document.createElement('div'); bar.className = 'hbar'; bar.innerHTML = '<button type="button" aria-label="Scroll left">◀</button><input type="range" min="0" max="1000" value="0" aria-label="Scroll sideways"><button type="button" aria-label="Scroll right">▶</button>'; el.after(bar);
    const [l, r] = bar.querySelectorAll('button'), rg = bar.querySelector('input');
    const step = () => Math.max(120, el.clientWidth * 0.7);
    l.onclick = () => el.scrollBy({ left: -step(), behavior: 'smooth' }); r.onclick = () => el.scrollBy({ left: step(), behavior: 'smooth' });
    rg.oninput = () => { el.scrollLeft = (el.scrollWidth - el.clientWidth) * rg.value / 1000; };
    el.addEventListener('scroll', () => { const o = el.scrollWidth - el.clientWidth; rg.value = o > 0 ? Math.round(el.scrollLeft / o * 1000) : 0; }, { passive: true }); }
  const rg = bar.querySelector('input'); rg.value = Math.round(el.scrollLeft / over * 1000);
}
/* auto-update: if a newer build is deployed, reload (or offer to) so the iPad never sits on a cached version */
const BUILD_ID = '__BUILD_ID__';
async function checkUpdate() {
  if (!/^https?:/.test(location.protocol)) return;
  try { const t = await (await fetch(location.pathname + '?v=' + Date.now(), { cache: 'no-store' })).text(); const m = t.match(/const BUILD_ID = '([0-9a-f]{10})'/);
    if (m && m[1] !== BUILD_ID && !$('updBar')) { const ae = document.activeElement, typing = ae && ['INPUT', 'SELECT', 'TEXTAREA'].includes(ae.tagName);
      if (!typing && S.mon?.status === 'off') { location.replace(location.pathname + '?v=' + m[1]); return; }
      const d = document.createElement('div'); d.id = 'updBar'; d.style.cssText = 'position:fixed;bottom:12px;left:50%;transform:translateX(-50%);z-index:99;background:#f0a500;color:#000;padding:10px 16px;border-radius:8px;font-weight:600;cursor:pointer';
      d.textContent = 'New version of MM-Terminal available — tap to update'; d.onclick = () => location.replace(location.pathname + '?v=' + m[1]); document.body.appendChild(d); } } catch { }
}
setTimeout(checkUpdate, 5000); setInterval(checkUpdate, 120000); document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });
function attachHBars() { document.querySelectorAll('.hbar').forEach(b => b.remove()); }
window.addEventListener('resize', () => setTimeout(attachHBars, 50));
function renderActive(force = true) {
  const main = $('main'); if (!S.cfg) return;
  const ae = document.activeElement; if (!force && ae && main.contains(ae) && ['INPUT', 'SELECT'].includes(ae.tagName)) return;
  if (!force && STATIC_TABS.has(ACTIVE) && Date.now() - lastStatic < 5000) return; lastStatic = Date.now();
  const keep = {}; main.querySelectorAll('input[id],select[id]').forEach(el => keep[el.id] = el.value);
  const sy = window.scrollY; let html; try { html = RENDER[ACTIVE](); } catch (e) { html = `<div class="note e">Render error: ${esc(e.message)}</div>`; console.error(e); }
  document.body.classList.toggle('wide', ['outlook', 'cycles', 'gridml', 'gridml2', 'regime', 'learn', 'auto', 'desk', 'dips', 'tdips', 'turns', 'mldip'].includes(ACTIVE));
  main.innerHTML = `<div class="tab on">${html}</div>`; for (const [id, v] of Object.entries(keep)) { const el = $(id); if (el) el.value = v; } window.scrollTo(0, sy);
  if ($('cvPrice')) drawPriceChart('cvPrice', ACTIVE === 'cmd' ? 380 : 320);
  if ($('cvDepth')) drawDepth('cvDepth', 430); if ($('cvHeat')) drawHeat('cvHeat', 430); if ($('cvCum')) drawCumDepth('cvCum', 190);
  if ($('log')) renderLogs();
  attachHBars();
  if ($('cvPay') && HEDGE) { const H = HEDGE; const ser = [{ name: 'Unhedged', col: '#7d8a99', dash: [4, 3], pts: H.best.curve.map(p => [p.S, p.unhedged]) }, { name: '★ ' + H.best.name.split(' · ')[0], col: '#f0a500', w: 2.2, pts: H.best.curve.map(p => [p.S, p.pnl]) }];
    H.alternatives.forEach((a, i) => ser.push({ name: a.name.split(' · ')[0], col: ['#4aa3ff', '#a78bfa', '#1fc27a'][i], pts: a.curve.map(p => [p.S, p.pnl]) }));
    const sp = scenarioPrices(H.F, H.horizonDays).scen.sort((a, b) => a - b); drawLines('cvPay', 340, ser, { band: [Q.quantileSorted(sp, 0.1), Q.quantileSorted(sp, 0.9)], vline: H.F, yfmt: v => usd(v, 0) }); }
  if ($('cvOI') && S.opt.intel) { const st = S.opt.intel.strikes.filter(s => Math.abs(s.K / S.opt.intel.F - 1) < 0.25); const mx = Math.max(...st.map(s => Math.abs(s.gex))) || 1; const mo = Math.max(...st.map(s => s.callOI + s.putOI)) || 1;
    drawLines('cvOI', 300, [{ name: 'Call OI', col: '#1fc27a', pts: st.map(s => [s.K, s.callOI / mo]) }, { name: 'Put OI', col: '#f0545c', pts: st.map(s => [s.K, s.putOI / mo]) }, { name: 'GEX (scaled)', col: '#f0a500', dash: [4, 2], pts: st.map(s => [s.K, s.gex / mx]) }], { vline: S.opt.intel.F, yfmt: v => fmt(v, 2) }); }
  if ($('cvEq') && S.bt?.res) drawLines('cvEq', 320, S.bt.res.map((r, i) => ({ name: r.name.split(' (')[0], col: ['#7d8a99', '#4aa3ff', '#f0a500', '#a78bfa', '#1fc27a'][i], pts: r.equity.filter((p, j) => j % 3 === 0).map(p => [p.t, p.eq]) })), { xfmt: v => new Date(v).toISOString().slice(5, 10), yfmt: v => usd(v, 0) });
}
function renderHeader() {
  const ns = needSizes(); const sw = $('sizeWarn'); if (sw) { sw.style.display = ns ? '' : 'none'; sw.textContent = ns || ''; }
  const k = S.mkt, m = mid(); $('hMark').textContent = fp(k.mark ?? m); $('hBA').textContent = k.bid ? `${fp(k.bid)} / ${fp(k.ask)}` : '—'; $('hSpr').textContent = k.bid ? fmt((k.ask - k.bid) / m * 1e4, 2) + 'bp' : '—';
  $('hAnchor').textContent = fp(S.cfg?.anchor); $('hReg').innerHTML = S.hmm ? `<span class="${S.hmm.regime === 'HIGH-VOL' ? 'dn' : 'up'}">${S.hmm.regime}</span>` : '—';
  $('hFeed').innerHTML = `<span class="pill ${feedClass()}">${feedText()}</span>`;
  $('hMon') && ($('hMon').innerHTML = S.mon.status !== 'off' && S.mon.sym === S.sym ? `<span class="pill ${/EXIT/.test(S.monState?.verdict || '') ? 'stale' : /STOP|REDUCE/.test(S.monState?.verdict || '') ? 'warn' : 'live'}">${S.monState ? S.monState.verdict.split(' —')[0] : 'MONITORING'}</span>` : '<span class="pill off">NOT RUNNING</span>'); $('hSess').innerHTML = `<span class="pill ${Q.usSession() === 'RTH' ? 'live' : 'warn'}">${Q.usSession()}</span>`; $('hMode').innerHTML = S.kill.estop ? '<span class="pill stale">E-STOP</span>' : S.cfg?.mode === 'paper' ? `<span class="pill ${S.kill.reasons.length ? 'warn' : 'live'}">PAPER${S.kill.reasons.length ? ' · LIMITED' : ''}</span>` : '<span class="pill warn">ANALYTICS</span>';
  document.documentElement.style.setProperty('--hh', $('hdr').offsetHeight + 'px');
}

/* ---------- init / symbol switching ---------- */
async function loadUniverse() {
  try { const u = await HL.universe(); u.sort((a, b) => +b.ctx.dayNtlVlm - +a.ctx.dayNtlVlm); S.universe = u; S.scanner = u.slice(0, 25); S.scanT = Date.now();
    const me = u.find(x => x.name === S.sym); if (me && Date.now() - S.mkt.tCtx > 10000) { const c = me.ctx; Object.assign(S.mkt, { mark: +c.markPx, index: +c.oraclePx, funding: +c.funding, fundingIntervalH: 1, oi: +c.openInterest * +c.markPx, vol24: +c.dayNtlVlm, tCtx: Date.now() }); }
    const sel = $('sym'); const cur = S.sym; sel.innerHTML = u.slice(0, 120).map(x => `<option ${x.name === cur ? 'selected' : ''}>${x.name}</option>`).join('');
    if (!u.find(x => x.name === cur)) { S.sym = u[0].name; sel.value = S.sym; }
  } catch (e) { log('Universe load failed: ' + e.message, 'err'); }
}
async function switchSym(sym) {
  HL.stop(); S.sym = sym; store.set('lastSym', sym); S.opt = { status: 'idle', chain: [], intel: null, note: '' }; $('sym').value = sym; Object.assign(S.mkt, { mark: null, last: null, bid: null, ask: null, funding: null, oi: null, vol24: null, tBook: 0, tTrade: 0, src: '' });
  S.book = { bids: [], asks: [] }; S.trades = []; S.feed = null; S.ml = {}; S.plan = null; S.fc = {}; S.sim = null; S.hits = null; S.rec = null; S.mcCache = null; S.stressCache = null; HEDGE = null; OF.reset(); S.candles1m = []; S.candles1h = [];
  const u = (S.universe || []).find(x => x.name === sym);
  { const px = +(u?.ctx.markPx || 0); S.spec = { szDec: u?.szDec ?? 3, lot: Math.pow(10, -(u?.szDec ?? 3)), tick: hlTick(px, u?.szDec ?? 3), maxLev: u?.maxLev ?? 10 }; }
  log(`Switched to ${sym} (Hyperliquid ${venueSym()}) (tick ${S.spec.tick}, lot ${S.spec.lot})`);
  venue().start(venueSym());
  const saved = store.get(`cfg2_${S.exch}_${S.dex}_${sym}`, null);
  await sleep(1500); const m = mid() || +(u?.ctx.markPx || 0);
  if (saved) writeCfg(saved); else { const c = readCfg(); c.anchor = +Q.roundTo(m, S.spec.tick).toFixed(pxd()); writeCfg(c); }
  applyCfg(false);
  await loadCandles(); await runForecast(); refreshOptions(true); renderActive();
  if (S.cfg.mode === 'paper') startPaper(true);
  await loadFeed(); await runML(); await buildPlan(); renderActive();
  runRecommendation().then(() => renderActive(false));
}
function applyCfg(userApproved) {
  const prevMode = S.cfg?.mode; S.cfg = readCfg(); $('cfgMode').textContent = S.cfg.mode === 'paper' ? 'PAPER' : 'ANALYTICS';
  store.set(`cfg2_${S.exch}_${S.dex}_${S.sym}`, S.cfg);
  if (S.cfg.mode === 'paper' && (!S.paper || prevMode !== 'paper')) startPaper(true);
  else if (S.paper && userApproved) { const st = S.paper.strat; const tps = st.counters; st.cfg = { ...st.cfg, ...gridCfg() }; st.ledger.makerFee = S.cfg.maker / 100; st.ledger.takerFee = S.cfg.taker / 100; st.build(); st.counters = tps; st.slots.forEach(s => { if (tps.some(t => t.slot === s.id)) s.armed = false; }); log('Grid modification approved by user and applied to paper grid'); }
  if (S.cfg.mode !== 'paper' && S.paper) { log('Paper quoting paused (analytics mode). Book retained.'); }
  computeHits(); S.mcCache = null; S.stressCache = null;
  if (typeof buildPlan === 'function') buildPlan().then(() => renderActive()).catch(() => {});
}
function init() {
  $('nav').innerHTML = TABS.map(([k, n]) => `<button data-t="${k}" class="${k === ACTIVE ? 'on' : ''}">${n}</button>`).join(''); setTimeout(attachHBars, 0);
  $('nav').onclick = e => { const t = e.target.dataset.t; if (!t) return; ACTIVE = t; [...$('nav').children].forEach(b => b.classList.toggle('on', b.dataset.t === t)); renderActive(); };
  $('sym').onchange = e => switchSym(e.target.value);
  $('applyCfg').onclick = () => { if (S.cfg.mode === 'paper' && S.paper && !confirm('Apply the edited grid to the running paper grid? (Open inventory and take-profits are kept.)')) return; applyCfg(true); renderActive(); };
  $('saveCfg').onclick = () => { store.set(`cfg2_${S.exch}_${S.dex}_${S.sym}`, readCfg()); log('Config saved'); };
  $('c_mode').onchange = () => applyCfg(false);
  $('anchorLive').onclick = () => { const m = mid(); if (m) { $('c_anchor').value = +Q.roundTo(m, S.spec.tick).toFixed(pxd()); } };
  $('estop').onclick = () => { S.kill.estop = !S.kill.estop; $('estop').textContent = S.kill.estop ? '▶ RESUME (E-STOP ACTIVE)' : '■ EMERGENCY STOP'; log(S.kill.estop ? 'EMERGENCY STOP — all paper quoting halted, no new orders, positions untouched' : 'Emergency stop released by user', 'warn'); };
  S.cfg = readCfg();
  setInterval(renderHeader, 300);
  setInterval(() => { S.of = computeOrderFlow(); checkKill(); paperFunding(); renderActive(false); }, 1000);
  setInterval(async () => { const v = venue(); if (!v.sock?.up || Date.now() - S.mkt.tBook > 3000) { try { await v.restPoll(venueSym()); } catch (e) { } } }, 2000); // REST fallback
  setInterval(async () => { if (Date.now() - S.tCandles > 5 * 6e4) { await loadCandles(); await runForecast(); } }, 30000);
  setInterval(() => { if (S.sim) computeHits(); }, 15000);
  setInterval(() => runRecommendation(), 60000);
  setInterval(async () => { await loadFeed(); await buildPlan(); }, 60000);
  setInterval(() => { monitorTick(); if (ACTIVE === 'mon' || ACTIVE === 'live') renderActive(false); }, 5000);
  setInterval(() => loadBoard().then(() => { if (ACTIVE === 'gex') renderActive(false); }), 30000); loadBoard(true).then(() => renderActive());
  setInterval(() => runML().then(buildPlan), 15 * 60000);
  setInterval(() => refreshOptions(false), 30000);
  setInterval(() => { pollExt('GAI'); pollExt('MAP'); }, 60000);
  setInterval(loadUniverse, 120000);
  loadUniverse().then(() => switchSym(S.sym));
}
window.addEventListener('load', init);
