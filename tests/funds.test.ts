import assert from 'node:assert/strict';
import { reservedSats, roundTooSmall, PRESETS } from '../src/engine/funds';

const s = (cash: string, live = true, status = 'active') => ({ live, grid: { cashBalanceSats: cash, status } }) as any;
assert.equal(reservedSats([]), 0n);
assert.equal(reservedSats([s('500000'), s('200000'), s('900', false), s('900', true, 'cancelled')]), 720_000n);
assert.equal(reservedSats([s('-20000')]), 0n);
assert.equal(roundTooSmall(200_000n, 92, 108, 6), true);
assert.equal(roundTooSmall(100_000_000n, 92, 108, 6), false);
assert.ok(PRESETS.every((p) => p.intervals >= 2));
console.log('funds ok');
