import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { DefaultProvider, Wallet } from 'mainnet-js';

// Same public servers Purze falls back across.
DefaultProvider.servers.mainnet = ['wss://bch.imaginary.cash:50004', 'wss://blackie.c3-soft.com:50004', 'wss://fulcrum.jettscythe.xyz:50004', 'wss://cashnode.bch.ninja:50004'];

/** Purze's default account path, first address. */
const PATH = "m/44'/145'/0'/0/0";
type Settings = { get: (k: string) => Promise<string | undefined>; set: (k: string, v: string) => Promise<void> };
const keyOf = (secret: string) => createHash('sha256').update(secret).digest();

export function seal(text: string, secret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyOf(secret), iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function unseal(sealed: string, secret: string): string {
  const raw = Buffer.from(sealed, 'base64');
  const d = createDecipheriv('aes-256-gcm', keyOf(secret), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

/** A seed phrase or WIF, as a mainnet-js wallet id. */
export function walletIdFor(input: string): string {
  const words = input.normalize('NFKD').trim().toLowerCase().split(/\s+/);
  if (words.length === 12 || words.length === 24) return `seed:mainnet:${words.join(' ')}:${PATH}`;
  const wif = input.trim();
  if (/^[KL][1-9A-HJ-NP-Za-km-z]{51}$/.test(wif)) return `wif:mainnet:${wif}`;
  throw new Error('Send a 12 or 24 word seed phrase, or a WIF private key.');
}

export function walletStore(settings: Settings, secret: string) {
  const open = async () => {
    const sealed = await settings.get('wallet');
    return sealed ? Wallet.fromId(unseal(sealed, secret)) : undefined;
  };
  /** Opens the wallet first, so a bad phrase is never saved. */
  const save = async (id: string) => {
    const wallet = await Wallet.fromId(id);
    await settings.set('wallet', seal(id, secret));
    return wallet;
  };
  return {
    open,
    create: async () => {
      const mnemonic = (await Wallet.newRandom()).mnemonic!;
      return { mnemonic, wallet: await save(walletIdFor(mnemonic)) };
    },
    import: (input: string) => save(walletIdFor(input)),
    remove: () => settings.set('wallet', ''),
  };
}
