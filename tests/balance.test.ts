import assert from 'node:assert/strict';
import { holdings } from '../src/engine/balance';
const r = holdings([{ satoshis: 5000n }, { satoshis: 1000n, token: { category: 'a', amount: 7n } }, { satoshis: 1000n, token: { category: 'a', amount: 3n } }, { satoshis: 1000n, token: { category: 'n', amount: 0n } }]);
assert.equal(r.spendableSats, 5000n);
assert.deepEqual([...r.tokens], [['a', 10n]]);
console.log('balance ok');
