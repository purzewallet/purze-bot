import * as g from '../grid/autoSpotGrid';
import { autoSpotGridPnlSummary } from '../grid/fromApp';
import type { Market, PaperState } from './paperGrid';

const short = (n: number) => n.toLocaleString('en-US', { maximumSignificantDigits: 5, useGrouping: false });

export const priceNow = (mk: Market, decimals: number) =>
  short(Number(g.marketPriceUsdScaledFromSatsPerUnit(mk.satsPerUnit, decimals, mk.bchUsd)) / 10 ** g.GRID_PRICE_DECIMALS);

/** USD when the BCH rate is known, otherwise sats. */
export const money = (sats: bigint, bchUsd?: string) => {
  if (!bchUsd) return `${sats} sats`;
  const usd = (Number(sats) / 1e8) * Number(bchUsd);
  return `${usd < 0 ? '-' : ''}$${Math.abs(usd).toFixed(Math.abs(usd) < 1 ? 4 : 2)}`;
};

export function statusCard(s: PaperState & { live?: boolean; paused?: boolean; lastError?: string }, bchUsd?: string): string {
  const { grid } = s;
  const state = grid.status !== 'active' ? '⏹ ended' : s.paused ? '⏸ paused' : '▶️ running';
  const p = autoSpotGridPnlSummary(grid);
  const price = bchUsd && grid.lastPriceBchScaled
    ? `$${short((Number(grid.lastPriceBchScaled) / 10 ** g.GRID_PRICE_DECIMALS) * Number(bchUsd))}` : 'pending';
  return [
    `${s.live ? '🔴 LIVE' : '📄 PAPER'} · ${grid.displayName} · ${state}`,
    `Range $${grid.lowPriceUsd} – $${grid.highPriceUsd} · ${grid.gridQuantity} intervals`,
    `Price: ${price}`,
    p ? `${p.totalSats < 0n ? '🔴' : '🟢'} P/L ${money(p.totalSats, bchUsd)} (${p.percent?.toFixed(2)}%)` : 'P/L: after the first price check',
    ...(grid.status === 'active' && !s.paused && grid.lastPnlSats !== undefined ? [`Last checked ${Math.max(0, Math.round((Date.now() - grid.updatedAt) / 1000))}s ago`] : []),
    ...(s.lastError ? [`⚠️ ${s.lastError}`] : []),
  ].join('\n');
}
