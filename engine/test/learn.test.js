const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const OL = require('../outlook.js'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-'));
let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const K = ['opt', 'tape', 'lasthr', 'close', 'vwap', 'rel', 'pat', 'gamma'];
for (let d = 0; d < 26; d++) { const day = new Date(Date.UTC(2027, 0, 4 + d)).toISOString().slice(0, 10); const items = [];
  for (let i = 0; i < 30; i++) { const v = Object.fromEntries(K.map(k => [k, rnd() * 2 - 1])); const ret = 1.5 * v.close - 1.0 * v.opt + (rnd() - 0.5) * 2; // closing strength works, options flow is inverted, rest noise
    items.push({ t: 'T' + i, score: Math.round((v.opt * 20 + v.close * 15) / 35 * 100), drivers: K.map(k => ({ k, v: v[k], w: 10 })), outcome: { ret, hit: null } }); }
  fs.writeFileSync(path.join(dir, day + '.json'), JSON.stringify({ forDay: day, items })); }
const L = OL._learnFrom(dir);
assert(L.days === 26 && L.n === 780, 'counts'); assert(L.weights && L.weights.close > 0.3 && L.weights.opt < -0.2, 'learned signs ' + JSON.stringify(L.weights)); assert(L.active, 'should activate: ' + L.status);
const c = L.perDriver.find(p => p.k === 'close'); assert(c.auc > 0.6, 'driver auc');
console.log('learn OK:', L.status, JSON.stringify(L.learnedPct));
