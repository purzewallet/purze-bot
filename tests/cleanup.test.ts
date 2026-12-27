import assert from 'node:assert/strict';
import { cleanupPlan, KEEP_MS } from '../src/engine/cleanup';

const now = 100 * KEEP_MS;
const old = now - KEEP_MS - 1;
const s = (id: string, status: string, updatedAt: number, live = true, history: { at: number }[] = []) => ({ live, grid: { id, status, updatedAt, history } }) as any;
const r = cleanupPlan([
  s('ended-old', 'cancelled', old), s('ended-new', 'completed', now), s('paper-old', 'active', old, false),
  s('running', 'active', old, true, [{ at: old }, { at: now }]),
], now);
assert.deepEqual(r.remove, ['ended-old', 'paper-old']);
assert.deepEqual(r.update.map((x: any) => [x.grid.id, x.grid.history]), [['running', [{ at: now }]]]);
console.log('cleanup ok');
