import assert from 'node:assert/strict';
import { createPaperGrid, tick } from '../src/engine/paperGrid';

const bchUsd = '200';
const at = (usd: number, now: number) => ({ satsPerUnit: String((usd / 200) * 1e6), bchUsd, now }); // 2 decimals: 100 units = 1 token
let s = createPaperGrid({ id: 't', category: 'x', name: 'MUSD', decimals: 2, min: '0.85', max: '1.15', intervals: 10, investmentSats: 5_000_000n, takeProfit: '10', stopLoss: '5' }, at(1.0, 0));
const run = (usd: number, now: number) => { const r = tick(s, at(usd, now)); s = JSON.parse(JSON.stringify(r.state, (_k, v) => typeof v === 'bigint' ? String(v) : v)); return r.events.join(); };
assert.match(run(0.965, 60_000), /BUY/);
assert.equal(run(0.965, 120_000), '');
assert.match(run(1.035, 180_000), /SELL/);
console.log('paper loop ok');

// A real pool price is sats / tokens with up to 24 decimals.
const long = { satsPerUnit: '3333.333333333333333333333333', bchUsd: '300.17', now: 0 };
let p = createPaperGrid({ id: 'l', category: 'x', name: 'RES', decimals: 2, min: '0.9', max: '1.1', intervals: 10, investmentSats: 5_000_000n, takeProfit: '10', stopLoss: '5' }, long);
for (const [satsPerUnit, now] of [['3313.123456789012345678901234', 60_000], ['3433.987654321098765432109876', 120_000]] as const) {
  const r = tick(p, { ...long, satsPerUnit, now });
  assert.ok(r.events.length, 'expected a paper trade');
  p = r.state;
}
console.log('long price ok');

// $1 at BCH $185.50, 15% range, 6 intervals: a one-level round still earns after both fees.
const px = (usd: number, now: number) => ({ satsPerUnit: String((usd / 185.5) * 1e6), bchUsd: '185.5', now });
let q = createPaperGrid({ id: 'f', category: 'x', name: 'F', decimals: 2, min: '0.85', max: '1.15', intervals: 6, investmentSats: 539_000n, takeProfit: '15', stopLoss: '8' }, px(1.0, 0));
const start = BigInt(q.grid.cashBalanceSats);
for (const [usd, now] of [[0.949, 60_000], [1.001, 120_000]] as const) { const r = tick(q, px(usd, now)); assert.ok(r.events.length, 'expected a fill'); q = r.state; }
assert.ok(BigInt(q.grid.cashBalanceSats) > start, 'round should net a gain');
console.log('fees ok, round gain', String(BigInt(q.grid.cashBalanceSats) - start), 'sats');

const { detailText } = await import('../src/engine/details');
const text = detailText(q.grid, '185.5');
assert.equal((q.grid as { history?: unknown[] }).history?.length, 3); // first buy, buy, sell
assert.match(text, /OPEN ORDERS[\s\S]*SELL[\s\S]*BUY at[\s\S]*TRADE HISTORY/);
console.log(text);
