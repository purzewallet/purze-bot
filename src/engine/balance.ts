// What the trading wallet really holds on-chain, read from its unspent outputs.
type Utxo = { satoshis: bigint | number; token?: { category?: string; tokenId?: string; amount?: bigint | number | string } };

/** spendableSats excludes the dust BCH that sits on token outputs. tokens: category -> smallest units (NFTs are skipped). */
export function holdings(utxos: readonly Utxo[]) {
  let spendableSats = 0n;
  const tokens = new Map<string, bigint>();
  for (const u of utxos) {
    if (!u.token) { spendableSats += BigInt(u.satoshis); continue; }
    const category = u.token.category ?? u.token.tokenId;
    const amount = BigInt(u.token.amount ?? 0);
    if (category && amount > 0n) tokens.set(category, (tokens.get(category) ?? 0n) + amount);
  }
  return { spendableSats, tokens };
}
