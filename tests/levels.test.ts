import assert from 'node:assert/strict';
import { calculateGridLevels } from '../src/grid/autoSpotGrid';
import { formatFixedDecimal, parseFixedDecimal } from '../src/grid/limitOrderMath';

// MUSD 0.85-1.15, 10 intervals
const levels = calculateGridLevels(parseFixedDecimal('0.85', 8), parseFixedDecimal('1.15', 8), 10);
assert.deepEqual(levels.map((l) => Number(formatFixedDecimal(l, 8))),
  [0.85, 0.88, 0.91, 0.94, 0.97, 1, 1.03, 1.06, 1.09, 1.12, 1.15]);
console.log('levels ok');
