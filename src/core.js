/* ===================================================================
   MM-CORE  —  quant engine for the Market-Making & Hedging Terminal
   Pure functions / classes, no DOM. Unit-tested in node (test/core.test.js).
   =================================================================== */
(function (root) {
'use strict';
const Q = {};

/* ---------------- basic stats ---------------- */
Q.sum = a => { let s = 0; for (const x of a) s += x; return s; };
Q.mean = a => a.length ? Q.sum(a) / a.length : NaN;
Q.variance = a => { const m = Q.mean(a); let s = 0; for (const x of a) s += (x - m) ** 2; return a.length > 1 ? s / (a.length - 1) : NaN; };
Q.std = a => Math.sqrt(Q.variance(a));
Q.quantileSorted = (s, p) => {
  if (!s.length) return NaN;
  const h = (s.length - 1) * p, lo = Math.floor(h), hi = Math.ceil(h);
  return s[lo] + (s[hi] - s[lo]) * (h - lo);
};
Q.quantile = (a, p) => Q.quantileSorted([...a].sort((x, y) => x - y), p);
Q.logReturns = c => { const r = []; for (let i = 1; i < c.length; i++) r.push(Math.log(c[i] / c[i - 1])); return r; };
Q.clamp = (x, a, b) => Math.max(a, Math.min(b, x));
Q.roundTo = (x, step) => step > 0 ? Math.round(x / step) * step : x;
Q.floorTo = (x, step) => step > 0 ? Math.floor(x / step + 1e-9) * step : x;
Q.spearman = (x, y) => {
  const rank = a => { const idx = a.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]); const r = new Array(a.length); idx.forEach((p, k) => r[p[1]] = k); return r; };
  const rx = rank(x), ry = rank(y), mx = Q.mean(rx), my = Q.mean(ry);
  let n = 0, dx = 0, dy = 0;
  for (let i = 0; i < x.length; i++) { n += (rx[i] - mx) * (ry[i] - my); dx += (rx[i] - mx) ** 2; dy += (ry[i] - my) ** 2; }
  return dx && dy ? n / Math.sqrt(dx * dy) : 0;
};
Q.normCdf = x => { // Abramowitz-Stegun 7.1.26 via erf
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
};
Q.normPdf = x => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
Q.rng = seed => { let a = seed >>> 0 || 1; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; };

/* ---------------- optimiser ---------------- */
Q.nelderMead = (f, x0, { iters = 300, step = 0.5, tol = 1e-9 } = {}) => {
  const n = x0.length;
  let pts = [x0.slice()];
  for (let i = 0; i < n; i++) { const p = x0.slice(); p[i] += step; pts.push(p); }
  let vals = pts.map(f);
  for (let it = 0; it < iters; it++) {
    const ord = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]);
    pts = ord.map(i => pts[i]); vals = ord.map(i => vals[i]);
    if (Math.abs(vals[n] - vals[0]) < tol) break;
    const c = new Array(n).fill(0);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[j] += pts[i][j] / n;
    const lerp = (a, b, t) => a.map((v, j) => v + t * (b[j] - v));
    const xr = lerp(c, pts[n], -1), fr = f(xr);
    if (fr < vals[0]) { const xe = lerp(c, pts[n], -2), fe = f(xe); if (fe < fr) { pts[n] = xe; vals[n] = fe; } else { pts[n] = xr; vals[n] = fr; } }
    else if (fr < vals[n - 1]) { pts[n] = xr; vals[n] = fr; }
    else { const xc = lerp(c, pts[n], 0.5), fc = f(xc);
      if (fc < vals[n]) { pts[n] = xc; vals[n] = fc; }
      else for (let i = 1; i <= n; i++) { pts[i] = lerp(pts[0], pts[i], 0.5); vals[i] = f(pts[i]); } }
  }
  return { x: pts[0], f: vals[0] };
};

/* ---------------- volatility models ---------------- */
// GARCH(1,1) with variance targeting, Gaussian QMLE. r = log returns (raw units).
Q.fitGarch = r => {
  const VL = Q.variance(r), n = r.length;
  const unpack = x => { const e1 = Math.exp(x[0]), e2 = Math.exp(x[1]), d = 1 + e1 + e2; return { alpha: e1 / d, beta: e2 / d }; };
  const nll = x => {
    const { alpha, beta } = unpack(x); const omega = VL * (1 - alpha - beta);
    let v = VL, ll = 0;
    for (let i = 0; i < n; i++) { ll += Math.log(v) + r[i] * r[i] / v; v = omega + alpha * r[i] * r[i] + beta * v; }
    return ll;
  };
  const opt = Q.nelderMead(nll, [Math.log(0.08 / 0.04), Math.log(0.88 / 0.04)], { iters: 400 });
  const { alpha, beta } = unpack(opt.x);
  return Q.garchModel({ omega: VL * (1 - alpha - beta), alpha, beta, VL });
};
Q.garchModel = p => ({ type: 'GARCH(1,1)', ...p, persistence: p.alpha + p.beta,
  filter(r) { // returns conditional variance for each r[i] (known before r[i]) and next-step var
    const v = new Float64Array(r.length + 1); v[0] = p.VL;
    for (let i = 0; i < r.length; i++) v[i + 1] = p.omega + p.alpha * r[i] * r[i] + p.beta * v[i];
    return v;
  },
  horizonVar(vNext, k) { // sum of 1..k step variance forecasts
    const ab = p.alpha + p.beta; let s = 0, d = vNext - p.VL, f = 1;
    for (let i = 0; i < k; i++) { s += p.VL + f * d; f *= ab; }
    return s;
  }
});
Q.ewmaModel = (lambda = 0.97, VL0) => ({ type: `EWMA(λ=${lambda})`, lambda,
  filter(r) { const v = new Float64Array(r.length + 1); v[0] = VL0 ?? Q.variance(r.slice(0, 200));
    for (let i = 0; i < r.length; i++) v[i + 1] = lambda * v[i] + (1 - lambda) * r[i] * r[i]; return v; },
  horizonVar(vNext, k) { return vNext * k; }
});
Q.harModel = (rTrain, k) => {
  const L = [1, k, 5 * k], lagRV = (r, t, w) => { let s2 = 0; for (let i = Math.max(0, t - w); i < t; i++) s2 += r[i] * r[i]; return s2 / Math.max(1, Math.min(w, t)); };
  const X = [], y = []; for (let t = 5 * k; t + k <= rTrain.length; t += Math.max(1, Math.floor(k / 2))) { let f = 0; for (let i = t; i < t + k; i++) f += rTrain[i] * rTrain[i];
    X.push([1, ...L.map(w => Math.log(lagRV(rTrain, t, w) + 1e-14))]); y.push(Math.log(f / k + 1e-14)); }
  // OLS via normal equations (4×4)
  const n = 4, A = Array.from({ length: n }, () => new Array(n).fill(0)), bv = new Array(n).fill(0);
  X.forEach((x, i) => { for (let a = 0; a < n; a++) { bv[a] += x[a] * y[i]; for (let c = 0; c < n; c++) A[a][c] += x[a] * x[c]; } });
  for (let a = 0; a < n; a++) A[a][a] += 1e-6;
  for (let c = 0; c < n; c++) { let piv = c; for (let r2 = c + 1; r2 < n; r2++) if (Math.abs(A[r2][c]) > Math.abs(A[piv][c])) piv = r2; [A[c], A[piv]] = [A[piv], A[c]]; [bv[c], bv[piv]] = [bv[piv], bv[c]];
    for (let r2 = 0; r2 < n; r2++) if (r2 !== c) { const f = A[r2][c] / A[c][c]; for (let c2 = c; c2 < n; c2++) A[r2][c2] -= f * A[c][c2]; bv[r2] -= f * bv[c]; } }
  const beta = bv.map((v, i) => v / A[i][i]); const res = X.map((x, i) => y[i] - x.reduce((a, v, j) => a + v * beta[j], 0)); const bias = Math.exp(Q.variance(res) / 2); // log-normal bias correction
  return { type: 'HAR-RV', beta,
    filter(r) { const v = new Float64Array(r.length + 1); for (let t = 0; t <= r.length; t++) { if (t < 2) { v[t] = Q.variance(rTrain); continue; } const x = [1, ...L.map(w => Math.log(lagRV(r, t, w) + 1e-14))]; v[t] = Math.exp(x.reduce((a, val, j) => a + val * beta[j], 0)) * bias; } return v; },
    horizonVar(vNext, kk) { return vNext * kk; } };
};
Q.rollingModel = (win = 240) => ({ type: `Rolling σ (${win})  [baseline]`, win,
  filter(r) { const v = new Float64Array(r.length + 1); let s = 0, q = [];
    v[0] = Q.variance(r.slice(0, Math.min(win, r.length)));
    for (let i = 0; i < r.length; i++) { q.push(r[i] * r[i]); s += r[i] * r[i]; if (q.length > win) s -= q.shift(); v[i + 1] = s / q.length; }
    return v; },
  horizonVar(vNext, k) { return vNext * k; }
});

/* 2-state Gaussian HMM (zero mean, different variances) — regime detection */
Q.fitHMM2 = (r, iters = 30) => {
  const n = r.length; const v = Q.variance(r);
  let s2 = [v * 0.4, v * 2.5], P = [[0.98, 0.02], [0.05, 0.95]], pi = [0.7, 0.3];
  const dens = (x, k) => Math.exp(-x * x / (2 * s2[k])) / Math.sqrt(2 * Math.PI * s2[k]) + 1e-300;
  let alpha, gamma;
  for (let it = 0; it < iters; it++) {
    alpha = new Array(n); const c = new Array(n);
    let a0 = [pi[0] * dens(r[0], 0), pi[1] * dens(r[0], 1)]; c[0] = a0[0] + a0[1]; alpha[0] = [a0[0] / c[0], a0[1] / c[0]];
    for (let t = 1; t < n; t++) {
      const a = [0, 1].map(j => (alpha[t - 1][0] * P[0][j] + alpha[t - 1][1] * P[1][j]) * dens(r[t], j));
      c[t] = a[0] + a[1]; alpha[t] = [a[0] / c[t], a[1] / c[t]];
    }
    const beta = new Array(n); beta[n - 1] = [1, 1];
    for (let t = n - 2; t >= 0; t--) beta[t] = [0, 1].map(i => (P[i][0] * dens(r[t + 1], 0) * beta[t + 1][0] + P[i][1] * dens(r[t + 1], 1) * beta[t + 1][1]) / c[t + 1]);
    gamma = alpha.map((a, t) => { const g0 = a[0] * beta[t][0], g1 = a[1] * beta[t][1], s = g0 + g1; return [g0 / s, g1 / s]; });
    const xi = [[0, 0], [0, 0]];
    for (let t = 0; t < n - 1; t++) for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++)
      xi[i][j] += alpha[t][i] * P[i][j] * dens(r[t + 1], j) * beta[t + 1][j] / c[t + 1];
    for (let i = 0; i < 2; i++) { const s = xi[i][0] + xi[i][1]; P[i] = [xi[i][0] / s, xi[i][1] / s]; }
    for (let k = 0; k < 2; k++) { let num = 0, den = 0; for (let t = 0; t < n; t++) { num += gamma[t][k] * r[t] * r[t]; den += gamma[t][k]; } s2[k] = Math.max(num / den, 1e-14); }
    pi = gamma[0];
  }
  const hi = s2[1] > s2[0] ? 1 : 0;
  // filtered (not smoothed) probability of high-vol state at the last bar — no look-ahead
  return { sigmaLow: Math.sqrt(s2[1 - hi]), sigmaHigh: Math.sqrt(s2[hi]), pHigh: alpha[n - 1][hi],
    stayHigh: P[hi][hi], stayLow: P[1 - hi][1 - hi],
    regime: alpha[n - 1][hi] > 0.5 ? 'HIGH-VOL' : 'LOW-VOL' };
};

/* ---------------- calibrated range forecasting ----------------
   Walk-forward: models fitted on TRAIN only; conformal quantiles of normalised
   k-step returns taken from CALIB; coverage/pinball reported on TEST (never seen). */
Q.LEVELS = [0.5, 0.7, 0.8, 0.9, 0.95];
Q.pinball = (y, q, p) => (y >= q ? p * (y - q) : (1 - p) * (q - y));
Q.forecastHorizon = (closes, k, opts = {}) => {
  const r = Q.logReturns(closes); const n = r.length;
  const nTr = Math.floor(n * (opts.train ?? 0.5)), nCal = Math.floor(n * (opts.calib ?? 0.25));
  if (n - nTr - nCal < k * 6 || nTr < 200) return { error: `insufficient history (${n} returns for k=${k})` };
  const garch = Q.fitGarch(r.slice(0, nTr));
  const models = [garch, Q.ewmaModel(0.97, Q.variance(r.slice(0, nTr))), Q.rollingModel(Math.min(240, Math.floor(nTr / 2))), Q.harModel(r.slice(0, nTr), k)];
  const stride = Math.max(1, Math.floor(k / 3));
  const pq = []; Q.LEVELS.forEach(L => pq.push((1 - L) / 2, 1 - (1 - L) / 2)); pq.push(0.5);
  const res = models.map(m => {
    const v = m.filter(r); const zc = [], zt = [], st = [];
    for (let t = nTr; t + k <= n; t += stride) {
      const hv = m.horizonVar(v[t], k), R = Math.log(closes[t + k] / closes[t]), z = R / Math.sqrt(hv);
      if (t + k <= nTr + nCal) zc.push(z); else if (t >= nTr + nCal) { zt.push(z); st.push(Math.sqrt(hv)); }
    }
    const zs = [...zc].sort((a, b) => a - b);
    const qz = Object.fromEntries(pq.map(p => [p, Q.quantileSorted(zs, p)]));
    const cov = {}; Q.LEVELS.forEach(L => { const lo = qz[(1 - L) / 2], hi = qz[1 - (1 - L) / 2];
      cov[L] = zt.filter(z => z >= lo && z <= hi).length / zt.length; });
    let pl = 0; zt.forEach((z, i) => { for (const p of pq) pl += Q.pinball(z * st[i], qz[p] * st[i], p); });
    pl /= (zt.length * pq.length);
    const vNow = v[n]; const sigH = Math.sqrt(m.horizonVar(vNow, k));
    return { model: m, name: m.type, qz, zsorted: zs, coverage: cov, pinball: pl, nCalib: zc.length, nTest: zt.length, sigmaH: sigH, zStd: Q.std(zc) };
  });
  const champ = res.reduce((a, b) => (b.pinball < a.pinball ? b : a));
  const base = res.find(x => x.name.includes('baseline'));
  // directional probabilities: band = ±0.5 σ_h around anchor
  const zs = []; { const v = champ.model.filter(r); for (let t = nTr; t + k <= nTr + nCal; t += stride) zs.push(Math.log(closes[t + k] / closes[t]) / Math.sqrt(champ.model.horizonVar(v[t], k))); }
  const band = 0.5;
  const pUp = zs.filter(z => z > band).length / zs.length, pDn = zs.filter(z => z < -band).length / zs.length;
  // Brier of P(up) vs realised on TEST against climatology 0.5
  const pUp0 = zs.filter(z => z > 0).length / zs.length;
  let brier = 0, brier0 = 0, nb = 0; { const v = champ.model.filter(r);
    for (let t = nTr + nCal; t + k <= n; t += stride) { const y = closes[t + k] > closes[t] ? 1 : 0; brier += (pUp0 - y) ** 2; brier0 += (0.5 - y) ** 2; nb++; } }
  return { k, models: res, champion: champ, baseline: base, garch,
    pUp, pDown: pDn, pSide: 1 - pUp - pDn, band, brier: brier / nb, brierClimo: brier0 / nb,
    stdResid: (() => { const v = garch.filter(r.slice(0, nTr)); const z = []; for (let i = 0; i < nTr; i++) z.push(r[i] / Math.sqrt(v[i])); const m = Q.mean(z); return z.map(x => x - m); })(),
    vNextGarch: garch.filter(r)[n] };
};
Q.intervalsFromAnchor = (fc, anchor, ref) => { // ref = current price the forecast is conditioned on
  const c = fc.champion; const out = { center: ref * Math.exp(c.qz[0.5] * c.sigmaH), sigmaH: c.sigmaH, levels: {} };
  Q.LEVELS.forEach(L => { out.levels[L] = { lo: ref * Math.exp(c.qz[(1 - L) / 2] * c.sigmaH), hi: ref * Math.exp(c.qz[1 - (1 - L) / 2] * c.sigmaH), testCoverage: c.coverage[L] }; });
  out.upsideFromAnchor = out.levels[0.8].hi - anchor; out.downsideFromAnchor = anchor - out.levels[0.8].lo;
  return out;
};

/* Monte-Carlo paths (filtered historical simulation, GARCH dynamics, zero drift) */
Q.simulatePaths = ({ S0, garch, vNext, resid, steps, nPaths, seed = 7, scale = 1, volMult = 1, maxVar = Infinity }) => {
  const rnd = Q.rng(seed); const out = new Float64Array(nPaths * steps); const R = resid.length;
  for (let p = 0; p < nPaths; p++) {
    let v = vNext * volMult * volMult, lp = Math.log(S0); const vCap = Math.max(v, (garch.omega * volMult * volMult) / Math.max(1e-6, 1 - Math.min(0.999, garch.alpha + garch.beta))) * 16; // variance ceiling = 4× long-run σ
    const vc = Math.min(vCap, maxVar * volMult * volMult); v = Math.min(v, vc);
    for (let s = 0; s < steps; s++) {
      const e = Math.max(-6, Math.min(6, resid[(rnd() * R) | 0] * scale)); const x = Math.sqrt(v) * e;
      lp += x - 0.5 * v; out[p * steps + s] = Math.exp(lp);
      v = Math.min(vc, garch.omega * volMult * volMult + garch.alpha * x * x + garch.beta * v);
    }
  }
  return { paths: out, steps, nPaths, S0 };
};
Q.levelHitStats = (sim, levels, checkpoints) => { // levels: [{price}] ; checkpoints: step indices
  const { paths, steps, nPaths, S0 } = sim;
  return levels.map(L => {
    const below = L.price < S0; const hits = checkpoints.map(() => 0); const times = [];
    for (let p = 0; p < nPaths; p++) {
      let first = -1;
      for (let s = 0; s < steps; s++) { const x = paths[p * steps + s]; if (below ? x <= L.price : x >= L.price) { first = s; break; } }
      if (first >= 0) { times.push(first + 1); checkpoints.forEach((c, i) => { if (first < c) hits[i]++; }); }
    }
    times.sort((a, b) => a - b);
    return { price: L.price, pHit: hits.map(h => h / nPaths), medianStepsToHit: times.length ? Q.quantileSorted(times, 0.5) : null, pEver: times.length / nPaths };
  });
};

/* ---------------- futures position ledger (FIFO / LIFO round-trip matching) ---------------- */
class Ledger {
  constructor({ method = 'FIFO', makerFee = 0.00015, takerFee = 0.00045 } = {}) {
    Object.assign(this, { method, makerFee, takerFee });
    this.lots = []; this.position = 0; this.realizedGross = 0; this.fees = 0; this.funding = 0; this.slippage = 0;
    this.fundIdx = 0; this.roundTrips = []; this.fills = []; this.maxLong = 0; this.maxShort = 0; this.volume = 0;
  }
  fill(side, qty, px, t, { liquidity = 'maker', slipBp = 0, tag = '' } = {}) {
    if (!(qty > 0)) return;
    const sign = side === 'buy' ? 1 : -1;
    const feeRate = liquidity === 'maker' ? this.makerFee : this.takerFee;
    const feePU = px * feeRate, slipPU = px * slipBp / 1e4;
    this.fees += feePU * qty; this.slippage += slipPU * qty; this.volume += qty * px;
    this.fills.push({ t, side, qty, px, fee: feePU * qty, slip: slipPU * qty, liquidity, tag });
    let rem = qty;
    while (rem > 1e-12 && this.lots.length) {
      const i = this.method === 'LIFO' ? this.lots.length - 1 : 0; const lot = this.lots[i];
      if (lot.sign === sign) break;
      const m = Math.min(lot.qty, rem);
      const gross = (px - lot.px) * m * lot.sign;
      const fund = m * (this.fundIdx - lot.fundIdx) * lot.sign;
      const entryFee = lot.feePU * m, exitFee = feePU * m, slip = (lot.slipPU + slipPU) * m;
      this.roundTrips.push({ side: lot.sign > 0 ? 'LONG' : 'SHORT', qty: m, entryPx: lot.px, exitPx: px, entryT: lot.t, exitT: t,
        gross, entryFee, exitFee, funding: fund, slippage: slip, net: gross - entryFee - exitFee - fund - slip, holdMs: t - lot.t });
      this.realizedGross += gross; lot.qty -= m; rem -= m;
      if (lot.qty <= 1e-12) this.lots.splice(i, 1);
    }
    if (rem > 1e-12) this.lots.push({ sign, qty: rem, px, t, fundIdx: this.fundIdx, feePU, slipPU });
    this.position += sign * qty;
    if (Math.abs(this.position) < 1e-12) this.position = 0;
    this.maxLong = Math.max(this.maxLong, this.position); this.maxShort = Math.min(this.maxShort, this.position);
  }
  applyFunding(rate, mark) { // positive rate: longs pay shorts
    const pay = this.position * rate * mark; this.funding += pay; this.fundIdx += rate * mark; return pay;
  }
  avgEntry() { const q = Q.sum(this.lots.map(l => l.qty)); return q ? Q.sum(this.lots.map(l => l.qty * l.px)) / q : null; }
  unrealized(mark) { return Q.sum(this.lots.map(l => l.sign * l.qty * (mark - l.px))); }
  summary(mark) {
    const rts = this.roundTrips, nets = rts.map(r => r.net).sort((a, b) => a - b);
    const unreal = mark != null ? this.unrealized(mark) : 0;
    return {
      position: this.position, avgEntry: this.avgEntry(), realizedGross: this.realizedGross, unrealized: unreal,
      fees: this.fees, funding: this.funding, slippage: this.slippage,
      net: this.realizedGross + unreal - this.fees - this.funding - this.slippage,
      roundTrips: rts.length, wins: rts.filter(r => r.net > 0).length, losses: rts.filter(r => r.net <= 0).length,
      rtNet: Q.sum(nets), rtGross: Q.sum(rts.map(r => r.gross)), rtFees: Q.sum(rts.map(r => r.entryFee + r.exitFee)),
      avgRt: nets.length ? Q.mean(nets) : 0, medRt: nets.length ? Q.quantileSorted(nets, 0.5) : 0,
      bestRt: nets.length ? nets[nets.length - 1] : 0, worstRt: nets.length ? nets[0] : 0,
      avgHoldMs: rts.length ? Q.mean(rts.map(r => r.holdMs)) : 0,
      unmatchedQty: Q.sum(this.lots.map(l => l.qty)), maxLong: this.maxLong, maxShort: this.maxShort, volume: this.volume
    };
  }
}
Q.Ledger = Ledger;

/* ---------------- grid market-making strategy ----------------
   Static ladder around an anchor. Bid slot fills -> take-profit ask at fill*(1+target);
   when that fills the slot re-arms. Mirror for asks. Inventory-aware skew & limits. */
class GridStrategy {
  constructor(cfg, ledger) { this.cfg = { ...GridStrategy.defaults, ...cfg }; this.ledger = ledger; this.counters = []; this.blockedReason = null; this.riskOff = false; this.build(); }
  static get defaults() { return { anchor: 100, bidOffsetPct: 0.2, askOffsetPct: 0.2, stepPct: 0.2, nBid: 6, nAsk: 6, qtyBid: 1, qtyAsk: 1,
    qtyGrowth: 1, targetPct: 0.3, maxLong: 6, maxShort: 6, skew: 0.5, tick: 0.01, lot: 0.001, throughTicks: 1, slipBp: 0, advSelBp: 0, allowShort: true }; }
  build() {
    const c = this.cfg; this.slots = [];
    const lq = (list, base, i) => Q.roundTo(list && list[i] != null && isFinite(list[i]) ? list[i] : (base || 0) * c.qtyGrowth ** i, c.lot);
    for (let i = 0; i < c.nBid; i++) this.slots.push({ id: 'B' + i, side: 'buy', price: Q.roundTo(c.anchor * (1 - (c.bidOffsetPct + i * c.stepPct) / 100), c.tick), qty: lq(c.qtyListBid, c.qtyBid, i), armed: true, level: i + 1 });
    for (let i = 0; i < c.nAsk; i++) this.slots.push({ id: 'A' + i, side: 'sell', price: Q.roundTo(c.anchor * (1 + (c.askOffsetPct + i * c.stepPct) / 100), c.tick), qty: lq(c.qtyListAsk, c.qtyAsk, i), armed: true, level: i + 1 });
  }
  invRatio() { const p = this.ledger.position, c = this.cfg; return p >= 0 ? p / Math.max(c.maxLong, 1e-12) : p / Math.max(c.maxShort, 1e-12); }
  skewShift() { return this.cfg.skew * Q.clamp(this.invRatio(), -1, 1) * this.cfg.stepPct / 100 * this.cfg.anchor; }
  /* live working orders after skew, size taper and limits */
  workingOrders() {
    const c = this.cfg, pos = this.ledger.position, ir = Q.clamp(this.invRatio(), -1, 1), sh = this.skewShift();
    const out = []; this.blockedReason = null;
    let longRoom = c.maxLong - pos, shortRoom = c.maxShort + pos; // remaining capacity
    for (const s of this.slots) {
      if (!s.armed) continue;
      const accumulating = (s.side === 'buy' && pos >= 0) || (s.side === 'sell' && pos <= 0);
      let qty = s.qty;
      if (s.side === 'buy' && ir > 0) qty *= (1 - c.skew * ir);
      if (s.side === 'sell' && ir < 0) qty *= (1 + c.skew * ir);
      qty = Q.floorTo(qty, c.lot);
      if (qty <= 0 && accumulating) { this.blockedReason = s.side === 'buy' ? 'max long inventory' : 'max short inventory'; continue; }
      if (this.riskOff && accumulating) { this.blockedReason = this.riskOffReason || 'risk-off'; continue; }
      if (s.side === 'buy') { if (qty > longRoom + 1e-12) { qty = Q.floorTo(Math.max(0, longRoom), c.lot); if (qty <= 0) { this.blockedReason = 'max long inventory'; continue; } } longRoom -= qty; }
      else { if (!c.allowShort && pos - qty < -1e-12) continue; if (qty > shortRoom + 1e-12) { qty = Q.floorTo(Math.max(0, shortRoom), c.lot); if (qty <= 0) { this.blockedReason = 'max short inventory'; continue; } } shortRoom -= qty; }
      if (qty <= 0) continue;
      out.push({ ref: s, kind: 'grid', side: s.side, price: Q.roundTo(s.price - sh, c.tick), qty, level: s.level, id: s.id });
    }
    for (const o of this.counters) out.push({ ref: o, kind: 'tp', side: o.side, price: o.price, qty: o.qty, level: o.level, id: o.slot + '-TP' });
    return out;
  }
  /* price moves from p0 to p1 (a trade print or a bar segment). Returns fills. */
  onMove(p0, p1, t) {
    if (p1 === p0) return [];
    const c = this.cfg, thr = c.throughTicks * c.tick, down = p1 < p0;
    const orders = this.workingOrders().filter(o => down ? (o.side === 'buy' && o.price < p0 + 1e-9 && p1 <= o.price - thr) : (o.side === 'sell' && o.price > p0 - 1e-9 && p1 >= o.price + thr));
    orders.sort((a, b) => down ? b.price - a.price : a.price - b.price);
    const fills = []; const newCounters = [];
    for (const o of orders) {
      // re-check inventory capacity at time of fill for grid (risk-increasing) orders
      const pos = this.ledger.position;
      if (o.kind === 'grid') {
        if (o.side === 'buy' && pos + o.qty > c.maxLong + 1e-9) continue;
        if (o.side === 'sell' && -(pos - o.qty) > c.maxShort + 1e-9) continue;
      }
      this.ledger.fill(o.side, o.qty, o.price, t, { liquidity: 'maker', slipBp: c.slipBp + c.advSelBp, tag: o.id });
      fills.push({ ...o, t });
      if (o.kind === 'grid') {
        o.ref.armed = false;
        const tp = o.side === 'buy' ? o.price * (1 + c.targetPct / 100) : o.price * (1 - c.targetPct / 100);
        newCounters.push({ side: o.side === 'buy' ? 'sell' : 'buy', price: Q.roundTo(tp, c.tick), qty: o.qty, slot: o.ref.id, level: o.level, entry: o.price });
      } else {
        this.counters = this.counters.filter(x => x !== o.ref);
        const slot = this.slots.find(s => s.id === o.ref.slot); if (slot) slot.armed = true;
      }
    }
    this.counters.push(...newCounters); // created this segment -> can only fill on a later segment
    return fills;
  }
  /* run over OHLC bar with conservative intrabar path */
  onBar(bar, prevClose) {
    const { o, h, l, c, t } = bar; const pts = c >= o ? [o, l, h, c] : [o, h, l, c];
    let last = prevClose ?? o, fills = [];
    for (const p of pts) { fills = fills.concat(this.onMove(last, p, t)); last = p; }
    return fills;
  }
  recenter(anchor) { // keep take-profits, rebuild ladder around new anchor
    this.cfg.anchor = anchor; const armed = new Set(this.counters.map(x => x.slot)); this.build();
    this.slots.forEach(s => { if (armed.has(s.id)) s.armed = false; });
  }
}
Q.GridStrategy = GridStrategy;

/* static ladder table (pre-execution simulator): cumulative inventory if price walks to each level */
Q.ladderTable = (cfg, opts = {}) => {
  const g = new GridStrategy(cfg, new Ledger({ makerFee: opts.makerFee ?? 0, takerFee: opts.takerFee ?? 0 }));
  const rows = []; let cq = 0, cost = 0;
  const bids = g.slots.filter(s => s.side === 'buy').sort((a, b) => b.price - a.price);
  bids.forEach(s => { const q = Math.min(s.qty, Math.max(0, cfg.maxLong - cq)); cq += q; cost += q * s.price;
    const avg = cq ? cost / cq : 0; const fee = q * s.price * (opts.makerFee ?? 0);
    rows.push({ level: s.level, side: 'BID', price: s.price, qty: q, cumQty: cq, avgEntry: avg,
      exitAtAnchor: cq * (cfg.anchor - avg) - cost * (opts.makerFee ?? 0) * 2, tpProfit: q * s.price * (cfg.targetPct / 100) - 2 * fee }); });
  let sq = 0, proceeds = 0;
  const asks = g.slots.filter(s => s.side === 'sell').sort((a, b) => a.price - b.price);
  const askCap = cfg.allowShort === false ? Math.max(0, cfg.initialQty || 0) + Math.max(0, cfg.maxShort || 0) : cfg.maxShort; // long-only: asks distribute the initial inventory
  asks.forEach(s => { const q = Math.min(s.qty, Math.max(0, askCap - sq)); sq += q; proceeds += q * s.price;
    const avg = sq ? proceeds / sq : 0; const fee = q * s.price * (opts.makerFee ?? 0);
    rows.push({ level: s.level, side: 'ASK', price: s.price, qty: q, cumQty: -sq, avgEntry: avg,
      exitAtAnchor: sq * (avg - cfg.anchor) - proceeds * (opts.makerFee ?? 0) * 2, tpProfit: q * s.price * (cfg.targetPct / 100) - 2 * fee }); });
  return { rows, maxLongQty: cq, maxShortQty: sq, maxLongNotional: cost, maxShortNotional: proceeds,
    lowestBid: bids.length ? bids[bids.length - 1].price : null, highestAsk: asks.length ? asks[asks.length - 1].price : null };
};

/* run a grid over a price path (Float64Array segment) -> outcome incl. forced exit at end */
Q.runGridOnPath = (cfg, prices, { makerFee, takerFee, fundingPerStep = 0, exitSlipBp = 5, method = 'FIFO', t0 = 0, dt = 60000, liquidate = true } = {}) => {
  const led = new Ledger({ method, makerFee, takerFee }); const g = new GridStrategy(cfg, led);
  if (cfg.initialQty) led.fill(cfg.initialQty > 0 ? 'buy' : 'sell', Math.abs(cfg.initialQty), cfg.initialPx ?? cfg.anchor, t0, { liquidity: 'taker', slipBp: cfg.slipBp || 0, tag: 'INITIAL' });
  let last = cfg.anchor, worst = 0, peak = 0, maxDD = 0;
  for (let i = 0; i < prices.length; i++) {
    const p = prices[i]; g.onMove(last, p, t0 + i * dt); last = p;
    if (fundingPerStep) led.applyFunding(fundingPerStep, p);
    const eq = led.realizedGross + led.unrealized(p) - led.fees - led.funding - led.slippage;
    peak = Math.max(peak, eq); maxDD = Math.min(maxDD, eq - peak); worst = Math.min(worst, eq);
  }
  const preExit = led.summary(last);
  if (liquidate && led.position !== 0) led.fill(led.position > 0 ? 'sell' : 'buy', Math.abs(led.position), last, t0 + prices.length * dt, { liquidity: 'taker', slipBp: exitSlipBp, tag: 'EXIT' });
  const s = led.summary(last);
  return { net: s.net, rtNet: preExit.rtNet, roundTrips: preExit.roundTrips, maxLong: led.maxLong, maxShort: led.maxShort, endInv: preExit.position,
    fees: s.fees, funding: s.funding, maxDD, worstEquity: worst, unrealAtEnd: preExit.unrealized };
};
Q.mcGridEval = (cfg, sim, costs) => {
  const { paths, steps, nPaths } = sim; const outs = [];
  for (let p = 0; p < nPaths; p++) outs.push(Q.runGridOnPath(cfg, paths.subarray(p * steps, (p + 1) * steps), costs));
  const nets = outs.map(o => o.net).sort((a, b) => a - b); const k = Math.max(1, Math.floor(nPaths * 0.05));
  return { mean: Q.mean(nets), median: Q.quantileSorted(nets, 0.5), p5: Q.quantileSorted(nets, 0.05), p95: Q.quantileSorted(nets, 0.95),
    cvar5: Q.mean(nets.slice(0, k)), pLoss: nets.filter(x => x < 0).length / nPaths,
    meanRT: Q.mean(outs.map(o => o.roundTrips)), meanRtNet: Q.mean(outs.map(o => o.rtNet)),
    p95Long: Q.quantile(outs.map(o => o.maxLong), 0.95), p95Short: Q.quantile(outs.map(o => -o.maxShort), 0.95),
    meanFees: Q.mean(outs.map(o => o.fees)), outs };
};
/* deterministic stress paths */
Q.stressPaths = (S0, steps, stepPct, { volPerStep = 0.0008, seed = 3 } = {}) => {
  const rnd = Q.rng(seed), g = () => { let u = 0; for (let i = 0; i < 12; i++) u += rnd(); return u - 6; };
  const mk = f => { const a = new Float64Array(steps); for (let i = 0; i < steps; i++) a[i] = f(i); return a; };
  const range = stepPct / 100 * S0;
  let x = S0; const noisy = mult => mk(() => (x *= Math.exp(g() * volPerStep * mult)));
  const vol = (x = S0, noisy(3)); x = S0;
  return {
    'Trend up (+4%)': mk(i => S0 * (1 + 0.04 * (i + 1) / steps) + Math.sin(i / 3) * range * 0.4),
    'Trend down (−4%)': mk(i => S0 * (1 - 0.04 * (i + 1) / steps) + Math.sin(i / 3) * range * 0.4),
    'Sideways oscillation': mk(i => S0 + Math.sin(i / 6) * range * 3),
    'One-sided fills (−6%, no bounce)': mk(i => S0 * (1 - 0.06 * (i + 1) / steps)),
    'Volatility expansion (3× σ)': vol,
    'Flash crash (−10% then +5%)': mk(i => { const a = Math.floor(steps * 0.3), b = a + 5; if (i < a) return S0; if (i < b) return S0 * (1 - 0.1 * (i - a + 1) / 5); return S0 * (0.9 + 0.05 * Math.min(1, (i - b) / (steps - b) * 2)); }),
    'Price gap (−8% jump)': mk(i => i < steps / 2 ? S0 : S0 * 0.92)
  };
};

/* ---------------- options pricing (Black-76, r≈0; Deribit options are European) ---------------- */
Q.bs = (F, K, T, iv, type) => {
  if (T <= 1e-9 || iv <= 0) { const intr = type === 'C' ? Math.max(F - K, 0) : Math.max(K - F, 0);
    return { price: intr, delta: type === 'C' ? (F > K ? 1 : 0) : (F < K ? -1 : 0), gamma: 0, theta: 0, vega: 0 }; }
  const sT = iv * Math.sqrt(T), d1 = (Math.log(F / K) + 0.5 * iv * iv * T) / sT, d2 = d1 - sT;
  const nd1 = Q.normPdf(d1);
  const price = type === 'C' ? F * Q.normCdf(d1) - K * Q.normCdf(d2) : K * Q.normCdf(-d2) - F * Q.normCdf(-d1);
  return { price, delta: type === 'C' ? Q.normCdf(d1) : Q.normCdf(d1) - 1, gamma: nd1 / (F * sT),
    theta: -F * nd1 * iv / (2 * Math.sqrt(T)) / 365, vega: F * nd1 * Math.sqrt(T) / 100 };
};
/* Black-Scholes-Merton spot model with rate r and dividend yield q (European) */
Q.bsm = (S, K, T, iv, type, r = 0, q = 0) => {
  if (T <= 1e-9 || iv <= 0) return Math.max(type === 'C' ? S - K : K - S, 0);
  const sT = iv * Math.sqrt(T), d1 = (Math.log(S / K) + (r - q + 0.5 * iv * iv) * T) / sT, d2 = d1 - sT;
  return type === 'C' ? S * Math.exp(-q * T) * Q.normCdf(d1) - K * Math.exp(-r * T) * Q.normCdf(d2) : K * Math.exp(-r * T) * Q.normCdf(-d2) - S * Math.exp(-q * T) * Q.normCdf(-d1);
};
/* American option — Barone-Adesi & Whaley (1987) quadratic approximation (US equity options are American) */
Q.baw = (S, K, T, iv, type, r = 0.04, q = 0) => {
  if (T <= 1e-9 || iv <= 0) return Math.max(type === 'C' ? S - K : K - S, 0);
  const euro = Q.bsm(S, K, T, iv, type, r, q);
  if (type === 'C' && q <= 0) return euro; // never optimal to exercise early
  if (r <= 0 && type === 'P') return euro;
  const v2 = iv * iv, M = 2 * r / v2, N = 2 * (r - q) / v2, Kf = 1 - Math.exp(-r * T);
  const d1 = s => (Math.log(s / K) + (r - q + 0.5 * v2) * T) / (iv * Math.sqrt(T));
  if (type === 'C') {
    const q2 = (-(N - 1) + Math.sqrt((N - 1) ** 2 + 4 * M / Kf)) / 2;
    let Si = K; for (let i = 0; i < 100; i++) { const e = Q.bsm(Si, K, T, iv, 'C', r, q), nd = Q.normCdf(d1(Si));
      const lhs = Si - K, rhs = e + (1 - Math.exp(-q * T) * nd) * Si / q2; const b = Math.exp(-q * T) * nd * (1 - 1 / q2) + (1 - Math.exp(-q * T) * Q.normPdf(d1(Si)) / (iv * Math.sqrt(T))) / q2;
      const nS = (K + rhs - b * Si) / (1 - b); if (!isFinite(nS) || Math.abs(nS - Si) / K < 1e-7) { Si = isFinite(nS) ? nS : Si; break; } Si = nS; }
    if (S >= Si) return S - K; const A2 = Si / q2 * (1 - Math.exp(-q * T) * Q.normCdf(d1(Si))); return euro + A2 * Math.pow(S / Si, q2);
  }
  const q1 = (-(N - 1) - Math.sqrt((N - 1) ** 2 + 4 * M / Kf)) / 2;
  let Si = K; for (let i = 0; i < 100; i++) { const e = Q.bsm(Si, K, T, iv, 'P', r, q), nd = Q.normCdf(-d1(Si));
    const rhs = e - (1 - Math.exp(-q * T) * nd) * Si / q1; const b = -Math.exp(-q * T) * nd * (1 - 1 / q1) - (1 + Math.exp(-q * T) * Q.normPdf(-d1(Si)) / (iv * Math.sqrt(T))) / q1;
    const nS = (K - rhs + b * Si) / (1 + b); if (!isFinite(nS) || Math.abs(nS - Si) / K < 1e-7) { Si = isFinite(nS) ? nS : Si; break; } Si = nS; }
  if (S <= Si) return K - S; const A1 = -Si / q1 * (1 - Math.exp(-q * T) * Q.normCdf(-d1(Si))); return euro + A1 * Math.pow(S / Si, q1);
};
Q.binomialAmerican = (S, K, T, iv, type, r = 0.04, q = 0, n = 400) => { // reference model for tests
  const dt = T / n, u = Math.exp(iv * Math.sqrt(dt)), d = 1 / u, p = (Math.exp((r - q) * dt) - d) / (u - d), disc = Math.exp(-r * dt);
  const v = new Float64Array(n + 1); for (let i = 0; i <= n; i++) { const st = S * u ** (n - i) * d ** i; v[i] = Math.max(type === 'C' ? st - K : K - st, 0); }
  for (let j = n - 1; j >= 0; j--) for (let i = 0; i <= j; i++) { const st = S * u ** (j - i) * d ** i; v[i] = Math.max(disc * (p * v[i] + (1 - p) * v[i + 1]), type === 'C' ? st - K : K - st); }
  return v[0];
};
/* generic pricer: opt.american -> BAW with (r,q); otherwise Black-76 */
Q.makePricer = ({ r = 0.04, q = 0 } = {}) => {
  const price = (o, S, T, iv) => o.american ? Q.baw(S, o.K, T, iv, o.type, r, q) : Q.bs(S, o.K, T, iv, o.type).price;
  const greeks = (o, S, T, iv) => { if (!o.american) return Q.bs(S, o.K, T, iv, o.type);
    const h = S * 0.001, p0 = price(o, S, T, iv), pu = price(o, S + h, T, iv), pd = price(o, S - h, T, iv);
    return { price: p0, delta: (pu - pd) / (2 * h), gamma: (pu - 2 * p0 + pd) / (h * h), theta: T > 1 / 365 ? (price(o, S, T - 1 / 365, iv) - p0) : -p0 + Math.max(o.type === 'C' ? S - o.K : o.K - S, 0), vega: (price(o, S, T, iv + 0.01) - price(o, S, T, iv - 0.01)) / 2 }; };
  return { price, greeks, r, q };
};
Q.defaultPricer = Q.makePricer({});
/* US equity regular session (09:30–16:00 America/New_York, Mon–Fri; exchange holidays not modelled) */
Q.usSession = (t = Date.now()) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
  const wd = p.weekday, mins = (+p.hour % 24) * 60 + +p.minute;
  if (wd === 'Sat' || wd === 'Sun') return 'CLOSED (weekend)';
  if (mins >= 570 && mins < 960) return 'RTH'; if (mins >= 240 && mins < 570) return 'PRE-MARKET'; if (mins >= 960 && mins < 1200) return 'AFTER-HOURS'; return 'CLOSED';
};
Q.impliedVolAmerican = (target, S, K, T, type, r, q) => { let lo = 0.01, hi = 5; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (Q.baw(S, K, T, m, type, r, q) > target) hi = m; else lo = m; } return (lo + hi) / 2; };
Q.impliedVol = (target, F, K, T, type) => { let lo = 0.01, hi = 5; for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (Q.bs(F, K, T, m, type).price > target) hi = m; else lo = m; } return (lo + hi) / 2; };
Q.optionFee = (premiumUSD, underlyingPx, qty, { rate = 0.0003, cap = 0.125 } = {}) => Math.min(rate * underlyingPx * qty, cap * premiumUSD * qty);

/* ---------------- hedge optimiser ----------------
   chain: [{name,K,type:'C'|'P',expiry(ms),bid,ask,mark (USD per underlying unit),iv (decimal),minQty}]
   scen:  terminal underlying prices at horizon (equal weight) from the calibrated forecast */
Q.HEDGE_NOTE = 'Legs bought at ask, sold at bid; revalued at horizon with the option pricer (Black-76, or Barone-Adesi–Whaley for American equity options) using sticky-strike IV × scenario shock; exit at mid − ½ entry spread.';
Q.buildHedgeCandidates = (chain, { inv, F, horizonDays, now, sigmaH, coverages = [0.5, 1.0], maxExpiries = 2 }) => {
  if (!inv) return [];
  const minExp = now + horizonDays * 864e5;
  const exps = [...new Set(chain.filter(o => o.expiry >= minExp && o.bid > 0 && o.ask > 0).map(o => o.expiry))].sort((a, b) => a - b).slice(0, maxExpiries);
  const long = inv > 0; const P = long ? 'P' : 'C', C = long ? 'C' : 'P'; const dir = long ? -1 : 1;
  const out = [{ name: 'No hedge', legs: [], structure: 'none', nLegs: 0 }];
  for (const ex of exps) {
    const ch = chain.filter(o => o.expiry === ex && o.bid > 0 && o.ask > 0);
    const pick = (type, mult) => { const target = F * Math.exp(dir * (type === P ? 1 : -1) * mult * sigmaH); const xs = ch.filter(o => o.type === type && (type === P ? (long ? o.K <= F * 1.001 : o.K >= F * 0.999) : (long ? o.K >= F * 0.999 : o.K <= F * 1.001)));
      return xs.length ? xs.reduce((a, b) => Math.abs(b.K - target) < Math.abs(a.K - target) ? b : a) : null; };
    const tag = new Date(ex).toISOString().slice(5, 10);
    for (const cov of coverages) {
      const N = Math.abs(inv) * cov; const q = o => Q.floorTo(N, o.minQty); // never over-hedge
      const L = (o, s, m = 1) => o && { opt: o, side: s, qty: q(o) * m };
      const add = (name, structure, legs) => { if (legs.every(Boolean) && legs.every(l => l.qty > 0) && new Set(legs.map(l => l.opt.name)).size === legs.length) out.push({ name: `${name} · ${tag} · ${Math.round(cov * 100)}%`, structure, legs, nLegs: legs.length, coverage: cov, actualCoverage: legs[0].qty / Math.abs(inv), expiry: ex }); };
      const p1 = pick(P, 0.5), p2 = pick(P, 1.0), p3 = pick(P, 2.0), c1 = pick(C, 0.75), c2 = pick(C, 1.5);
      const pw = long ? 'put' : 'call', cw = long ? 'call' : 'put';
      add(`Protective ${pw} (0.5σ)`, '1-leg', [L(p1, 'buy')]);
      add(`Protective ${pw} (1σ)`, '1-leg', [L(p2, 'buy')]);
      add(`${long ? 'Put' : 'Call'} debit spread`, '2-leg', [L(p1, 'buy'), L(p3, 'sell')]);
      add('Collar', '2-leg', [L(p2, 'buy'), L(c1, 'sell')]);
      add('Zero-cost-style collar (1σ/1.5σ)', '2-leg', [L(p2, 'buy'), L(c2, 'sell')]);
      add(`${long ? 'Put' : 'Call'}-spread collar`, '3-leg', [L(p1, 'buy'), L(p3, 'sell'), L(c1, 'sell')]);
      add(`${long ? 'Put' : 'Call'} ratio 1×2`, '3-leg', [L(p1, 'buy'), L(p3, 'sell', 2)]);
      add(`${long ? 'Put' : 'Call'} backspread 1×2`, '3-leg', [L(p1, 'sell'), L(p3, 'buy', 2)]);
      add(`Covered ${cw} (income)`, '1-leg', [L(c1, 'sell')]);
    }
  }
  return out;
};
Q.evalHedge = (cand, { inv, F, scen, horizonDays, now, ivShocks = [{ m: 1, w: 0.6 }, { m: 0.85, w: 0.2 }, { m: 1.3, w: 0.2 }], feeOpts, feeFn, pricer = Q.defaultPricer, lambda = 1, gap = 0.3 }) => {
  const legs = cand.legs; const H = horizonDays / 365;
  let premium = 0, fees = 0; const g = { delta: inv, gamma: 0, theta: 0, vega: 0 };
  for (const l of legs) { const px = l.side === 'buy' ? l.opt.ask : l.opt.bid; const s = l.side === 'buy' ? 1 : -1;
    premium += s * px * l.qty; fees += feeFn ? feeFn(l, px) : Q.optionFee(px, F, l.qty, feeOpts);
    const T = (l.opt.expiry - now) / 864e5 / 365; const gk = pricer.greeks(l.opt, F, T, l.opt.iv);
    g.delta += s * l.qty * gk.delta; g.gamma += s * l.qty * gk.gamma; g.theta += s * l.qty * gk.theta; g.vega += s * l.qty * gk.vega; }
  const value = (S, ivm) => { let v = 0; for (const l of legs) { const s = l.side === 'buy' ? 1 : -1; const T = Math.max(0, (l.opt.expiry - now) / 864e5 / 365 - H);
      const halfSpr = (l.opt.ask - l.opt.bid) / 2; const mv = pricer.price(l.opt, S, T, l.opt.iv * ivm);
      v += s * l.qty * (s > 0 ? Math.max(0, mv - halfSpr) : mv + halfSpr); } return v; };
  const pnlAt = (S, ivm) => inv * (S - F) + value(S, ivm) - premium - fees;
  const samples = []; for (const S of scen) for (const sh of ivShocks) samples.push({ x: pnlAt(S, sh.m), w: sh.w });
  samples.sort((a, b) => a.x - b.x); const W = Q.sum(samples.map(s => s.w)); let acc = 0, tail = 0, tw = 0;
  for (const s of samples) { if (acc >= 0.05 * W) break; const take = Math.min(s.w, 0.05 * W - acc); tail += s.x * take; tw += take; acc += take; }
  const E = Q.sum(samples.map(s => s.x * s.w)) / W; const cvar = tail / tw;
  // payoff curve & breakevens (base IV)
  const lo = Math.min(...scen) * 0.9, hi = Math.max(...scen) * 1.1; const curve = [];
  for (let i = 0; i <= 80; i++) { const S = lo + (hi - lo) * i / 80; curve.push({ S, pnl: pnlAt(S, 1), unhedged: inv * (S - F) }); }
  const be = []; for (let i = 1; i < curve.length; i++) if ((curve[i - 1].pnl < 0) !== (curve[i].pnl < 0)) { const a = curve[i - 1], b = curve[i]; be.push(a.S + (b.S - a.S) * (-a.pnl) / (b.pnl - a.pnl)); }
  const gapDown = pnlAt(F * (1 - gap), 1.3), gapUp = pnlAt(F * (1 + gap), 1.3);
  const sScen = [...scen].sort((a, b) => a - b); const sLo = Q.quantileSorted(sScen, 0.01), sHi = Q.quantileSorted(sScen, 0.99);
  let maxLoss = Infinity, maxProfit = -Infinity; for (let i = 0; i <= 60; i++) { const S = sLo + (sHi - sLo) * i / 60; const v = pnlAt(S, 1); maxLoss = Math.min(maxLoss, v); maxProfit = Math.max(maxProfit, v); }
  return { ...cand, premium, fees, cost: premium + fees, expected: E, cvar5: cvar, score: E + lambda * cvar, greeks: g, curve, breakevens: be,
    gapDown, gapUp, maxLoss99: maxLoss, maxProfit99: maxProfit, tailUnbounded: legs.some(l => l.side === 'sell') && (Q.sum(legs.filter(l => l.side === 'sell' && l.opt.type === (inv > 0 ? 'P' : 'C')).map(l => l.qty)) > Q.sum(legs.filter(l => l.side === 'buy' && l.opt.type === (inv > 0 ? 'P' : 'C')).map(l => l.qty)) + 1e-9) };
};
Q.optimiseHedge = (chain, ctx) => {
  const cands = Q.buildHedgeCandidates(chain, ctx).map(c => Q.evalHedge(c, ctx));
  const none = cands.find(c => c.structure === 'none');
  cands.forEach(c => { c.cvarReduction = c.cvar5 - none.cvar5; c.efficiency = c.cost > 0 ? c.cvarReduction / c.cost : (c.cvarReduction > 0 ? Infinity : 0); });
  const ranked = cands.slice().sort((a, b) => b.score - a.score);
  const best = ranked[0]; const seen = new Set([best.name.split(' · ')[0]]); const alts = [];
  for (const c of ranked.slice(1)) { const base = c.name.split(' · ')[0]; if (!seen.has(base)) { alts.push(c); seen.add(base); } if (alts.length >= 3) break; }
  return { best, alternatives: alts, all: ranked, unhedged: none };
};

/* ---------------- portfolio scenario / risk engine ---------------- */
Q.portfolioPnLAt = ({ futPos, futMark, opts = [], now, pricer = Q.defaultPricer }, S, { ivMult = 1, exitSlip = 0, dtDays = 0 } = {}) => {
  let v = futPos * (S - futMark) - Math.abs(futPos) * S * exitSlip;
  for (const o of opts) { const T = Math.max(0, (o.expiry - now) / 864e5 / 365 - dtDays / 365); const m0 = o.markNow;
    v += o.qty * (pricer.price(o, S, T, o.iv * ivMult) - m0) - Math.abs(o.qty) * (o.spread || 0) * (exitSlip > 0 ? 1 : 0); }
  return v;
};
Q.riskScenarios = (pf) => {
  const S = pf.futMark, sign = pf.futPos >= 0 ? -1 : 1; const sc = [];
  const add = (name, s, o = {}) => sc.push({ name, S: s, pnl: Q.portfolioPnLAt(pf, s, o) });
  add('Normal (no move, 1 day theta)', S, { dtDays: 1 });
  for (const m of [1, 2, 5, 10]) add(`${m}% adverse move`, S * (1 + sign * m / 100));
  for (const m of [1, 2, 5, 10]) add(`${m}% favourable move`, S * (1 - sign * m / 100));
  add('Extreme gap (20% adverse)', S * (1 + sign * 0.2), { ivMult: 1.5 });
  add('Vol shock (IV +50%, no move)', S, { ivMult: 1.5 });
  add('Vol crush (IV −30%, no move)', S, { ivMult: 0.7 });
  add('Liquidity withdrawal (5% adverse, 1% exit slip, 2× opt spread)', S * (1 + sign * 0.05), { exitSlip: 0.01 });
  return sc;
};
Q.liqPriceApprox = (entry, pos, lev, mmr = 0.005) => { if (!pos || !entry) return null; return pos > 0 ? entry * (1 - 1 / lev + mmr) : entry * (1 + 1 / lev - mmr); };

/* ---------------- backtest (OHLCV simulation — NOT tick-level) ---------------- */
Q.backtestGrid = (bars, spec) => {
  // bars: [{t,o,h,l,c,tbv?,v?}] ; spec: {name, mode:'fixed'|'vol'|'skew'|'garch'|'flow', base cfg, capital, recenterBars, volWin, kVol, makerFee, takerFee, fundingPerBar}
  const led = new Ledger({ makerFee: spec.makerFee, takerFee: spec.takerFee });
  const base = { ...spec.cfg }; let g = null; const eq = []; let garch = null, gv = null;
  const rets = Q.logReturns(bars.map(b => b.c));
  const warm = Math.max(spec.volWin || 48, spec.mode === 'garch' ? 500 : 48);
  const stepFor = i => {
    if (spec.mode === 'fixed') return base.stepPct;
    if (spec.mode === 'garch') {
      if (!garch || (i - warm) % 500 === 0) { garch = Q.fitGarch(rets.slice(Math.max(0, i - 2000), i)); gv = garch.filter(rets.slice(Math.max(0, i - 2000), i)); }
      const v = garch.filter(rets.slice(Math.max(0, i - 300), i)); const s = Math.sqrt(garch.horizonVar(v[v.length - 1], spec.recenterBars));
      return Q.clamp(s * 100 * spec.kVol, 0.05, 5);
    }
    const w = rets.slice(i - spec.volWin, i); return Q.clamp(Q.std(w) * Math.sqrt(spec.recenterBars) * 100 * spec.kVol, 0.05, 5);
  };
  let peakEq = 0, maxDD = 0, maxNotional = 0;
  for (let i = warm; i < bars.length; i++) {
    const b = bars[i];
    if (!g || (i - warm) % spec.recenterBars === 0) {
      const step = stepFor(i);
      const cfg = { ...base, anchor: bars[i - 1].c, stepPct: step, bidOffsetPct: step, askOffsetPct: step, targetPct: step * (base.targetMult || 1), skew: spec.mode === 'fixed' || spec.mode === 'vol' ? 0 : base.skew };
      if (!g) g = new GridStrategy(cfg, led); else { const tps = g.counters; g.cfg = { ...g.cfg, ...cfg }; g.counters = tps; g.recenter(cfg.anchor); }
    }
    if (spec.mode === 'flow' && b.prevImb != null) { g.riskOff = Math.abs(b.prevImb) > (spec.flowThr || 0.15); g.riskOffReason = 'order-flow filter'; }
    g.onBar(b, bars[i - 1].c);
    if (spec.fundingPerBar) led.applyFunding(spec.fundingPerBar, b.c);
    const e = led.realizedGross + led.unrealized(b.c) - led.fees - led.funding - led.slippage;
    eq.push({ t: b.t, eq: e }); peakEq = Math.max(peakEq, e); maxDD = Math.min(maxDD, e - peakEq); maxNotional = Math.max(maxNotional, Math.abs(led.position) * b.c);
  }
  const s = led.summary(bars[bars.length - 1].c);
  // daily returns on capital
  const byDay = new Map(); eq.forEach(p => byDay.set(Math.floor(p.t / 864e5), p.eq));
  const days = [...byDay.values()]; const dr = []; for (let i = 1; i < days.length; i++) dr.push((days[i] - days[i - 1]) / spec.capital);
  const m = Q.mean(dr), sd = Q.std(dr), dn = Math.sqrt(Q.mean(dr.map(x => Math.min(0, x) ** 2)));
  const yrs = (bars[bars.length - 1].t - bars[warm].t) / (365 * 864e5);
  const gp = Q.sum(led.roundTrips.filter(r => r.net > 0).map(r => r.net)), gl = -Q.sum(led.roundTrips.filter(r => r.net <= 0).map(r => r.net));
  const sortedDr = [...dr].sort((a, b) => a - b);
  return { name: spec.name, net: s.net, annReturn: s.net / spec.capital / Math.max(yrs, 1e-9), sharpe: sd ? m / sd * Math.sqrt(365) : 0, sortino: dn ? m / dn * Math.sqrt(365) : 0,
    maxDD, calmar: maxDD < 0 ? (s.net / Math.max(yrs, 1e-9)) / -maxDD : null, roundTrips: s.roundTrips, winRate: s.roundTrips ? s.wins / s.roundTrips : 0, avgRt: s.avgRt,
    profitFactor: gl > 0 ? gp / gl : null, fees: s.fees, funding: s.funding, turnover: led.volume / spec.capital, endPosition: s.position, unrealized: s.unrealized,
    maxNotional, tail5: Q.quantileSorted(sortedDr, 0.05) * spec.capital, equity: eq, years: yrs };
};


/* =================== GRADIENT-BOOSTED TREES (quantile / logistic) =================== */
Q.gbmFit = (X, y, { loss = 'quantile', alpha = 0.5, nTrees = 80, depth = 3, lr = 0.08, minLeaf = 25, subsample = 0.8, nBins = 24, seed = 5 } = {}) => {
  const n = X.length, d = X[0].length, rnd = Q.rng(seed);
  const edges = []; for (let j = 0; j < d; j++) { const col = X.map(r => r[j]).filter(Number.isFinite).sort((a, b) => a - b); const e = []; for (let b = 1; b < nBins; b++) e.push(Q.quantileSorted(col, b / nBins)); edges.push([...new Set(e)]); }
  const bin = (j, v) => { const e = edges[j]; if (!Number.isFinite(v)) return 0; let lo = 0, hi = e.length; while (lo < hi) { const m = (lo + hi) >> 1; if (v > e[m]) lo = m + 1; else hi = m; } return lo; };
  const B = X.map(r => r.map((v, j) => bin(j, v)));
  let f0; if (loss === 'quantile') f0 = Q.quantile(y, alpha); else if (loss === 'logistic') { const p = Q.clamp(Q.mean(y), 1e-3, 1 - 1e-3); f0 = Math.log(p / (1 - p)); } else f0 = Q.mean(y);
  const F = new Float64Array(n).fill(f0), trees = [], gain = new Float64Array(d);
  const sig = z => 1 / (1 + Math.exp(-z));
  for (let t = 0; t < nTrees; t++) {
    const idx = []; for (let i = 0; i < n; i++) if (rnd() < subsample) idx.push(i);
    const g = new Float64Array(n), h = new Float64Array(n);
    for (const i of idx) { if (loss === 'quantile') { g[i] = y[i] < F[i] ? 1 - alpha : -alpha; h[i] = 1; } else if (loss === 'logistic') { const p = sig(F[i]); g[i] = p - y[i]; h[i] = Math.max(p * (1 - p), 1e-6); } else { g[i] = F[i] - y[i]; h[i] = 1; } }
    const build = (rows, lvl) => {
      const G = rows.reduce((a, i) => a + g[i], 0), H = rows.reduce((a, i) => a + h[i], 0);
      const leaf = () => { if (loss === 'quantile') { const res = rows.map(i => y[i] - F[i]).sort((a, b) => a - b); return { v: Q.quantileSorted(res, alpha) }; } return { v: -G / (H + 1) }; };
      if (lvl >= depth || rows.length < 2 * minLeaf) return leaf();
      let best = null; const base = G * G / (H + 1);
      for (let j = 0; j < d; j++) { const nb = edges[j].length + 1, gs = new Float64Array(nb), hs = new Float64Array(nb), cs = new Int32Array(nb);
        for (const i of rows) { const b = B[i][j]; gs[b] += g[i]; hs[b] += h[i]; cs[b]++; }
        let gl = 0, hl = 0, cl = 0; for (let b = 0; b < nb - 1; b++) { gl += gs[b]; hl += hs[b]; cl += cs[b]; const cr = rows.length - cl; if (cl < minLeaf || cr < minLeaf) continue;
          const gr = G - gl, hr = H - hl; const gn = gl * gl / (hl + 1) + gr * gr / (hr + 1) - base; if (!best || gn > best.gn) best = { j, b, gn }; } }
      if (!best || best.gn <= 1e-12) return leaf();
      gain[best.j] += best.gn; const L = [], R = []; for (const i of rows) (B[i][best.j] <= best.b ? L : R).push(i);
      return { j: best.j, thr: best.b < edges[best.j].length ? edges[best.j][best.b] : Infinity, l: build(L, lvl + 1), r: build(R, lvl + 1) };
    };
    const tree = build(idx, 0); trees.push(tree);
    const walk = (nd, x) => nd.v !== undefined ? nd.v : walk(Number.isFinite(x[nd.j]) && x[nd.j] <= nd.thr ? nd.l : (Number.isFinite(x[nd.j]) ? nd.r : nd.l), x);
    for (let i = 0; i < n; i++) F[i] += lr * walk(tree, X[i]);
  }
  const walk = (nd, x) => nd.v !== undefined ? nd.v : walk(Number.isFinite(x[nd.j]) && x[nd.j] <= nd.thr ? nd.l : (Number.isFinite(x[nd.j]) ? nd.r : nd.l), x);
  const tg = Q.sum(gain) || 1;
  return { loss, alpha, f0, lr, trees, importance: Array.from(gain, v => v / tg),
    predict(x) { let f = f0; for (const t of trees) f += lr * walk(t, x); return loss === 'logistic' ? sig(f) : f; } };
};
Q.auc = (p, y) => { const pos = [], neg = []; p.forEach((v, i) => (y[i] ? pos : neg).push(v)); if (!pos.length || !neg.length) return 0.5; let s = 0; const ns = [...neg].sort((a, b) => a - b);
  for (const v of pos) { let lo = 0, hi = ns.length; while (lo < hi) { const m = (lo + hi) >> 1; if (ns[m] < v) lo = m + 1; else hi = m; } let eq = lo; while (eq < ns.length && ns[eq] === v) eq++; s += lo + (eq - lo) / 2; } return s / (pos.length * neg.length); };

/* Intraday feature set (causal: every feature uses only data ≤ t).
   Price/vol · order flow (tick-signed tape, cumulative delta, absorption, effort-vs-result) · options/gamma (GEX, MAP, flip & wall
   distances, IV — joined from the engine's 15-min history when available). */
Q.FEATURES = ['ret_5m', 'ret_15m', 'ret_30m', 'ret_1h', 'ret_day', 'gap', 'rv_1h', 'rv_day', 'rv_ratio', 'pos_in_range', 'vwap_dist', 'rvol_slot', 'tod', 'pdh_dist', 'pdl_dist', 'spy_ret_1h',
  'tape_30m', 'tape_1h', 'cd_slope_day', 'absorption', 'vol_z', 'range_atr', 'close_pos', 'hod_dist', 'lod_dist',
  'gex_norm', 'map_score', 'flip_dist', 'callwall_dist', 'putwall_dist', 'iv_front', 'iv_rv', 'gai_up_setup'];
Q.parseHist = h => { if (!h || !h.rows) return []; const ix = Object.fromEntries(h.cols.map((c, i) => [c, i])); const num = v => v === '' || v == null ? NaN : +v;
  return h.rows.map(r => ({ t: Date.parse(r[ix.ts]), gex: num(r[ix.gex_norm]), map: num(r[ix.map_score]), flip: num(r[ix.flip]), cw: num(r[ix.call_wall]), pw: num(r[ix.put_wall]), iv: num(r[ix.atm_iv_front]), gaiUp: r[ix.gai_up] })).filter(x => x.t > 0).sort((a, b) => a.t - b.t); };
Q.buildIntradayDataset = (bars, { horizons = [6, 12, 24], spy = null, hist = null } = {}) => {
  const byDay = new Map(); bars.forEach((b, i) => { (byDay.get(b.day) || byDay.set(b.day, []).get(b.day)).push(i); });
  const days = [...byDay.keys()].sort(); const slotHist = new Map(); const rows = [];
  const spyByT = spy ? new Map(spy.map(b => [b.t, b.c])) : null; const H = hist ? Q.parseHist(hist) : []; let hp = 0;
  let prevDay = null;
  for (const day of days) {
    const ix = byDay.get(day); const open = bars[ix[0]].o; let pv = 0, vv = 0, hi = -Infinity, lo = Infinity, sign = 0, last = prevDay ? prevDay.c : null, cumSig = 0;
    const sigs = [], vols = [], rngs = [];
    ix.forEach((i, k) => {
      const b = bars[i]; pv += (b.h + b.l + b.c) / 3 * b.v; vv += b.v; hi = Math.max(hi, b.h); lo = Math.min(lo, b.l);
      const s0 = last == null ? 0 : Math.sign(b.c - last); if (s0) sign = s0; last = b.c; const sg = sign * b.v; sigs.push(sg); vols.push(b.v); rngs.push(b.h - b.l); cumSig += sg;
      const c = j => bars[ix[Math.max(0, k - j)]].c; const lr = j => Math.log(b.c / c(j));
      const rets = []; for (let q = Math.max(1, k - 11); q <= k; q++) rets.push(Math.log(bars[ix[q]].c / bars[ix[q - 1]].c));
      const retsD = []; for (let q = 1; q <= k; q++) retsD.push(Math.log(bars[ix[q]].c / bars[ix[q - 1]].c));
      const rv1 = rets.length > 2 ? Q.std(rets) : null, rvd = retsD.length > 5 ? Q.std(retsD) : rv1, rvs = rv1 || 1e-3;
      const sh = slotHist.get(b.mins) || []; const slotMean = sh.length >= 5 ? Q.mean(sh.slice(-20)) : null; const rvol = slotMean ? b.v / slotMean : null;
      const sumWin = (arr, n) => Q.sum(arr.slice(-n)); const v6 = sumWin(vols, 6), v12 = sumWin(vols, 12);
      const vw = vols.slice(-20), vz = vw.length > 5 ? (b.v - Q.mean(vw)) / (Q.std(vw) || 1) : 0; const atr = Q.mean(rngs.slice(-12)) || (b.h - b.l) || 1e-9;
      const flow5 = b.v ? sg / b.v : 0, r5 = lr(1);
      const absorption = (rvol || 1) * Math.abs(flow5) * Math.max(0, 1 - Math.min(1, Math.abs(r5) / rvs)) * (flow5 < 0 && r5 >= 0 ? 1 : flow5 > 0 && r5 <= 0 ? -1 : 0);
      let spyRet = null; if (spyByT) { const a = spyByT.get(b.t), bb = spyByT.get(bars[ix[Math.max(0, k - 12)]].t); if (a && bb) spyRet = Math.log(a / bb); }
      while (hp + 1 < H.length && H[hp + 1].t <= b.t) hp++; const hs = H.length && H[hp].t <= b.t && b.t - H[hp].t < 45 * 6e4 ? H[hp] : null;
      const d = v => hs && Number.isFinite(v) ? Math.log(b.c / v) / rvs : NaN;
      const x = [lr(1), lr(3), lr(6), lr(12), Math.log(b.c / open), prevDay ? Math.log(open / prevDay.c) : 0, rv1, rvd, rv1 && rvd ? rv1 / rvd : 1, hi > lo ? (b.c - lo) / (hi - lo) : 0.5,
        vv ? (b.c / (pv / vv) - 1) / rvs : 0, rvol, b.mins, prevDay ? Math.log(b.c / prevDay.h) / (rvd || 1e-3) : null, prevDay ? Math.log(b.c / prevDay.l) / (rvd || 1e-3) : null, spyRet,
        v6 ? sumWin(sigs, 6) / v6 : 0, v12 ? sumWin(sigs, 12) / v12 : 0, vv ? cumSig / vv : 0, absorption, vz, (b.h - b.l) / atr, b.h > b.l ? (b.c - b.l) / (b.h - b.l) : 0.5, Math.log(hi / b.c) / rvs, Math.log(b.c / lo) / rvs,
        hs ? hs.gex : NaN, hs ? hs.map : NaN, d(hs?.flip), d(hs?.cw), d(hs?.pw), hs && Number.isFinite(hs.iv) ? hs.iv / 100 : NaN, hs && Number.isFinite(hs.iv) && rvd ? (hs.iv / 100) / (rvd * Math.sqrt(78 * 252)) : NaN, hs ? (hs.gaiUp === 'SETUP' ? 1 : hs.gaiUp === 'TRAP' ? -1 : 0) : NaN];
      const fwd = {}, hold = {}; for (const Hh of horizons) { if (k + Hh < ix.length) { fwd[Hh] = Math.log(bars[ix[k + Hh]].c / b.c); let mx = 0; for (let q = k + 1; q <= k + Hh; q++) mx = Math.max(mx, Math.abs(Math.log(bars[ix[q]].h / b.c)), Math.abs(Math.log(bars[ix[q]].l / b.c))); hold[Hh] = mx / (rvs * Math.sqrt(Hh)); } else { fwd[Hh] = null; hold[Hh] = null; } }
      rows.push({ t: b.t, day, mins: b.mins, x, fwd, hold, px: b.c, rv: rv1, hasOpt: !!hs });
    });
    ix.forEach(i => { const b = bars[i]; (slotHist.get(b.mins) || slotHist.set(b.mins, []).get(b.mins)).push(b.v); });
    prevDay = { c: bars[ix[ix.length - 1]].c, h: hi, l: lo };
  }
  return rows;
};
/* Walk-forward conformalised quantile GBM (CQR) vs volatility baseline; returns champion + live prediction */
Q.mlRangeModel = (rows, H, { qs = [0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95], nTrees = 70 } = {}) => {
  rows = rows; const data = rows.filter(r => r.fwd[H] != null && r.rv != null); if (data.length < 600) return { error: `need ≥600 samples, have ${data.length}` };
  const n = data.length, nTr = Math.floor(n * 0.6), nCal = Math.floor(n * 0.2);
  const tr = data.slice(0, nTr), ca = data.slice(nTr, nTr + nCal), te = data.slice(nTr + nCal);
  const models = {}; const zOf = r => r.fwd[H] / (r.rv * Math.sqrt(H)); // volatility-normalised target → scale-free, robust to regime shifts
  for (const a of qs) models[a] = Q.gbmFit(tr.map(r => r.x), tr.map(zOf), { loss: 'quantile', alpha: a, nTrees });
  const pred = (r) => { const s = r.rv * Math.sqrt(H); const v = qs.map(a => models[a].predict(r.x)).sort((a, b) => a - b); return Object.fromEntries(qs.map((a, i) => [a, v[i] * s])); }; // sorted -> no quantile crossing
  // conformal (CQR) adjustment per central level from calibration set
  const levels = [[0.05, 0.95, 0.9], [0.1, 0.9, 0.8], [0.25, 0.75, 0.5]]; const adj = {};
  for (const [lo, hi, L] of levels) { const E = ca.map(r => { const p = pred(r), s = r.rv * Math.sqrt(H); return Math.max(p[lo] - r.fwd[H], r.fwd[H] - p[hi]) / s; }).sort((a, b) => a - b); adj[L] = Q.quantileSorted(E, Math.min(1, L * (1 + 1 / ca.length))); }
  // baseline: rolling-vol × empirical z quantiles (from train)
  const zs = tr.map(r => r.fwd[H] / (r.rv * Math.sqrt(H))).sort((a, b) => a - b); const bq = Object.fromEntries(qs.map(a => [a, Q.quantileSorted(zs, a)]));
  let plM = 0, plB = 0; const cov = { gbm: {}, base: {} };
  for (const [lo, hi, L] of levels) { cov.gbm[L] = 0; cov.base[L] = 0; }
  for (const r of te) { const p = pred(r), y = r.fwd[H], s = r.rv * Math.sqrt(H);
    for (const a of qs) { plM += Q.pinball(y, p[a], a); plB += Q.pinball(y, bq[a] * s, a); }
    for (const [lo, hi, L] of levels) { if (y >= p[lo] - adj[L] * s && y <= p[hi] + adj[L] * s) cov.gbm[L]++; if (y >= bq[lo] * s && y <= bq[hi] * s) cov.base[L]++; } }
  for (const [, , L] of levels) { cov.gbm[L] /= te.length; cov.base[L] /= te.length; }
  plM /= te.length * qs.length; plB /= te.length * qs.length;
  // direction classifier (only trusted if it beats climatology on the test set)
  const dirM = Q.gbmFit(tr.map(r => r.x), tr.map(r => r.fwd[H] > 0 ? 1 : 0), { loss: 'logistic', nTrees: 60 });
  const pT = te.map(r => dirM.predict(r.x)), yT = te.map(r => r.fwd[H] > 0 ? 1 : 0), clim = Q.mean(tr.map(r => r.fwd[H] > 0 ? 1 : 0));
  const brier = Q.mean(pT.map((p, i) => (p - yT[i]) ** 2)), brier0 = Q.mean(yT.map(v => (clim - v) ** 2)), auc = Q.auc(pT, yT);
  // range-hold classifier: P(price stays within ±1.5σ_H over the next H bars) — the probability a grid's band holds
  const hy = r => (r.hold[H] != null && r.hold[H] < 1.5 ? 1 : 0); const trH = tr.filter(r => r.hold[H] != null), teH = te.filter(r => r.hold[H] != null);
  const holdM = trH.length > 300 ? Q.gbmFit(trH.map(r => r.x), trH.map(hy), { loss: 'logistic', nTrees: 60 }) : null; let hold = null;
  if (holdM && teH.length > 50) { const pH = teH.map(r => holdM.predict(r.x)), yH = teH.map(hy), base0 = Q.mean(trH.map(hy)); const bH = Q.mean(pH.map((p, i) => (p - yH[i]) ** 2)), bH0 = Q.mean(yH.map(v => (base0 - v) ** 2));
    hold = { auc: Q.auc(pH, yH), brier: bH, brier0: bH0, skill: 1 - bH / bH0, base: base0, valid: Q.auc(pH, yH) > 0.55 && bH < bH0 }; }
  const optRows = rows.filter(r => r.hasOpt).length;
  const imp = Q.FEATURES.map((f, j) => [f, Q.mean(qs.map(a => models[a].importance[j] || 0))]).sort((a, b) => b[1] - a[1]);
  const champion = plM < plB && Math.abs(cov.gbm[0.9] - 0.9) <= Math.abs(cov.base[0.9] - 0.9) + 0.03 ? 'GBM-quantile (CQR)' : 'Volatility baseline'; // must win on loss AND keep calibration
  return { H, n, nTest: te.length, hold, optRows, pinballGbm: plM, pinballBase: plB, coverage: cov, adj, champion, dir: { brier, brier0, auc, skill: 1 - brier / brier0, valid: auc > 0.53 && brier < brier0 }, importance: imp,
    predictLive(lastRow) { const p = pred(lastRow), s = lastRow.rv * Math.sqrt(H); const useG = champion.startsWith('GBM');
      const q = a => useG ? p[a] : bq[a] * s; const band = (lo, hi, L) => useG ? [p[lo] - adj[L] * s, p[hi] + adj[L] * s] : [q(lo), q(hi)];
      return { median: q(0.5), b50: band(0.25, 0.75, 0.5), b80: band(0.1, 0.9, 0.8), b90: band(0.05, 0.95, 0.9), pUp: dirM.predict(lastRow.x), pHold: holdM ? holdM.predict(lastRow.x) : null }; } };
};

/* =================== AI GRID PLANNER =================== */
/* GEX rule (user): GEX score ≥ +thr → start NET LONG (buy at anchor; asks distribute, bids reload);
   ≤ −thr → start NET SHORT (mirror); otherwise NEUTRAL two-sided grid + options hedge. */
Q.planGrid = (c) => {
  const thr = c.gexThr ?? 0.1, g = c.gex, reasons = [], S0 = c.spot, tick = c.tick || 0.01, lot = c.lot || 1;
  const bias = g == null ? 'NEUTRAL' : g >= thr ? 'LONG' : g <= -thr ? 'SHORT' : 'NEUTRAL';
  reasons.push(g == null ? 'GEX unavailable → neutral grid' : `GEX score ${g.toFixed(3)} ${bias === 'LONG' ? '≥ +' + thr + ' → dealers long gamma (pinning) → start NET LONG' : bias === 'SHORT' ? '≤ −' + thr + ' → dealers short gamma (moves amplify) → start NET SHORT' : 'inside ±' + thr + ' → NEUTRAL two-sided grid, hedge with options'}`);
  const dir = bias === 'LONG' ? 1 : bias === 'SHORT' ? -1 : 0;
  // conviction from confirming / conflicting evidence
  let conv = 0.5; const ev = (cond, d, why) => { if (cond) { conv += d; reasons.push(`${d > 0 ? '+' : '−'} ${why}`); } };
  if (dir) {
    const gai = dir > 0 ? c.gai?.up?.verdict : c.gai?.down?.verdict;
    ev(gai === 'SETUP', 0.15, `GAI ${dir > 0 ? 'up' : 'down'} verdict SETUP`); ev(gai === 'TRAP', -0.25, `GAI ${dir > 0 ? 'up' : 'down'} verdict TRAP`);
    const tape = c.flow?.sigRatio; ev(tape != null && tape * dir > 0.08, 0.1, `signed tape agrees (${(tape * 100).toFixed(0)}% net)`); ev(tape != null && tape * dir < -0.12, -0.15, `signed tape against bias (${(tape * 100).toFixed(0)}% net)`);
    ev(c.ofScore != null && c.ofScore * dir > 30, 0.05, 'live order-flow score agrees'); ev(c.ofScore != null && c.ofScore * dir < -40, -0.1, 'live order-flow score against');
    ev(c.ml?.valid && (c.ml.pUp - 0.5) * dir > 0.03, 0.1, `ML direction agrees (P(up) ${(c.ml?.pUp * 100).toFixed(0)}%)`); ev(c.ml?.valid && (c.ml.pUp - 0.5) * dir < -0.03, -0.1, `ML direction against (P(up) ${(c.ml?.pUp * 100).toFixed(0)}%)`);
    if (c.map?.flip) ev((S0 - c.map.flip) * dir < 0, -0.1, `spot on the wrong side of gamma flip ${c.map.flip.toFixed(2)}`);
    if (c.flow?.vwap) ev((S0 - c.flow.vwap) * dir > 0, 0.05, `price ${dir > 0 ? 'above' : 'below'} VWAP`);
  }
  conv = Q.clamp(conv, 0.2, 0.8);
  // volatility & regime -> step
  const sig = c.sigmaH; // σ of the grid horizon (fraction)
  const terr = c.map?.terrain || 'OTHER'; const kT = terr === 'PINNED' ? 0.3 : terr === 'AMPLIFIED' ? 0.55 : 0.42;
  const rv = c.flow?.rvol5; const kR = rv ? Q.clamp(1 + 0.2 * (rv - 1), 0.85, 1.6) : 1;
  const be = (2 * c.makerFee * 100 + 2 * (c.slipBp + c.advBp) / 100); // % per round trip
  let step = Math.max(sig * 100 * kT * kR, be * 1.6, (tick / S0) * 100 * 3);
  reasons.push(`step ${step.toFixed(3)}% = σ(${c.horizonLabel}) ${(sig * 100).toFixed(2)}% × ${kT} (${terr}) × ${kR.toFixed(2)} (RVOL ${rv ? rv.toFixed(2) : 'n/a'}); break-even ${be.toFixed(3)}%`);
  const target = step * (terr === 'PINNED' ? 1.0 : 1.3);
  // grid range (start/stop) from calibrated range + walls
  const q = c.range; let upper = q.hi, lower = q.lo;
  if (c.map?.callWall > S0 && c.map.callWall < upper) { upper = c.map.callWall; reasons.push(`upper stop capped at call wall ${c.map.callWall}`); }
  if (c.map?.putWall < S0 && c.map.putWall > lower) { lower = c.map.putWall; reasons.push(`lower stop at put wall ${c.map.putWall}`); }
  upper = Math.max(upper, S0 * (1 + 2 * step / 100)); lower = Math.min(lower, S0 * (1 - 2 * step / 100));
  const fit = (a, b) => Q.clamp(Math.floor(Math.log(a / b) / Math.log(1 + step / 100)), 2, 14);
  let nAsk = fit(upper, S0), nBid = fit(S0, lower);
  const maxL = c.maxLong || 0, maxS = c.maxShort || 0;
  let initialQty = 0, qBid, qAsk, mL, mS;
  if (dir > 0) { initialQty = Q.floorTo(maxL * conv, lot); qAsk = Q.floorTo(initialQty / nAsk, lot); qBid = Q.floorTo((maxL - initialQty) / nBid, lot); mL = maxL; mS = 0; }
  else if (dir < 0) { initialQty = -Q.floorTo(maxS * conv, lot); qBid = Q.floorTo(-initialQty / nBid, lot); qAsk = Q.floorTo((maxS + initialQty) / nAsk, lot); mL = 0; mS = maxS; }
  else { qBid = Q.floorTo(maxL / nBid, lot); qAsk = Q.floorTo(maxS / nAsk, lot); mL = maxL; mS = maxS; }
  if (dir) reasons.push(`conviction ${(conv * 100).toFixed(0)}% → initial ${dir > 0 ? 'BUY' : 'SELL'} ${Math.abs(initialQty)} of max ${dir > 0 ? maxL : maxS}`);
  const cfg = { anchor: S0, bidOffsetPct: step, askOffsetPct: step, stepPct: step, targetPct: target, nBid, nAsk, qtyBid: qBid, qtyAsk: qAsk, qtyGrowth: 1, maxLong: mL, maxShort: mS,
    skew: 0.5, tick, lot, throughTicks: 1, allowShort: dir <= 0, initialQty, initialPx: S0, slipBp: c.slipBp, advSelBp: c.advBp };
  return { bias, dir, conviction: conv, step, target, upper, lower, nBid, nAsk, qBid, qAsk, initialQty, cfg, reasons, hedgeRequired: bias === 'NEUTRAL', terrain: terr };
};
/* deterministic scenario P&L for a plan (+ optional option legs) */
Q.planScenarios = (plan, { costs, legs = [], pricer = Q.defaultPricer, now = Date.now(), horizonDays = 1, steps = 240 }) => {
  const S0 = plan.cfg.anchor, amp = S0 * plan.step / 100;
  const path = (to, osc = 1) => { const a = new Float64Array(steps); for (let i = 0; i < steps; i++) { const f = (i + 1) / steps; a[i] = S0 + (to - S0) * f + Math.sin(i / 4) * amp * osc * (1 - f * 0.5); } a[steps - 1] = to; return a; };
  const sc = [['Upside to grid top', plan.upper], ['Downside to grid bottom', plan.lower], ['Sideways (oscillates ±1 step)', S0, 1.5],
    ['Breakout above top (+50% of range)', plan.upper + (plan.upper - S0) * 0.5], ['Breakdown below bottom (−50% of range)', plan.lower - (S0 - plan.lower) * 0.5]];
  return sc.map(([name, end, osc]) => {
    const r = Q.runGridOnPath(plan.cfg, path(end, osc ?? 0.6), { ...costs, liquidate: false });
    const legPnl = legs.map(l => { const s = l.side === 'buy' ? 1 : -1; const px = s > 0 ? l.opt.ask : l.opt.bid; const T = Math.max(0, (l.opt.expiry - now) / 864e5 / 365 - horizonDays / 365);
      return { name: l.opt.name, side: l.side, qty: l.qty, pnl: s * l.qty * (pricer.price(l.opt, end, T, l.opt.iv) - px) - (l.fee || 0) }; });
    const opt = Q.sum(legPnl.map(x => x.pnl));
    return { name, end, fut: r.net, futRealized: r.rtNet, roundTrips: r.roundTrips, endInv: r.endInv, legPnl, opt, net: r.net + opt };
  });
};


/* =================== ORDER-FLOW PATTERNS (absorption / distribution / Wyckoff events) =================== */
/* bars: [{t|mins, o,h,l,c, v, sig, rvol?}] oldest→newest. Returns detected events with bias (+1 bullish / −1 bearish). */
Q.detectPatterns = (bars, { pdh = null, pdl = null, vwap = null, lookback = 12 } = {}) => {
  const out = []; if (!bars || bars.length < 6) return out;
  const rng = b => Math.max(1e-9, (b.h ?? b.c) - (b.l ?? b.c));
  for (let i = 5; i < bars.length; i++) {
    const b = bars[i], win = bars.slice(Math.max(0, i - lookback), i); const atr = Q.mean(win.map(rng)) || rng(b), vAvg = Q.mean(win.map(x => x.v)) || b.v;
    const rv = b.rvol ?? (vAvg ? b.v / vAvg : 1), flow = b.v ? b.sig / b.v : 0, dC = b.c - bars[i - 1].c, pos = (b.c - (b.l ?? b.c)) / rng(b);
    const hiN = Math.max(...win.map(x => x.h ?? x.c)), loN = Math.min(...win.map(x => x.l ?? x.c)); const ev = (name, bias, strength, why) => out.push({ i, t: b.t, mins: b.mins, px: b.c, name, bias, strength: Q.clamp(strength, 0, 1), why });
    // 1. absorption: heavy one-sided aggression, price does not follow
    if (rv >= 1.5 && flow <= -0.25 && dC >= -0.25 * atr && pos >= 0.45) ev('Selling absorbed', 1, 0.4 + 0.15 * (rv - 1.5) + Math.abs(flow) * 0.5, `RVOL ${rv.toFixed(1)}× with ${(flow * 100).toFixed(0)}% net selling, but price held (${dC >= 0 ? '+' : ''}${dC.toFixed(2)}) and closed in the upper half — passive buyers absorbing`);
    if (rv >= 1.5 && flow >= 0.25 && dC <= 0.25 * atr && pos <= 0.55) ev('Buying absorbed', -1, 0.4 + 0.15 * (rv - 1.5) + flow * 0.5, `RVOL ${rv.toFixed(1)}× with +${(flow * 100).toFixed(0)}% net buying, but price stalled and closed in the lower half — passive sellers absorbing`);
    // 2. upthrust / spring (failed breakout through the recent range or prior-day level)
    const upLvl = pdh && (b.h ?? b.c) > pdh && hiN < pdh * 1.002 ? pdh : hiN, dnLvl = pdl && (b.l ?? b.c) < pdl && loN > pdl * 0.998 ? pdl : loN;
    if ((b.h ?? b.c) > upLvl && b.c < upLvl && rv >= 1.2 && pos <= 0.45) ev('Upthrust (failed breakout)', -1, 0.5 + 0.1 * rv, `poked above ${upLvl.toFixed(2)} to ${(b.h ?? b.c).toFixed(2)} on ${rv.toFixed(1)}× volume, closed back below — trapped buyers`);
    if ((b.l ?? b.c) < dnLvl && b.c > dnLvl && rv >= 1.2 && pos >= 0.55) ev('Spring (failed breakdown)', 1, 0.5 + 0.1 * rv, `dipped below ${dnLvl.toFixed(2)} to ${(b.l ?? b.c).toFixed(2)} on ${rv.toFixed(1)}× volume, closed back above — trapped sellers`);
    // 3. climax: extreme volume + wide range at an extreme
    if (rv >= 2.5 && rng(b) >= 1.8 * atr && b.c >= hiN * 0.998 && pos <= 0.6) ev('Buying climax', -1, 0.6, `RVOL ${rv.toFixed(1)}×, range ${(rng(b) / atr).toFixed(1)}× ATR at the highs, close off the top — exhaustion`);
    if (rv >= 2.5 && rng(b) >= 1.8 * atr && b.c <= loN * 1.002 && pos >= 0.4) ev('Selling climax', 1, 0.6, `RVOL ${rv.toFixed(1)}×, range ${(rng(b) / atr).toFixed(1)}× ATR at the lows, close off the bottom — capitulation`);
    // 4. effort vs result: big volume, tiny range (churn) at an extreme
    if (rv >= 2 && rng(b) <= 0.6 * atr) ev(b.c >= hiN * 0.997 ? 'Churn at highs (effort, no result)' : b.c <= loN * 1.003 ? 'Churn at lows (effort, no result)' : 'Churn (effort, no result)', b.c >= hiN * 0.997 ? -1 : b.c <= loN * 1.003 ? 1 : 0, 0.35, `${rv.toFixed(1)}× volume on a ${(rng(b) / atr).toFixed(1)}× ATR range bar`);
    // 5. initiative: breakout with volume and tape in the same direction
    if (b.c > hiN && rv >= 1.5 && flow >= 0.15 && pos >= 0.6) ev('Initiative buying (breakout)', 1, 0.4 + flow, `closed above ${hiN.toFixed(2)} on ${rv.toFixed(1)}× volume, tape +${(flow * 100).toFixed(0)}%`);
    if (b.c < loN && rv >= 1.5 && flow <= -0.15 && pos <= 0.4) ev('Initiative selling (breakdown)', -1, 0.4 - flow, `closed below ${loN.toFixed(2)} on ${rv.toFixed(1)}× volume, tape ${(flow * 100).toFixed(0)}%`);
  }
  // 6. distribution / accumulation: price at highs (lows) while cumulative delta diverges over the last ~6 bars
  const n = bars.length, w = bars.slice(-8); if (w.length >= 6) {
    let cum = 0; const cd = w.map(x => (cum += x.sig)); const pxUp = w[w.length - 1].c >= Math.max(...w.slice(0, -1).map(x => x.c)) * 0.998, pxDn = w[w.length - 1].c <= Math.min(...w.slice(0, -1).map(x => x.c)) * 1.002;
    const cdSlope = (cd[cd.length - 1] - cd[0]) / (Q.sum(w.map(x => x.v)) || 1), vUp = Q.mean(w.slice(-3).map(x => x.v)) >= Q.mean(w.slice(0, 3).map(x => x.v));
    if (pxUp && cdSlope < -0.08) out.push({ i: n - 1, t: bars[n - 1].t, mins: bars[n - 1].mins, px: bars[n - 1].c, name: 'Distribution (bearish delta divergence)', bias: -1, strength: Q.clamp(0.5 + Math.abs(cdSlope) + (vUp ? 0.1 : 0), 0, 1), why: `price at the high of the last ${w.length} bars while cumulative delta fell ${(cdSlope * 100).toFixed(0)}% of volume${vUp ? ' on rising volume' : ''} — selling into strength` });
    if (pxDn && cdSlope > 0.08) out.push({ i: n - 1, t: bars[n - 1].t, mins: bars[n - 1].mins, px: bars[n - 1].c, name: 'Accumulation (bullish delta divergence)', bias: 1, strength: Q.clamp(0.5 + cdSlope + (vUp ? 0.1 : 0), 0, 1), why: `price at the low of the last ${w.length} bars while cumulative delta rose +${(cdSlope * 100).toFixed(0)}% of volume — buying into weakness` });
  }
  return out;
};
/* regime statistics */
Q.varianceRatio = (r, k = 6) => { if (r.length < k * 10) return null; const v1 = Q.variance(r); const agg = []; for (let i = k; i <= r.length; i++) { let s = 0; for (let j = i - k; j < i; j++) s += r[j]; agg.push(s); } return Q.variance(agg) / (k * v1); };
Q.efficiencyRatio = c => { if (c.length < 3) return null; let path = 0; for (let i = 1; i < c.length; i++) path += Math.abs(c[i] - c[i - 1]); return path ? Math.abs(c[c.length - 1] - c[0]) / path : 0; };
Q.gridSuitability = ({ terrain, gex, spyGex, hmmHigh, vr, er, rvol, withdraw, ivRv }) => {
  let s = 50; const why = []; const a = (d, t) => { s += d; why.push([d, t]); };
  if (terrain === 'PINNED') a(12, 'ticker gamma PINNED (dealers dampen moves)'); else if (terrain === 'AMPLIFIED') a(-12, 'ticker gamma AMPLIFIED (dealers chase moves)');
  if (gex != null) a(Q.clamp(gex * 20, -10, 10), `GEX ${gex.toFixed(2)}`);
  if (spyGex != null) a(spyGex > 0 ? 5 : -5, `market (SPY) gamma ${spyGex > 0 ? 'positive' : 'negative'}`);
  if (vr != null) a(vr < 0.9 ? 12 : vr > 1.15 ? -15 : 0, `variance ratio ${vr.toFixed(2)} (${vr < 0.9 ? 'mean-reverting' : vr > 1.15 ? 'trending' : 'random-walk'})`);
  if (er != null) a(er > 0.5 ? -12 : er < 0.25 ? 6 : 0, `intraday efficiency ${er.toFixed(2)} (${er > 0.5 ? 'trend day' : er < 0.25 ? 'rotational day' : 'mixed'})`);
  if (hmmHigh != null) a(hmmHigh > 0.7 ? -10 : 0, `HMM high-vol probability ${(hmmHigh * 100).toFixed(0)}%`);
  if (rvol != null) a(rvol > 2.5 ? -10 : rvol < 0.6 ? -5 : 3, `RVOL ${rvol.toFixed(2)}× (${rvol > 2.5 ? 'news/event volume' : rvol < 0.6 ? 'too quiet — few fills' : 'normal'})`);
  if (withdraw != null && withdraw < -0.3) a(-8, `liquidity withdrawing (${(withdraw * 100).toFixed(0)}% depth)`);
  if (ivRv != null) a(ivRv > 1.2 ? 4 : ivRv < 0.8 ? -6 : 0, `implied/realised vol ${ivRv.toFixed(2)} (${ivRv > 1.2 ? 'options expect more than is happening — calm tape' : ivRv < 0.8 ? 'realised exceeds implied — unstable' : 'balanced'})`);
  return { score: Math.round(Q.clamp(s, 0, 100)), why, label: s >= 65 ? 'GRID-FRIENDLY' : s >= 45 ? 'NEUTRAL' : 'HOSTILE (trend / vol risk)' };
};
/* path-based probabilities for a grid (from Monte-Carlo paths) */
Q.gridProbabilities = (sim, { S0, upper, lower, firstBid, firstAsk, targetPct, steps }) => {
  const { paths, nPaths } = sim, st = sim.steps, k = Math.min(steps, st); let top = 0, bot = 0, inside = 0, rt = 0, up = 0;
  for (let p = 0; p < nPaths; p++) { let hiT = false, loT = false, bidHit = false, done = false; for (let s = 0; s < k; s++) { const x = paths[p * st + s] * (S0 / sim.S0);
      if (x >= upper) hiT = true; if (x <= lower) loT = true;
      if (!bidHit && x <= firstBid) bidHit = true; else if (bidHit && !done && x >= firstBid * (1 + targetPct / 100)) done = true;
      if (!done && x >= firstAsk && !bidHit) { /* ask first */ } }
    const end = paths[p * st + k - 1] * (S0 / sim.S0); if (hiT) top++; if (loT) bot++; if (!hiT && !loT) inside++; if (done) rt++; if (end > S0) up++; }
  return { pTop: top / nPaths, pBottom: bot / nPaths, pInside: inside / nPaths, pRoundTrip: rt / nPaths, pUpAtEnd: up / nPaths, n: nPaths, steps: k };
};

root.MMCore = Q;
if (typeof module !== 'undefined') module.exports = Q;
})(typeof window !== 'undefined' ? window : globalThis);
