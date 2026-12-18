// Offline test: fake Nasdaq option book + Yahoo bars, run one engine cycle, check the feed.
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mmeng-'));
process.env.OUT_DIR = tmp + '/out'; process.env.HIST_DIR = tmp + '/hist'; process.env.STATE_DIR = tmp + '/state'; process.env.DATA_DIR = tmp + '/lg'; process.env.MM_TICKERS = 'NVDA';
const { nyParts } = require('../vendor/simbroker'); const MM = require('../../src/core.js');
const S = 137.5, now = Date.now();
const exps = [7, 14, 35].map(d => new Date(now + d * 864e5));
const mon = ['January','February','March','April','May','June','July','August','September','October','November','December'];
function nasdaq() { const rows = []; for (const e of exps) { rows.push({ expirygroup: `${mon[e.getUTCMonth()]} ${e.getUTCDate()}, ${e.getUTCFullYear()}` });
  for (let K = 110; K <= 165; K += 2.5) { const T = (e - now) / 864e5 / 365; const c = MM.bs(S, K, T, 0.5, 'C').price, p = MM.bs(S, K, T, 0.5, 'P').price;
    const coi = K >= S ? 4000 * Math.exp(-((K - 145) ** 2) / 60) + 200 : 300, poi = K <= S ? 1500 * Math.exp(-((K - 125) ** 2) / 60) + 100 : 100; // call-heavy -> +GEX
    rows.push({ strike: String(K), expiryDate: `${mon[e.getUTCMonth()].slice(0,3)} ${e.getUTCDate()}`, c_Openinterest: String(Math.round(coi)), c_Volume: '120', c_Bid: (c * 0.98).toFixed(2), c_Ask: (c * 1.02 + 0.01).toFixed(2), c_Last: c.toFixed(2),
      p_Openinterest: String(Math.round(poi)), p_Volume: '90', p_Bid: (p * 0.98).toFixed(2), p_Ask: (p * 1.02 + 0.01).toFixed(2), p_Last: p.toFixed(2) }); } }
  return { data: { lastTrade: `LAST TRADE: $${S} (AS OF ...)`, table: { rows } } }; }
function yahooDaily() { const ts = [], o = [], h = [], l = [], c = [], v = []; let px = 100; const seen = new Set();
  for (let d = 730; d >= 0; d--) { const base = now - d * 864e5; const p = nyParts(base); if (!p.trading || seen.has(p.day)) continue; seen.add(p.day); const r = (Math.random() - 0.49) * 0.04, nx = px * (1 + r);
    ts.push(Math.floor((base - (p.mins - 570) * 60e3) / 1000)); o.push(px); c.push(nx); h.push(Math.max(px, nx) * 1.01); l.push(Math.min(px, nx) * 0.99); v.push(Math.round(1e6 * (1 + Math.random()))); px = nx; }
  return { chart: { result: [{ timestamp: ts, indicators: { quote: [{ open: o, high: h, low: l, close: c, volume: v }] } }] } }; }
function yahoo(interval, range) { if (interval === '1d') return yahooDaily(); const ts = [], o = [], h = [], l = [], c = [], v = []; const step = interval === '5m' ? 300 : 60; const days = range === '60d' ? 40 : 1;
  const today = nyParts(now).day; let px = 130;
  for (let d = days - 1; d >= 0; d--) { const base = now - d * 864e5; const p = nyParts(base); if (!p.trading && d) continue;
    const dayStart = base - (p.mins - 570) * 60e3; const end = d === 0 ? Math.min(base, dayStart + 390 * 60e3) : dayStart + 390 * 60e3;
    for (let t = dayStart; t < end; t += step * 1000) { const r = (Math.random() - 0.48) * 0.002; const nx = px * (1 + r); ts.push(Math.floor(t / 1000)); o.push(px); c.push(nx); h.push(Math.max(px, nx) * 1.0005); l.push(Math.min(px, nx) * 0.9995); v.push(Math.round(5000 + Math.random() * 5000)); px = nx; } }
  return { chart: { result: [{ timestamp: ts, indicators: { quote: [{ open: o, high: h, low: l, close: c, volume: v }] } }] } }; }
function cboe() { const opts = []; for (const e of exps) { const ymd = e.toISOString().slice(2, 10).replace(/-/g, ''); for (let K = 110; K <= 165; K += 2.5) { const T = (e - now) / 864e5 / 365;
    for (const cp of ['C', 'P']) { const px = MM.bs(S, K, T, 0.5, cp).price; const oi = cp === 'C' ? (K >= S ? 4000 * Math.exp(-((K - 145) ** 2) / 60) + 200 : 300) : (K <= S ? 1500 * Math.exp(-((K - 125) ** 2) / 60) + 100 : 100);
      opts.push({ option: `NVDA${ymd}${cp}${String(Math.round(K * 1000)).padStart(8, '0')}`, bid: +(px * 0.98).toFixed(2), ask: +(px * 1.02 + 0.01).toFixed(2), iv: 0.5, open_interest: Math.round(oi), volume: 100, last_trade_price: +px.toFixed(2) }); } } }
  return { timestamp: new Date().toISOString(), data: { symbol: 'NVDA', current_price: S, options: opts } }; }
function yv7(dateQ) { const ds = exps.map(e => Math.floor(e / 1000)); const d = dateQ ? +dateQ : ds[0]; const e = new Date(d * 1000); const T = (e - now) / 864e5 / 365; const calls = [], puts = [];
  for (let K = 110; K <= 165; K += 2.5) { const c = MM.bs(S, K, T, 0.5, 'C').price, p = MM.bs(S, K, T, 0.5, 'P').price;
    calls.push({ strike: K, bid: c * 0.98, ask: c * 1.02 + 0.01, lastPrice: global.__cyc2 ? c * 1.02 + 0.01 : c, impliedVolatility: 0.5, openInterest: K >= S ? Math.round(4000 * Math.exp(-((K - 145) ** 2) / 60) + 200) : 300, volume: global.__cyc2 ? 520 : 120 });
    puts.push({ strike: K, bid: p * 0.98, ask: p * 1.02 + 0.01, lastPrice: p, impliedVolatility: 0.5, openInterest: K <= S ? Math.round(1500 * Math.exp(-((K - 125) ** 2) / 60) + 100) : 100, volume: 90 }); }
  return { optionChain: { result: [{ quote: { regularMarketPrice: S }, expirationDates: ds, options: [{ expirationDate: d, calls, puts }] }] } }; }
const YMODE = process.env.YMODE || 'yahoo';
global.fetch = async (url) => { const u0 = String(url);
  if (u0.includes('fc.yahoo.com')) return { ok: false, status: 404, headers: { get: () => 'A3=abc; Path=/', getSetCookie: () => ['A3=abc; Path=/'] }, text: async () => '' };
  if (u0.includes('getcrumb')) return YMODE === 'yahoo' ? { ok: true, status: 200, text: async () => 'crumb123', headers: { get: () => null } } : { ok: false, status: 403, text: async () => '', headers: { get: () => null } };
  if (u0.includes('/v7/finance/options/')) { const d = /date=(\d+)/.exec(u0); return { ok: true, status: 200, json: async () => yv7(d && d[1]), headers: { get: () => null } }; } const u = String(url); const body = u.includes('cdn.cboe.com/api/global/delayed_quotes/options') ? cboe() : u.includes('api.nasdaq.com') && u.includes('option-chain') ? nasdaq() : u.includes('/v8/finance/chart/') ? yahoo(/interval=(\w+)/.exec(u)[1], /range=(\w+)/.exec(u)[1]) : null;
  return { ok: !!body, status: body ? 200 : 404, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => null, getSetCookie: () => [] } }; };
(async () => {
  const eng = require('../run.js'); await eng.cycle(); global.__cyc2 = true; const idx = await eng.cycle();
  const f = JSON.parse(fs.readFileSync(tmp + '/out/feed/NVDA.json'));
  assert(!idx.errors.NVDA, JSON.stringify(idx.errors));
  assert(f.gex && f.gex.norm > 0.1, 'call-heavy book -> positive GEX norm: ' + JSON.stringify(f.gex));
  assert(f.map.callWall >= 140 && f.map.putWall <= 130, JSON.stringify([f.map.callWall, f.map.putWall]));
  assert(['PINNED', 'AMPLIFIED', 'OTHER'].includes(f.map.terrain));
  assert(f.chain.length > 50 && f.chain[0].length === 8);
  assert(f.expiries && f.expiries.length >= 1);
  if (nyParts(now).trading && nyParts(now).mins > 580 && nyParts(now).mins < 960) { assert(f.flow && f.flow.rvol5 > 0, 'rvol ' + JSON.stringify(f.flow)); assert(f.gai && f.gai.up && f.gai.down); }
  assert(fs.existsSync(tmp + '/out/feed/NVDA.bars5.json'));
  // next-day outlook: stats always; live + freeze + outcome scoring via a forced 15:50 ET run
  assert(fs.existsSync(tmp + '/out/feed/outlook-stats.json'), 'outlook-stats');
  const OL = require('../outlook.js'); const np0 = nyParts(now); const outs = new Map([['NVDA', f]]);
  if (f.flow && f.flow.rows && f.flow.rows.length) {
    const fakeNp = { ...np0, trading: true, mins: 950 }; const hist = tmp + '/history'; const prevDay = OL.DAILY.data.get('NVDA').filter(b => b.day < np0.day).slice(-2)[0].day;
    fs.mkdirSync(hist + '/outlook', { recursive: true }); fs.writeFileSync(hist + '/outlook/' + prevDay + '.json', JSON.stringify({ forDay: prevDay, nextDay: 'x', final: true, items: [{ t: 'NVDA', score: 30, em: { sd: 1 } }] }));
    const r = await OL.run({ outs, tickers: ['NVDA'], yahoo: async (s, rg, iv) => { throw new Error('cached'); }, np: fakeNp, OUT: tmp + '/out', HIST: hist });
    assert(r.froze, 'froze at 15:50'); const fr = JSON.parse(fs.readFileSync(hist + '/outlook/' + np0.day + '.json')); const it = fr.items[0];
    assert(it && it.t === 'NVDA' && Number.isFinite(it.score) && it.drivers.length >= 4 && it.em && it.em.sd > 0 && it.levels.length >= 4, 'outlook item ' + JSON.stringify(it).slice(0, 400));
    const st = JSON.parse(fs.readFileSync(tmp + '/out/feed/outlook-stats.json')); assert(st.total.scored >= 1 && st.days.length >= 2, 'outcome scored ' + JSON.stringify(st.total));
    assert(fs.existsSync(tmp + '/out/feed/outlook-final.json'));
    console.log('outlook OK:', it.label, it.score, it.conf, 'em ±' + it.em.sd, it.em.src, 'ML', JSON.stringify(st.ml).slice(0, 160)); }
  assert(f.source.startsWith(process.env.YMODE === 'cboe' ? 'Cboe' : 'Yahoo'), 'source: ' + f.source); assert(f.chain.length > 100, 'multi-expiry chain ' + f.chain.length); assert(f.expTab.length >= 2 && f.expTab[0].net > 0 && f.expTab[0].lo < S && f.expTab[0].hi > S, JSON.stringify(f.expTab[0])); assert(f.gexLog.length >= 1); if (process.env.YMODE !== 'cboe') { assert(f.optFlow && !f.optFlow.warming && f.optFlow.cycle.callAsk > 0 && f.optFlow.cycle.net > 0, JSON.stringify(f.optFlow && f.optFlow.cycle)); console.log('optflow', JSON.stringify(f.optFlow.cycle), JSON.stringify(f.optFlow.top[0])); }
  console.log('engine OK:', JSON.stringify({ gex: f.gex.norm, terrain: f.map.terrain, flip: f.map.flip, cw: f.map.callWall, pw: f.map.putWall, rvol: f.flow && f.flow.rvol5, gaiUp: f.gai && f.gai.up.verdict, src: f.source, contracts: f.chain.length, iv: f.iv }));
})().catch(e => { console.error('FAIL', e); process.exit(1); });
