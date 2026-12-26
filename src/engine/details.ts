import * as g from '../grid/autoSpotGrid';
import * as m from '../grid/limitOrderMath';

export type Past = { at: number; side: 'buy' | 'sell'; amountRaw: string; sats: string; txids: string[] };
export type Logged = g.AutoSpotGrid & { history?: Past[] };

/** Adds what changed between two versions of a grid to its history (kept on the grid, so every save carries it). */
export function record(before: g.AutoSpotGrid, after: g.AutoSpotGrid, txids: string[] = [], at = Date.now()): Logged {
  const amount = g.autoSpotGridHoldingAmountRaw(after) - g.autoSpotGridHoldingAmountRaw(before);
  if (amount === 0n) return after;
  const cash = BigInt(after.cashBalanceSats) - BigInt(before.cashBalanceSats);
  const past: Past = { at, side: amount > 0n ? 'buy' : 'sell', amountRaw: String(amount > 0n ? amount : -amount), sats: String(cash < 0n ? -cash : cash), txids };
  return { ...after, history: [...((before as Logged).history ?? []), past].slice(-50) };
}

const short = (n: number) => n.toLocaleString('en-US', { maximumSignificantDigits: 5, useGrouping: false });
const when = (at: number) => new Date(at).toLocaleString('en-US', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function detailText(grid: Logged, bchUsd?: string): string {
  const scale = 10 ** g.GRID_PRICE_DECIMALS;
  const rate = Number(bchUsd);
  const levels = (grid.levelPricesBch ?? []).map(BigInt);
  const price = (p: bigint) => (bchUsd ? `$${short((Number(p) / scale) * rate)}` : `${short(Number(p) / scale)} BCH`);
  const tokens = (raw: bigint | string) => m.formatFixedDecimal(BigInt(raw), grid.decimals);
  const usd = (sats: string) => (bchUsd ? `$${((Number(sats) / 1e8) * rate).toFixed(4)}` : `${sats} sats`);
  const held = grid.lots.filter((l) => l.status === 'holding');
  const now = BigInt(grid.lastPriceBchScaled ?? 0);

  const sells = [...held].sort((a, b) => b.sellLevelIndex - a.sellLevelIndex)
    .map((l) => `🔴 SELL ${tokens(l.amountRaw)} at ${price(levels[l.sellLevelIndex])}`);
  const buys = levels.map((p, i) => ({ p, i }))
    .filter(({ p, i }) => i < grid.gridQuantity && (now === 0n || p < now) && !held.some((l) => l.buyLevelIndex === i))
    .reverse().map(({ p }) => `🟢 BUY at ${price(p)}`);
  const history = [...(grid.history ?? [])].reverse().slice(0, 10)
    .map((t) => `${when(t.at)} · ${t.side.toUpperCase()} ${tokens(t.amountRaw)} · ${usd(t.sats)}${t.txids.length ? ` · ${t.txids[0].slice(0, 8)}` : ''}`);

  return [
    `📋 ${grid.displayName}`,
    now > 0n ? `Price: ${price(now)}` : 'Price: pending',
    '', 'OPEN ORDERS', ...(sells.length ? sells : ['No tokens to sell']), ...(buys.length ? buys : ['No buy level below the price']),
    'The bot watches these prices; they are not orders on-chain.',
    '', 'TRADE HISTORY (newest first)', ...(history.length ? history : ['No trades recorded yet. Trades made before this update are not listed.']),
  ].join('\n');
}

/** Newest first, including transactions made before history was kept. */
export const recentTxids = (grid: Logged) => [...grid.transactionIds].reverse().filter((id) => id !== 'paper').slice(0, 5);
