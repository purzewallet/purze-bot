// Restarts a stuck grid after the owner confirms the trade never happened. Nothing is bought or sold here.
import * as g from '../grid/autoSpotGrid';
import * as m from '../grid/limitOrderMath';
import type { Market } from './gridLogic';
import type { LiveState } from './live';

/** Same width and intervals, centred on the current price. Tokens, BCH and invested amount are kept. */
export function recentre(s: LiveState, mk: Market): LiveState {
  const old = s.grid;
  const scale = g.GRID_PRICE_DECIMALS;
  const lo = Number(old.lowPriceUsd), hi = Number(old.highPriceUsd);
  const percent = Math.min(90, Math.max(1, Math.round(((hi - lo) / (hi + lo)) * 100)));
  const usd = g.marketPriceUsdScaledFromSatsPerUnit(mk.satsPerUnit, old.decimals, mk.bchUsd);
  const range = g.suggestAutoSpotGridPriceRange(usd, percent);
  const levels = g.calculateGridLevels(range.lowPriceUsdScaled, range.highPriceUsdScaled, old.gridQuantity);
  const top = old.gridQuantity;
  const first = Math.max(1, levels.findIndex((p) => p > usd));

  // Each held lot gets its own sell level: the lowest one above the price that also covers its cost and fees.
  let next = first;
  const holding = old.lots.filter((l) => l.status === 'holding').sort((a, b) => a.sellLevelIndex - b.sellLevelIndex);
  const moved = new Map(holding.map((l) => {
    const covers = (i: number) => {
      const gross = (g.tokenAmountValueSats(BigInt(l.amountRaw), mk.satsPerUnit) * levels[i]!) / usd;
      return (gross * 9970n) / 10000n - 640n >= BigInt(l.costSats);
    };
    let i = next;
    while (i < top && !covers(i)) i++;
    next = Math.min(top, i + 1);
    return [l.id, i] as const;
  }));

  const grid = {
    ...old,
    lowPriceUsd: m.formatFixedDecimal(range.lowPriceUsdScaled, scale),
    highPriceUsd: m.formatFixedDecimal(range.highPriceUsdScaled, scale),
    levelPricesBch: levels.map((l) => g.gridPriceBchScaledFromUsd(l, mk.bchUsd).toString()),
    lastPriceBchScaled: m.marketPriceBchScaledFromSatsPerUnit(mk.satsPerUnit, old.decimals).toString(),
    initialSellLevelIndices: [...moved.values()],
    lots: old.lots.map((l) => (moved.has(l.id) ? { ...l, buyLevelIndex: null, sellLevelIndex: moved.get(l.id)! } : l)),
    updatedAt: mk.now,
  };
  return { ...s, grid, paused: false, pending: undefined, guard: undefined, lastError: undefined };
}
