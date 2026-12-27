// Turns a grid decision into a real Cauldron order, and books only what actually filled.
import * as g from '../grid/autoSpotGrid';
import * as m from '../grid/limitOrderMath';
import { makeAutoGridLots } from '../grid/fromApp';
import type { Market, GridState } from './gridLogic';
import { record } from './details';
import { stuckText, type Pending } from './stuck';

export const TOLERANCE_BPS = 100;
export const EXIT_SLIPPAGE_BPS = 300;
export const txUrl = (id: string) => `https://toknsight.pages.dev/tx/${id}`;
const shortIds = (ids: string[]) => ids.map((id) => `Tx ${id.slice(0, 8)}…${id.slice(-6)}`).join('\n');

export type Plan = { side: 'buy' | 'sell'; amountRaw: bigint; limit: bigint; levelIndex?: number; lotId?: string; exit?: boolean };
export type Fill = { kind: 'filled'; transactionIds: string[]; supplyRaw: string; demandRaw: string; feeSats: string } | { kind: 'waiting'; message: string };
export type Execute = (order: m.LimitOrder) => Promise<Fill>;

const marketBch = (mk: Market, decimals: number) => m.marketPriceBchScaledFromSatsPerUnit(mk.satsPerUnit, decimals);
export const entryPlan = (grid: g.AutoSpotGrid, mk: Market): Plan => ({
  side: 'buy', amountRaw: BigInt(grid.initialBuyAmountRaw), limit: g.autoSpotGridTradeLimitPrice('buy', marketBch(mk, grid.decimals), TOLERANCE_BPS),
});
export const exitPlan = (grid: g.AutoSpotGrid, mk: Market): Plan => ({
  side: 'sell', exit: true, amountRaw: g.autoSpotGridHoldingAmountRaw(grid), limit: (marketBch(mk, grid.decimals) * BigInt(10_000 - EXIT_SLIPPAGE_BPS)) / 10_000n,
});

/** What the tick decided, read from the difference between the two states. */
export function planFrom(before: g.AutoSpotGrid, after: g.AutoSpotGrid, mk: Market): Plan | null {
  if (after.status !== 'active') return g.autoSpotGridHoldingAmountRaw(before) > 0n ? exitPlan(before, mk) : null;
  const level = (side: 'buy' | 'sell', i: number) => g.autoSpotGridTradeLimitPrice(side, BigInt(before.levelPricesBch![i]), TOLERANCE_BPS);
  const bought = after.lots.find((l) => l.status === 'holding' && !before.lots.some((x) => x.id === l.id) && l.buyLevelIndex !== null);
  const sold = before.lots.find((l) => l.status === 'holding' && !after.lots.some((x) => x.id === l.id && x.status === 'holding'));
  if (sold) return { side: 'sell', amountRaw: BigInt(sold.amountRaw), limit: level('sell', sold.sellLevelIndex), levelIndex: sold.sellLevelIndex, lotId: sold.id };
  if (bought) return { side: 'buy', amountRaw: BigInt(bought.amountRaw), limit: level('buy', bought.buyLevelIndex!), levelIndex: bought.buyLevelIndex! };
  return null;
}

export function orderFor(grid: g.AutoSpotGrid, p: Plan): m.LimitOrder {
  return {
    id: `${grid.id}-${Date.now()}`, walletName: 'bot', category: grid.category, displayName: grid.displayName, decimals: grid.decimals,
    side: p.side, amountRaw: p.amountRaw.toString(), amountText: m.formatFixedDecimal(p.amountRaw, grid.decimals),
    limitPriceBch: m.formatFixedDecimal(p.limit, m.LIMIT_PRICE_DECIMALS), status: 'active', createdAt: Date.now(), updatedAt: Date.now(), transactionIds: [],
  };
}

/** Books a real fill on the grid. The miner fee is added to a buy and taken from a sell. */
export function applyFill(grid: g.AutoSpotGrid, p: Plan, fill: Extract<Fill, { kind: 'filled' }>): g.AutoSpotGrid {
  const supply = BigInt(fill.supplyRaw), demand = BigInt(fill.demandRaw), fee = BigInt(fill.feeSats), ids = fill.transactionIds;
  const next = { ...grid, updatedAt: Date.now(), transactionIds: [...grid.transactionIds, ...ids] };
  if (p.side === 'buy') {
    const cost = supply + fee;
    next.cashBalanceSats = (BigInt(grid.cashBalanceSats) - cost).toString();
    next.lots = p.levelIndex === undefined
      ? makeAutoGridLots(demand, cost, grid.initialSellLevelIndices, ids)
      : [...grid.lots, { id: `${grid.id}-${Date.now()}`, buyLevelIndex: p.levelIndex, sellLevelIndex: p.levelIndex + 1, amountRaw: demand.toString(), costSats: cost.toString(), status: 'holding' as const, buyTransactionIds: ids }];
    return next;
  }
  const proceeds = demand > fee ? demand - fee : 0n;
  next.lots = g.sellFromAutoSpotGridLots(grid.lots, supply, proceeds, ids, p.lotId);
  next.cashBalanceSats = (BigInt(grid.cashBalanceSats) + proceeds).toString();
  if (p.exit && g.autoSpotGridHoldingAmountRaw(next) === 0n) next.status = 'completed';
  return next;
}

export type LiveState = GridState & { live?: boolean; paused?: boolean; lastError?: string; pending?: Pending };

/**
 * Saves "pending" before anything can be broadcast. If the outcome is unknown (broadcast error, or a crash),
 * pending stays and the grid is paused: it is never retried automatically.
 */
export async function trade(state: LiveState, plan: Plan, execute: Execute, save: (s: LiveState) => Promise<void>):
  Promise<{ state: LiveState; message: string; filled: boolean; txids?: string[] }> {
  await save({ ...state, pending: { side: plan.side, at: Date.now() } });
  let fill: Fill;
  try { fill = await execute(orderFor(state.grid, plan)); }
  catch (e) {
    const reason = e instanceof Error ? e.message : 'Trade failed';
    if (e instanceof Error && e.name === 'LimitOrderBroadcastError') {
      const ids = (e as Error & { transactionIds?: string[] }).transactionIds ?? [];
      const pending: Pending = { side: plan.side, at: Date.now(), reason, txids: ids, amount: `${m.formatFixedDecimal(plan.amountRaw, state.grid.decimals)} ${state.grid.displayName}` };
      const stuck = { ...state, paused: true, pending };
      await save(stuck);
      return { state: stuck, filled: false, txids: ids, message: stuckText(state.grid.displayName, pending) };
    }
    await save(state);
    throw new Error(reason);
  }
  if (fill.kind === 'waiting') { await save(state); return { state, filled: false, message: fill.message }; }
  const done = { ...state, pending: undefined, grid: record(state.grid, applyFill(state.grid, plan, fill), fill.transactionIds) };
  await save(done);
  return { state: done, filled: true, txids: fill.transactionIds, message: `🔴 LIVE ${plan.side.toUpperCase()} ${state.grid.displayName}\n${shortIds(fill.transactionIds)}` };
}
