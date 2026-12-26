import { fetchCauldronTokensByIds, type CauldronListedToken } from '../grid/cauldronTokenList';

const registry = async (t: CauldronListedToken): Promise<CauldronListedToken> => {
  const res = await fetch(`https://bcmr.paytaca.com/api/tokens/${t.category}/`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  const type = res.headers.get('content-type') ?? 'unknown type';
  if (!res.ok || !type.includes('json')) throw new Error(`Token registry returned HTTP ${res.status} (${type})`);
  const data = (await res.json()) as { error?: string; name?: string; token?: { symbol?: string; decimals?: number } };
  if (data.error) throw new Error(`Token registry: ${data.error}`);
  return { ...t, name: data.name ?? t.name, symbol: data.token?.symbol ?? t.symbol, decimals: Math.floor(data.token?.decimals ?? 0) };
};

/**
 * Paytaca's registry first; if it cannot be read, the Cauldron indexer's decimals (Purze falls back to them too).
 * Decimals are never guessed: with neither source this throws.
 */
export async function withDetails(t: CauldronListedToken, indexer: string): Promise<CauldronListedToken> {
  try {
    return await registry(t);
  } catch (e) {
    const reason = e instanceof Error ? e.message : 'Token registry failed';
    console.warn(reason);
    const listed = t.decimals !== undefined ? t
      : (await fetchCauldronTokensByIds(indexer, [t.category], AbortSignal.timeout(10_000)))[0];
    if (listed?.decimals === undefined) throw new Error(`${reason}; the Cauldron indexer has no decimals either`);
    return listed;
  }
}
