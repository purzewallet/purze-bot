// Money rules for the bot: the fee buffer, what running live grids have claimed, and the bot's own presets.
import type { LiveState } from './live';

/** Same buffer Purze keeps per grid (AUTO_GRID_INITIAL_FEE_BUFFER_SATS). It is part of the amount you enter. */
export const FEE_BUFFER_SATS = 10_000n;

/** BCH that running live grids may still spend: their remaining cash plus one fee buffer each. */
export function reservedSats(states: LiveState[]): bigint {
  return states
    .filter((s) => s.live && s.grid.status === 'active')
    .reduce((sum, s) => {
      const claim = BigInt(s.grid.cashBalanceSats) + FEE_BUFFER_SATS;
      return claim > 0n ? sum + claim : sum;
    }, 0n);
}

/** Tighter than Purze's presets (±8/15/30%). About 2.7–3% between levels, so a round can still beat its fees. */
export const PRESETS = [
  { id: 'mild', label: 'Mild', rangePercent: 4, intervals: 3, takeProfitPercent: '3', stopLossPercent: '3' },
  { id: 'balanced', label: 'Balanced', rangePercent: 8, intervals: 6, takeProfitPercent: '5', stopLossPercent: '4' },
  { id: 'risk', label: 'Risk taker', rangePercent: 15, intervals: 10, takeProfitPercent: '10', stopLossPercent: '7' },
] as const;

/** Rough check: does one level's buy and sell, after 0.3% pool fees, cover two miner fees? */
export function roundTooSmall(investmentSats: bigint, low: number, high: number, intervals: number): boolean {
  const perLevel = Number(investmentSats / 2n) / intervals;
  const step = (high - low) / intervals / ((high + low) / 2);
  return perLevel * (step - 0.006) < 2 * 640; // 640 sats: assumed miner fee per trade
}
