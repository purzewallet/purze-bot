// Deletes old records: ended grids (and leftover paper grids) after 15 days, and old trade history on running grids.
import type { Logged } from './details';
import type { LiveState } from './live';

export const KEEP_MS = 15 * 24 * 60 * 60_000;

/** Running live grids are never removed: they hold the cost of tokens still in the wallet. */
export function cleanupPlan(states: LiveState[], now = Date.now()) {
  const cutoff = now - KEEP_MS;
  const remove: string[] = [];
  const update: LiveState[] = [];
  for (const s of states) {
    if (!s.live || s.grid.status !== 'active') {
      if (s.grid.updatedAt < cutoff) remove.push(s.grid.id);
      continue;
    }
    const history = (s.grid as Logged).history ?? [];
    const recent = history.filter((t) => t.at >= cutoff);
    if (recent.length < history.length) update.push({ ...s, grid: { ...s.grid, history: recent } as Logged });
  }
  return { remove, update };
}
