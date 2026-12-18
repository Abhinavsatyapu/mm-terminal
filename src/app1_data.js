/* ===== APP PART 1: utilities, state, exchange & options adapters ===== */
'use strict';
const Q = window.MMCore;
const $ = id => document.getElementById(id);
const fmt = (x, d = 2) => (x == null || !isFinite(x)) ? '—' : Number(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const pxd = () => { const t = S.spec.tick || 0.01; return Math.max(0, Math.min(8, Math.ceil(-Math.log10(t) - 1e-9))); };
const fp = x => fmt(x, pxd());
const usd = (x, d = 2) => (x == null || !isFinite(x)) ? '—' : (x < 0 ? '−$' : '$') + fmt(Math.abs(x), d);
const sgn = (x, d = 2) => (x == null || !isFinite(x)) ? '—' : `<span class="${x >= 0 ? 'up' : 'dn'}">${x >= 0 ? '+' : '−'}${fmt(Math.abs(x), d)}</span>`;
const sgnUsd = (x, d = 2) => (x == null || !isFinite(x)) ? '—' : `<span class="${x >= 0 ? 'up' : 'dn'}">${usd(x, d)}</span>`;
const pct = (x, d = 1) => (x == null || !isFinite(x)) ? '—' : fmt(x * 100, d) + '%';
const ago = t => { if (!t) return 'never'; const s = (Date.now() - t) / 1000; return s < 60 ? s.toFixed(1) + 's ago' : s < 3600 ? (s / 60).toFixed(0) + 'm ago' : (s / 3600).toFixed(1) + 'h ago'; };
const ts = t => t ? new Date(t).toLocaleTimeString('en-GB') : '—';
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const store = { get: (k, d) => { try { const v = localStorage.getItem('mmt_' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('mmt_' + k, JSON.stringify(v)); } catch { } } };

/* ---------- global state ---------- */
const S = {
  exch: 'HL', dex: 'xyz', sym: store.get('lastSym', 'NVDA'),
  spec: { tick: 1, lot: 0.00001, maxLev: 40, szDec: 5 },
  mkt: { mark: null, last: null, index: null, bid: null, ask: null, funding: null, fundingIntervalH: 1, oi: null, vol24: null, src: '', tBook: 0, tTrade: 0, tCtx: 0, connected: false, restFallback: false },
  book: { bids: [], asks: [] }, trades: [], candles1m: [], candles1h: [], tCandles: 0,
  fc: {}, hits: null, hmm: null, sim: null,
  opt: { status: 'idle', currency: null, chain: [], summaryT: 0, trades: [], dvol: [], note: '' },
  of: null, intel: null,
  paper: null, optPos: store.get('optPos', []), optRealized: store.get('optRealized', 0), optFees: store.get('optFees', 0),
  logs: [], kill: { reasons: [], estop: false }, rec: null, recBusy: false, bt: null, scanner: [],
  dayStartEq: null, peakEq: 0
};
const log = (msg, lvl = 'info') => { S.logs.unshift({ t: Date.now(), msg, lvl }); if (S.logs.length > 600) S.logs.pop(); store.set('logs', S.logs.slice(0, 200)); if ($('log')) renderLogs(); };
S.logs = store.get('logs', []);

/* ---------- tick size helpers ---------- */
const hlTick = (px, szDec) => { if (!px) return 0.01; const sig = Math.pow(10, Math.floor(Math.log10(px)) - 4); const minT = Math.pow(10, -(6 - szDec)); return Math.max(sig, minT); };

/* ---------- WebSocket helper with reconnect ---------- */
class Sock {
  constructor(name, url, onOpen, onMsg) { Object.assign(this, { name, url, onOpen, onMsg }); this.retry = 0; this.closed = false; this.open(); }
  open() {
    if (this.closed) return; try { this.ws = new WebSocket(this.url); } catch (e) { log(`${this.name}: ${e.message}`, 'err'); return this.reconnect(); }
    this.ws.onopen = () => { this.retry = 0; log(`${this.name} connected`); this.onOpen && this.onOpen(this); };
    this.ws.onmessage = ev => { try { this.onMsg(JSON.parse(ev.data)); } catch (e) { } };
    this.ws.onclose = () => { if (!this.closed) { log(`${this.name} disconnected — reconnecting`, 'warn'); this.reconnect(); } };
    this.ws.onerror = () => { };
  }
  reconnect() { const d = Math.min(30000, 1000 * 2 ** this.retry++); setTimeout(() => this.open(), d); }
  send(o) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
  close() { this.closed = true; try { this.ws.close(); } catch { } }
  get up() { return this.ws && this.ws.readyState === 1; }
}

/* ---------- Hyperliquid adapter ---------- */
const HL = {
  async info(body) { const r = await fetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); if (!r.ok) throw new Error('HL ' + r.status); return r.json(); },
  async universe() { const [meta, ctx] = await this.info({ type: 'metaAndAssetCtxs', dex: 'xyz' });
    return meta.universe.map((u, i) => ({ name: u.name.replace(/^xyz:/, ''), raw: u.name, szDec: u.szDecimals, maxLev: u.maxLeverage, delisted: u.isDelisted, ctx: ctx[i] })).filter(u => !u.delisted && u.ctx && US_STOCKS.has(u.name.replace(/^xyz:/, ''))); },
  async candles(coin, interval, n) { const ms = { '1m': 6e4, '5m': 3e5, '1h': 36e5, '4h': 144e5 }[interval]; const end = Date.now();
    const d = await this.info({ type: 'candleSnapshot', req: { coin, interval, startTime: end - n * ms, endTime: end } });
    return d.map(c => ({ t: c.t, o: +c.o, h: +c.h, l: +c.l, c: +c.c, v: +c.v })); },
  start(coin) {
    this.sock && this.sock.close();
    this.sock = new Sock('Hyperliquid WS', 'wss://api.hyperliquid.xyz/ws', s => {
      for (const type of ['l2Book', 'trades', 'activeAssetCtx']) s.send({ method: 'subscribe', subscription: { type, coin } });
    }, m => {
      if (m.channel === 'l2Book' && m.data.coin === coin) { const [b, a] = m.data.levels; onBook(b.map(x => [+x.px, +x.sz]), a.map(x => [+x.px, +x.sz]), m.data.time); }
      else if (m.channel === 'trades') { for (const t of m.data) if (t.coin === coin) onTrade(+t.px, +t.sz, t.side === 'B' ? 1 : -1, t.time); }
      else if (m.channel === 'activeAssetCtx' && m.data.coin === coin) { const c = m.data.ctx; Object.assign(S.mkt, { mark: +c.markPx, index: +c.oraclePx, funding: +c.funding, fundingIntervalH: 1, oi: +c.openInterest * +c.markPx, vol24: +c.dayNtlVlm, tCtx: Date.now() }); }
    });
    clearInterval(this.ping); this.ping = setInterval(() => this.sock.send({ method: 'ping' }), 30000);
  },
  async restPoll(coin) { const b = await this.info({ type: 'l2Book', coin }); onBook(b.levels[0].map(x => [+x.px, +x.sz]), b.levels[1].map(x => [+x.px, +x.sz]), b.time, true); },
  stop() { this.sock && this.sock.close(); clearInterval(this.ping); }
};

/* ---------- venue: Hyperliquid xyz dex (US stock & ETF perps) only ---------- */
const US_STOCKS = new Set(('NVDA SOXL MU SNDK GOOGL MRNA AMZN META KORU AAPL TSLA NBIS CRCL EWY SOXS INTC CRWV IREN AVGO MSTR AMD ORCL MSFT MRVL RKLB SMH TSM PANW HOOD HIMS COIN NET BE BABA WDC ARM PLTR USAR BB DELL XLE LLY NFLX AAOI LITE TQQQ MUU EWZ COST CRWD TLT TWST GME IBM BMNR QCOM EWT URNM TTWO GLW NOK ASML RIVN XBI NOW EBAY GEV AMAT DKNG BX KRE EWJ RDDT WULF ZM RBLX STX LRCX ACN MAGS UMC ICE COHR CVX APP SMCI SNOW').split(' '));
const venue = () => HL;
const venueSym = () => 'xyz:' + S.sym;

/* ---------- US equity options adapters (listed, American-style, 100-share contracts) ---------- */
const OPTCFG = store.get('optcfg', { provider: 'md', key: '', r: 4.0, q: 0, refresh: 300, commission: 0.65, maxDays: 60 });
const ivHist = sym => store.get('ivhist_' + sym, []);
const pricer = () => Q.makePricer({ r: OPTCFG.r / 100, q: OPTCFG.q / 100 });
const etExpiryMs = d => { const [y, m, dd] = d.split('-').map(Number); const guess = Date.UTC(y, m - 1, dd, 21, 0); const s2 = Q.usSession(guess - 36e5); return s2 === 'AFTER-HOURS' ? guess - 36e5 : guess; }; // 16:00 ET (EST/EDT)
async function fetchChainMD(sym) {
  const to = new Date(Date.now() + OPTCFG.maxDays * 864e5).toISOString().slice(0, 10);
  const r = await fetch(`https://api.marketdata.app/v1/options/chain/${sym}/?to=${to}&strikeLimit=50`, { headers: { Authorization: 'Bearer ' + OPTCFG.key } });
  const j = await r.json(); if (j.s !== 'ok') throw new Error('MarketData: ' + (j.errmsg || j.s || r.status));
  const n = j.optionSymbol.length, out = []; for (let i = 0; i < n; i++) out.push({ name: j.optionSymbol[i], K: j.strike[i], type: j.side[i] === 'call' ? 'C' : 'P', expiry: j.expiration[i] * 1000, F: j.underlyingPrice?.[i],
    bid: j.bid[i] || 0, ask: j.ask[i] || 0, mid: j.mid?.[i], iv: j.iv?.[i], oi: j.openInterest?.[i] || 0, vol: j.volume?.[i] || 0, updated: (j.updated?.[i] || 0) * 1000 });
  return { rows: out, delayed: r.status === 203, src: 'MarketData.app' + (r.status === 203 ? ' (cached/delayed)' : '') };
}
async function fetchChainAV(sym) {
  const r = await fetch(`https://www.alphavantage.co/query?function=REALTIME_OPTIONS&symbol=${sym}&require_greeks=true&apikey=${encodeURIComponent(OPTCFG.key)}`);
  const j = await r.json(); if (!Array.isArray(j.data) || /premium|SAMPLE/i.test(j.message || '') || j.Information || j['Error Message']) throw new Error('Alpha Vantage: ' + (j.message || j.Information || j['Error Message'] || 'no data').slice(0, 160));
  const lim = Date.now() + OPTCFG.maxDays * 864e5;
  return { rows: j.data.map(o => ({ name: o.contractID, K: +o.strike, type: o.type === 'call' ? 'C' : 'P', expiry: etExpiryMs(o.expiration), F: null, bid: +o.bid || 0, ask: +o.ask || 0, mid: +o.mark || null,
    iv: o.implied_volatility != null ? +o.implied_volatility : null, oi: +o.open_interest || 0, vol: +o.volume || 0, updated: o.date ? Date.parse(o.date) : 0 })).filter(o => o.expiry <= lim), src: 'Alpha Vantage realtime' };
}
async function refreshOptions(force = false) {
  if (!OPTCFG.key) { const fc = typeof chainFromFeed === 'function' ? chainFromFeed() : [];
    if (fc.length) { S.opt = { ...S.opt, status: 'live', currency: 'USD', chain: fc, summaryT: Date.parse(S.feed.at), src: 'engine feed — ' + (S.feed.source || 'Nasdaq option book'), note: Q.usSession() !== 'RTH' ? 'US options market closed: quotes are from the last session.' : 'Nasdaq chain ≈15 min delayed (same source as your QuantSignal dashboard).' }; computeOptionsIntel(); return; }
    S.opt = { ...S.opt, status: 'not connected', chain: [], note: S.feed && !S.feed.error ? `The engine's last option chain for ${S.sym} was empty (source: ${S.feed.source || '—'}, ${ago(Date.parse(S.feed.at))}). It refreshes every engine cycle (Cboe full chain). Optional: a MarketData.app token or Alpha Vantage premium key below for real-time chains.` : 'Waiting for the engine feed (option chain). Optional: a MarketData.app token or Alpha Vantage premium key below for real-time chains.' }; return; }
  if (!force && S.opt.summaryT && Date.now() - S.opt.summaryT < OPTCFG.refresh * 1000) return;
  try {
    S.opt.status = 'loading'; const res = OPTCFG.provider === 'md' ? await fetchChainMD(S.sym) : await fetchChainAV(S.sym);
    const ref = S.mkt.index || S.mkt.mark || mid(); const now = Date.now(); const pc = pricer(); const chain = [];
    for (const o of res.rows) { const F = o.F || ref; if (!F || o.expiry <= now || Math.abs(o.K / F - 1) > 0.35) continue; const T = (o.expiry - now) / 864e5 / 365;
      const m = o.mid || (o.bid && o.ask ? (o.bid + o.ask) / 2 : 0); let iv = o.iv; if (!(iv > 0) && m > 0) iv = Q.impliedVolAmerican(m, F, o.K, T, o.type, pc.r, pc.q);
      chain.push({ ...o, F, mark: m, iv: iv || 0, minQty: 100, contractSize: 100, american: true }); }
    if (!chain.length) throw new Error('chain empty for ' + S.sym);
    const sess = Q.usSession(); const stale = sess !== 'RTH';
    S.opt = { ...S.opt, status: 'live', currency: 'USD', chain, summaryT: Date.now(), src: res.src, note: stale ? `US options market is ${sess}: quotes are from the last session and spreads may be wide/stale — hedge costs indicative until the open.` : (res.delayed ? 'Provider marked this response as cached/delayed.' : '') };
    computeOptionsIntel(); log(`Options chain: ${chain.length} contracts for ${S.sym} from ${res.src}`);
  } catch (e) { S.opt.status = 'error'; S.opt.note = e.message; log('Options: ' + e.message, 'err'); }
}
