import assert from 'node:assert/strict';
import { planGrid, tick } from '../src/engine/gridLogic';
import { recentre } from '../src/engine/restart';
import { autoSpotGridHoldingAmountRaw as held } from '../src/grid/autoSpotGrid';

const px = (usd: number, now: number) => ({ satsPerUnit: String((usd / 200) * 1e6), bchUsd: '200', now });
const { grid } = planGrid({ id: 'r', category: 'x', name: 'R', decimals: 2, min: '0.85', max: '1.15', intervals: 6, investmentSats: 500_000n, takeProfit: '15', stopLoss: '8' }, px(1, 0));
const out = recentre({ live: true, paused: true, pending: { side: 'sell', at: 0 }, grid }, px(0.99, 1));
assert.ok(!out.paused && !out.pending);
assert.equal(held(out.grid), held(grid));
assert.equal(out.grid.cashBalanceSats, grid.cashBalanceSats);
assert.equal(out.grid.investmentSats, grid.investmentSats);
assert.ok(Number(out.grid.lowPriceUsd) < 0.99 && Number(out.grid.highPriceUsd) > 0.99);
for (const l of out.grid.lots) assert.ok(BigInt(out.grid.levelPricesBch![l.sellLevelIndex]!) > BigInt(out.grid.lastPriceBchScaled!));
assert.equal(held(tick(out, px(0.99, 2)).state.grid), held(grid), 'no trade on the first check');
console.log('restart ok');
