// Copied verbatim from Purze src/App.vue (only `export` added).
import type { AutoSpotGrid, AutoSpotGridLot } from './autoSpotGrid';

export type AutoSpotGridPnlSummary = {
  totalSats: bigint;
  realizedSats: bigint;
  unrealizedSats: bigint;
  percent: number | null;
};

export function makeAutoGridLots(
  tokenAmountRaw: bigint,
  costSats: bigint,
  sellLevelIndices: number[],
  transactionIds: string[],
): AutoSpotGridLot[] {
  const maxLots = BigInt(sellLevelIndices.length);
  const lotCount = Math.min(
    sellLevelIndices.length,
    Number(tokenAmountRaw < maxLots ? tokenAmountRaw : maxLots),
    Number(costSats < maxLots ? costSats : maxLots),
  );
  if (lotCount <= 0) throw new Error('The initial token allocation is too small to distribute across the grid');
  let remainingAmount = tokenAmountRaw;
  let remainingCost = costSats;
  return sellLevelIndices.slice(0, lotCount).map((sellLevelIndex, index) => {
    const remainingSlots = BigInt(lotCount - index);
    const amountRaw = index === lotCount - 1 ? remainingAmount : remainingAmount / remainingSlots;
    const lotCostSats = index === lotCount - 1 ? remainingCost : remainingCost / remainingSlots;
    remainingAmount -= amountRaw;
    remainingCost -= lotCostSats;
    return {
      id: `${Date.now()}-${index}-${Math.random().toString(36).slice(2)}`,
      buyLevelIndex: null,
      sellLevelIndex,
      amountRaw: amountRaw.toString(),
      costSats: lotCostSats.toString(),
      status: 'holding',
      buyTransactionIds: transactionIds,
    };
  });
}

export function autoSpotGridPnlSummary(grid: AutoSpotGrid): AutoSpotGridPnlSummary | null {
  if (grid.lastPnlSats === undefined) return null;
  let totalSats: bigint;
  try {
    totalSats = BigInt(grid.lastPnlSats);
  } catch {
    return null;
  }
  let realizedSats = 0n;
  for (const lot of grid.lots) {
    if (lot.status !== 'sold' || lot.proceedsSats === undefined) continue;
    realizedSats += BigInt(lot.proceedsSats) - BigInt(lot.costSats);
  }
  const investmentSats = Number(BigInt(grid.investmentSats));
  const percent = investmentSats > 0 ? (Number(totalSats) / investmentSats) * 100 : null;
  return { totalSats, realizedSats, unrealizedSats: totalSats - realizedSats, percent };
}
