import * as g from '../grid/autoSpotGrid';
import * as m from '../grid/limitOrderMath';
import type { Market, GridState } from './gridLogic';
import { stuckText, type Pending } from './stuck';

const short = (n: number) => n.toLocaleString('en-US', { maximumSignificantDigits: 5, useGrouping: false });

export const priceNow = (mk: Market, decimals: number) =>
  short(Number(g.marketPriceUsdScaledFromSatsPerUnit(mk.satsPerUnit, decimals, mk.bchUsd)) / 10 ** g.GRID_PRICE_DECIMALS);

/** USD when the BCH rate is known, otherwise sats. */
export const money = (sats: bigint, bchUsd?: string) => {
  if (!bchUsd) return `${sats} sats`;
  const usd = (Number(sats) / 1e8) * Number(bchUsd);
  return `${usd < 0 ? '-' : ''}$${Math.abs(usd).toFixed(Math.abs(usd) < 1 ? 4 : 2)}`;
};

export function statusCard(s: GridState & { live?: boolean; paused?: boolean; lastError?: string; pending?: Pending }, bchUsd?: string): string {
  const { grid } = s;
  const active = grid.status === 'active';
  const state = !active ? '⏹ ended' : s.paused ? '⏸ paused' : '▶️ running';
  const priceBch = grid.lastPriceBchScaled ? Number(grid.lastPriceBchScaled) / 10 ** g.GRID_PRICE_DECIMALS : undefined;
  const raw = g.autoSpotGridHoldingAmountRaw(grid);
  const cash = BigInt(grid.cashBalanceSats);
  const invested = BigInt(grid.investmentSats);
  const value = priceBch === undefined ? undefined : BigInt(Math.round((Number(raw) / 10 ** grid.decimals) * priceBch * 1e8));
  // Worked out from the lines above it, so holding + BCH - invested always equals P/L.
  const pnl = value === undefined ? undefined : value + cash - invested;
  const bch = (sats: bigint) => `${sats < 0n ? '-' : ''}${m.formatFixedDecimal(sats < 0n ? -sats : sats, 8)} BCH${bchUsd ? ` (${money(sats, bchUsd)})` : ''}`;
  const stalled = active && !s.paused && Date.now() - grid.updatedAt > 3 * 60_000;
  return [
    `${grid.displayName} · ${state}`,
    `Holding: ${m.formatFixedDecimal(raw, grid.decimals)} ${grid.displayName}${value === undefined ? '' : ` ≈ ${bch(value)}`}`,
    `BCH: ${bch(cash)}`,
    `Invested: ${bch(invested)}`,
    pnl === undefined ? 'P/L: after the next price check'
      : `${pnl < 0n ? '🔴' : '🟢'} P/L ${money(pnl, bchUsd)} (${((Number(pnl) / Number(invested)) * 100).toFixed(2)}%)`,
    `Price: ${priceBch !== undefined && bchUsd ? `$${short(priceBch * Number(bchUsd))}` : 'pending'}`,
    `Range $${grid.lowPriceUsd} – $${grid.highPriceUsd} · ${grid.gridQuantity} intervals`,
    ...(stalled ? [`⚠️ No price check for ${Math.round((Date.now() - grid.updatedAt) / 60_000)} min`] : []),
    ...(active && s.paused && s.pending ? ['', stuckText(grid.displayName, s.pending)] : []),
    ...(s.lastError ? [`⚠️ ${s.lastError}`] : []),
  ].join('\n');
}
