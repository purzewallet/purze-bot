import assert from 'node:assert/strict';
import { planGrid, tick } from '../src/engine/gridLogic';
import { entryPlan, planFrom, trade, type Fill, type LiveState } from '../src/engine/live';
import { seal, unseal, walletIdFor } from '../src/engine/wallet';

const px = (usd: number, now: number) => ({ satsPerUnit: String((usd / 200) * 1e6), bchUsd: '200', now });
const planned = planGrid({ id: 'l', category: 'x', name: 'L', decimals: 2, min: '0.85', max: '1.15', intervals: 6, investmentSats: 500_000n, takeProfit: '15', stopLoss: '8' }, px(1, 0)).grid;
let saved: LiveState[] = [];
const save = async (s: LiveState) => { saved.push(s); };
const filled = (supplyRaw: string, demandRaw: string): Fill => ({ kind: 'filled', transactionIds: ['abc'], supplyRaw, demandRaw, feeSats: '640' });

let s: LiveState = { live: true, grid: { ...planned, lots: [], cashBalanceSats: '500000' } };
let r = await trade(s, entryPlan(planned, px(1, 0)), async () => filled('250000', '49'), save);
assert.equal(saved[0].pending?.side, 'buy', 'pending is saved before executing');
assert.equal(r.state.grid.cashBalanceSats, String(500_000 - 250_640));
assert.deepEqual(r.txids, ['abc']);
assert.match(r.message, /Tx abc/);
s = r.state;

const mk = px(0.949, 60_000);
const plan = planFrom(s.grid, tick(s, mk).state.grid, mk)!;
assert.equal(plan.side, 'buy');
r = await trade(s, plan, async () => ({ kind: 'waiting', message: 'price' }), save);
assert.equal(r.state, s, 'nothing booked when not filled');

const boom = Object.assign(new Error('timeout'), { name: 'LimitOrderBroadcastError', transactionIds: [] });
r = await trade(s, plan, async () => { throw boom; }, save);
assert.ok(r.state.paused && r.state.pending);
assert.equal(r.state.pending.reason, 'timeout');
assert.match(r.message, /Error: timeout/);

assert.equal(unseal(seal('secret words', 'k'.repeat(16)), 'k'.repeat(16)), 'secret words');
assert.throws(() => unseal(seal('a', 'k'.repeat(16)), 'z'.repeat(16)));
assert.match(walletIdFor(`${'abandon '.repeat(11)}about`), /m\/44'\/145'\/0'\/0\/0$/);
assert.throws(() => walletIdFor('hello'));
console.log('live logic ok');
process.exit(0);
