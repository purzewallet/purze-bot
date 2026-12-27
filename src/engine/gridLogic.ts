// Decides what a grid should do at a price. No wallet, no keys, no broadcast: live.ts turns a decision into a real order.
// Trigger rules follow Purze checkAutoSpotGrid.
import * as g from '../grid/autoSpotGrid';
import * as m from '../grid/limitOrderMath';
import { gridBelowFloor, gridDropGuard, type GridDropGuard } from '../grid/gridSafety';
import { makeAutoGridLots } from '../grid/fromApp';
import { record } from './details';

const FEE_BPS = 30n; // estimate used when deciding; real fills are booked by live.ts; price impact is ignored
/** Per fill, as paid by a real Purze mainnet grid sell (txid 02859983…875153). Real fees vary with transaction size. */
export const MINER_FEE_SATS = 640n;
/** What is left of a buy budget for tokens once both fees are set aside. */
const spendable = (budget: bigint) => (budget > MINER_FEE_SATS ? ((budget - MINER_FEE_SATS) * 10000n) / (10000n + FEE_BPS) : 0n);
const hundredths = (s: string) => m.parseFixedDecimal(s, 2);
const value = (raw: bigint, satsPerUnit: string, side: 'buy' | 'sell') => {
  // Pool prices carry up to 24 decimals, so use Purze's exact ratio maths rather than a fixed scale.
  const gross = g.tokenAmountValueSats(raw, satsPerUnit);
  if (raw <= 0n) return 0n;
  if (side === 'buy') return (gross * (10000n + FEE_BPS)) / 10000n + MINER_FEE_SATS;
  const net = (gross * (10000n - FEE_BPS)) / 10000n - MINER_FEE_SATS;
  return net > 0n ? net : 0n;
};

export type GridState = { grid: g.AutoSpotGrid; guard?: { from: string; [k: string]: unknown } };
export type NewGrid = {
  id: string; category: string; name: string; decimals: number; min: string; max: string;
  intervals: number; investmentSats: bigint; takeProfit: string; stopLoss: string;
};
export type Market = { satsPerUnit: string; bchUsd: string; now: number };

export function planGrid(i: NewGrid, mk: Market): GridState {
  const scale = g.GRID_PRICE_DECIMALS;
  const levels = g.calculateGridLevels(m.parseFixedDecimal(i.min, scale), m.parseFixedDecimal(i.max, scale), i.intervals);
  const usd = g.marketPriceUsdScaledFromSatsPerUnit(mk.satsPerUnit, i.decimals, mk.bchUsd);
  const bch = m.marketPriceBchScaledFromSatsPerUnit(mk.satsPerUnit, i.decimals);
  const sells = levels.map((p, index) => ({ p, index })).filter(({ p, index }) => index > 0 && p > usd).map((x) => x.index);
  if (!sells.length) sells.push(i.intervals);
  const half = spendable(i.investmentSats / 2n);
  const amount = half > 0n ? g.tokenAmountForBchBudgetSats(half, bch, i.decimals) : 0n;
  const cost = value(amount, mk.satsPerUnit, 'buy');
  if (amount <= 0n || cost > i.investmentSats) throw new Error('Investment is too small for this token');
  const grid = {
    id: i.id, walletName: 'bot', category: i.category, displayName: i.name, decimals: i.decimals,
    lowPriceUsd: i.min, highPriceUsd: i.max, gridQuantity: i.intervals, investmentUsd: '0',
    investmentSats: i.investmentSats.toString(), takeProfitPercent: i.takeProfit, stopLossPercent: i.stopLoss,
    exitSlippagePercent: '3', initialMarketPriceUsdScaled: usd.toString(),
    levelPricesBch: levels.map((l) => g.gridPriceBchScaledFromUsd(l, mk.bchUsd).toString()),
    lastPriceBchScaled: bch.toString(), initialSellLevelIndices: sells, initialBuyAmountRaw: amount.toString(),
    initialBuyLimitPriceBch: '0', initialBuyPending: false, cashBalanceSats: (i.investmentSats - cost).toString(),
    lots: makeAutoGridLots(amount, cost, sells, ['sim']), trades: [], status: 'active',
    createdAt: mk.now, updatedAt: mk.now, transactionIds: [],
  } as g.AutoSpotGrid;
  return { grid: record({ ...grid, lots: [], cashBalanceSats: grid.investmentSats }, grid, [], mk.now) };
}

export function tick(state: GridState, mk: Market): { state: GridState; events: string[] } {
  const r = decide(state, mk);
  return { ...r, state: { ...r.state, grid: record(state.grid, r.state.grid, [], mk.now) } };
}

function decide(state: GridState, mk: Market): { state: GridState; events: string[] } {
  const grid = state.grid;
  if (grid.status !== 'active') return { state, events: [] };
  const price = m.marketPriceBchScaledFromSatsPerUnit(mk.satsPerUnit, grid.decimals);
  const pnl = g.calculateAutoSpotGridPnlSats(grid, mk.satsPerUnit);
  const levels = grid.levelPricesBch!.map(BigInt);
  const previous = BigInt(grid.lastPriceBchScaled ?? price);
  const next = { ...grid, lastPriceBchScaled: price.toString(), lastPnlSats: pnl.toString(), updatedAt: mk.now };
  const held = g.autoSpotGridHoldingAmountRaw(grid);
  const exit = g.autoSpotGridExitReason(pnl, BigInt(grid.investmentSats), hundredths(grid.takeProfitPercent), hundredths(grid.stopLossPercent))
    ?? (held > 0n && gridBelowFloor(price, levels[0].toString(), hundredths(grid.stopLossPercent)) ? 'stop-loss' : null);
  if (exit) {
    const proceeds = value(held, mk.satsPerUnit, 'sell');
    if (held > 0n) next.lots = g.sellFromAutoSpotGridLots(grid.lots, held, proceeds, ['sim']);
    next.cashBalanceSats = (BigInt(grid.cashBalanceSats) + proceeds).toString();
    next.status = 'completed';
    return { state: { grid: next }, events: [`${grid.displayName}: stopped (${exit})`] };
  }
  const guard = gridDropGuard(state.guard as unknown as GridDropGuard | undefined, previous, price,
    levels.filter((_, i) => i < grid.gridQuantity && !grid.lots.some((l) => l.status === 'holding' && l.buyLevelIndex === i)), mk.now);
  const out: GridState = { grid: next, guard: (guard ?? undefined) as GridState['guard'] };
  if (price > previous) {
    const lot = grid.lots.filter((l) => l.status === 'holding' && previous < levels[l.sellLevelIndex] && price >= levels[l.sellLevelIndex])
      .sort((a, b) => a.sellLevelIndex - b.sellLevelIndex)[0];
    if (!lot) return { state: out, events: [] };
    const proceeds = value(BigInt(lot.amountRaw), mk.satsPerUnit, 'sell');
    next.lots = g.sellFromAutoSpotGridLots(grid.lots, BigInt(lot.amountRaw), proceeds, ['sim'], lot.id);
    next.cashBalanceSats = (BigInt(grid.cashBalanceSats) + proceeds).toString();
    return { state: out, events: [`${grid.displayName}: SELL at level ${lot.sellLevelIndex}`] };
  }
  if (guard && !guard.released) return { state: out, events: [] };
  const reference = guard ? guard.from : previous;
  const level = levels.map((p, index) => ({ p, index }))
    .filter(({ p, index }) => index < grid.gridQuantity && reference > p && price <= p && !grid.lots.some((l) => l.status === 'holding' && l.buyLevelIndex === index))
    .sort((a, b) => a.index - b.index)[0];
  if (!level) return { state: out, events: [] };
  const invested = BigInt(grid.investmentSats);
  const perLevel = (invested - invested / 2n) / BigInt(grid.gridQuantity);
  const cash = BigInt(grid.cashBalanceSats);
  const budget = cash < perLevel ? cash : perLevel;
  const usable = spendable(budget);
  const amount = usable > 0n ? g.tokenAmountForBchBudgetSats(usable, level.p, grid.decimals) : 0n;
  const cost = value(amount, mk.satsPerUnit, 'buy');
  if (amount <= 0n || cost > cash) return { state: out, events: [] };
  next.cashBalanceSats = (cash - cost).toString();
  next.lots = [...grid.lots, { id: `${grid.id}-${mk.now}`, buyLevelIndex: level.index, sellLevelIndex: level.index + 1, amountRaw: amount.toString(), costSats: cost.toString(), status: 'holding', buyTransactionIds: ['sim'] }];
  return { state: out, events: [`${grid.displayName}: BUY at level ${level.index}`] };
}
