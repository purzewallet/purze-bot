import express from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { Markup, Telegraf } from 'telegraf';
import * as g from './grid/autoSpotGrid';
import * as m from './grid/limitOrderMath';
import { money, priceNow, statusCard } from './engine/view';
import { fetchPoolSpotPriceText } from './grid/cauldronSpotPrice';
import { fetchCauldronTokens, type CauldronListedToken } from './grid/cauldronTokenList';
import { planGrid, tick, type Market } from './engine/gridLogic';
import { holdings } from './engine/balance';
import { cleanupPlan } from './engine/cleanup';
import { tursoStore } from './engine/store';
import { withDetails } from './engine/tokenDetails';
import { walletStore } from './engine/wallet';
import { detailText, recentTxids, type Logged } from './engine/details';
import { stuckText } from './engine/stuck';
import { recentre } from './engine/restart';
import { entryPlan, exitPlan, planFrom, trade, txUrl, type Execute, type LiveState } from './engine/live';
import { executeCauldronLimitOrder } from './grid/cauldronLimitOrders';
import type { Wallet } from 'mainnet-js';

const env = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing env ${k}`); return v; };
const token = env('TELEGRAM_BOT_TOKEN');
const allowed = new Set(env('ALLOWED_TELEGRAM_USER_IDS').split(',').map((s) => Number(s.trim())));
const store = await tursoStore(env('TURSO_DATABASE_URL'), env('TURSO_AUTH_TOKEN'));
const bot = new Telegraf(token);
type State = LiveState;

// Every grid trades real BCH on mainnet, so the bot needs the wallet key from the start.
const vaultSecret = env('WALLET_ENCRYPTION_KEY');
if (vaultSecret.length < 16) throw new Error('WALLET_ENCRYPTION_KEY must be at least 16 characters');
const maxLiveUsd = Number(process.env.MAX_LIVE_USD) || 5;
const vault = walletStore(store, vaultSecret);
const save = (s: State) => store.save(s);
const executor = (wallet: Wallet): Execute => (order) => executeCauldronLimitOrder(wallet, wallet.cashaddr, order, () => true);
async function liveWallet() {
  const wallet = await vault.open();
  if (!wallet) throw new Error('No wallet yet. Send /wallet first');
  return wallet;
}

/** Sensitive messages are removed after 5 minutes; the list is stored so a restart does not forget them. */
type Doomed = { chat: number; id: number; at: number };
const doomed = async (): Promise<Doomed[]> => JSON.parse((await store.get('toDelete')) || '[]');
const deleteLater = (chat: number, id: number) => locked(async () => store.set('toDelete', JSON.stringify([...(await doomed()), { chat, id, at: Date.now() + 5 * 60_000 }])));
async function sweep() {
  const all = await doomed();
  const keep: Doomed[] = [];
  for (const x of all) {
    if (x.at > Date.now()) keep.push(x);
    else await bot.telegram.deleteMessage(x.chat, x.id).catch(() => console.warn('Could not delete a sensitive message'));
  }
  if (keep.length !== all.length) await store.set('toDelete', JSON.stringify(keep));
}

/** One live check. The grid logic decides; the wallet only books what really filled. */
async function liveTick(s: State, mk: Market) {
  if (s.pending) {
    await save({ ...s, paused: true });
    return tell(stuckText(s.grid.displayName, { reason: 'the bot was interrupted during this trade', ...s.pending }));
  }
  const r = tick(s, mk);
  const plan = planFrom(s.grid, r.state.grid, mk);
  if (!plan) return save({ ...s, ...r.state, lastError: undefined });
  const before: State = { ...s, guard: r.state.guard, lastError: undefined, grid: { ...s.grid, lastPnlSats: r.state.grid.lastPnlSats, updatedAt: mk.now } };
  const done = await trade(before, plan, executor(await liveWallet()), save);
  // Not filled: the old last price is kept, so the same level is tried again.
  if (done.filled) {
    if (done.state.grid.status === 'active') done.state.grid.lastPriceBchScaled = r.state.grid.lastPriceBchScaled;
    await save(done.state);
  }
  if (done.filled || done.state.paused) await tell(done.state.paused ? statusCard(done.state, mk.bchUsd) : `${done.message}\n\n${statusCard(done.state, mk.bchUsd)}`, txButtons(done.txids));
}


// One job at a time, so the price loop and commands never overwrite each other.
let queue: Promise<unknown> = Promise.resolve();
const locked = <T>(job: () => Promise<T>) => { const run = queue.then(job); queue = run.catch(() => {}); return run; };
// Grids saved by the old paper mode have no live flag. They are ignored.
const load = async () => ((await store.load()) as State[]).filter((s) => s.live);

async function bchRate(): Promise<string> {
  const res = await fetch('https://api.coinbase.com/v2/prices/BCH-USD/spot', { signal: AbortSignal.timeout(10_000) });
  const amount = ((await res.json()) as { data?: { amount?: string } }).data?.amount;
  if (!res.ok || !amount) throw new Error('BCH price unavailable');
  return amount;
}
async function market(category: string): Promise<Market> {
  const [bchUsd, satsPerUnit] = await Promise.all([bchRate(), fetchPoolSpotPriceText(category)]);
  if (!satsPerUnit) throw new Error('Price unavailable');
  return { satsPerUnit, bchUsd, now: Date.now() };
}
const tell = async (text: string, extra?: object) => { for (const id of allowed) await bot.telegram.sendMessage(id, text, extra).catch(() => {}); };
/** One button per transaction, so messages carry no long links or previews. */
const txButtons = (ids: string[] = []) => ids.length
  ? Markup.inlineKeyboard(ids.map((id, i) => [Markup.button.url(`🔗 View on ToknSight${ids.length > 1 ? ` (${i + 1})` : ''}`, txUrl(id))]))
  : undefined;

/** Regular "still running" message. Minutes between updates; 0 turns it off. */
async function report() {
  const minutes = Number((await store.get('reportMinutes')) ?? 60);
  if (!minutes || Date.now() - Number((await store.get('reportedAt')) ?? 0) < minutes * 60_000) return;
  const running = (await load()).filter((s) => s.grid.status === 'active' && !s.paused);
  if (!running.length) return;
  const rate = await bchRate().catch(() => undefined);
  await tell(['🕒 Grid update', ...running.map((s) => statusCard(s, rate))].join('\n\n'));
  await store.set('reportedAt', String(Date.now()));
}

/** Once a day. Reads every row, including old paper ones that load() hides. */
async function cleanup() {
  if (Date.now() - Number((await store.get('cleanedAt')) ?? 0) < 24 * 60 * 60_000) return;
  const { remove, update } = cleanupPlan((await store.load()) as State[]);
  for (const id of remove) await store.remove(id);
  for (const s of update) await save(s);
  await store.set('cleanedAt', String(Date.now()));
}

let lastOk = Date.now();
let busy = false;
async function loop() {
  if (busy) return;
  busy = true;
  try {
    await locked(async () => {
      let failed = false;
      for (const s of await load()) {
        if (s.grid.status !== 'active' || s.paused) continue;
        try {
          const mk = await market(s.grid.category);
          await liveTick(s, mk);
        } catch (e) {
          failed = true;
          const msg = e instanceof Error ? e.message : 'Check failed';
          const current = (await load()).find((x) => x.grid.id === s.grid.id) ?? s;
          if (current.lastError !== msg) { await store.save({ ...current, lastError: msg } as State); await tell(`${s.grid.displayName}: ${msg}`); }
        }
      }
      if (!failed) lastOk = Date.now();
      await report();
      await sweep();
      await cleanup().catch((e) => console.error('Cleanup failed', e instanceof Error ? e.message : e));
    });
  } catch (e) { console.error('Loop failed', e instanceof Error ? e.message : e); }
  finally { busy = false; }
}

import { FEE_BUFFER_SATS, PRESETS, reservedSats, roundTooSmall } from './engine/funds';

const INDEXER = 'https://indexer.riften.net/cauldron';
const TOKEN_CHOICES = 10;

/** The indexer's tvl_sats is the BCH side only; Cauldron shows both sides of the pools, so it is doubled. */
function tokenLabel(t: CauldronListedToken, rank?: number): string {
  const tvl = t.tvlSats === undefined ? '' : ` · ${Math.round((2 * t.tvlSats) / 1e8).toLocaleString('en-US')} BCH`;
  return `${rank ? `${rank}. ` : ''}${t.symbol ?? t.name}${tvl} · ${t.category.slice(0, 8)}`;
}

async function offerTokens(ctx: { reply: (text: string, extra?: object) => Promise<unknown> }, d: Draft, query: string) {
  try {
    d.tokens = /^[0-9a-f]{64}$/i.test(query)
      ? [{ category: query.toLowerCase(), name: query.slice(0, 8) }]
      : await fetchCauldronTokens(INDEXER, { query, limit: TOKEN_CHOICES }); // sorted by TVL, largest first
  } catch (e) {
    console.error('Token list failed', e instanceof Error ? e.message : e);
    return ctx.reply('Could not load the token list. Try again, or paste the 64-character token ID.');
  }
  if (!d.tokens.length) return ctx.reply('No match. Try another name, or paste the token ID.');
  return ctx.reply(`${query ? 'Pick a token' : 'Top Cauldron tokens by TVL. Pick one'}, or type a symbol, name or token ID. Check the ID, names can be copied.`,
    Markup.inlineKeyboard([...d.tokens.map((t, i) => [Markup.button.callback(tokenLabel(t, query ? undefined : i + 1), `tok:${i}`)]), [Markup.button.callback('✖ Cancel', 'cancel')]]));
}

bot.use(async (ctx, next) => {
  if (ctx.from && allowed.has(ctx.from.id) && ctx.chat?.type === 'private') return next();
});

type Draft = {
  step: number; tokens?: CauldronListedToken[]; token?: CauldronListedToken; custom?: boolean; askDecimals?: boolean;
  min?: string; max?: string; intervals?: number; takeProfit?: string; stopLoss?: string; usd?: number; nonce?: string;
};
const drafts = new Map<number, Draft>();
type Ctx = { reply: (text: string, extra?: object) => Promise<unknown> };
const button = Markup.button.callback;
const cancelRow = [button('✖ Cancel', 'cancel')];
const help = [
  '📊 Purze spot grid · LIVE on mainnet (real BCH)',
  'The bot buys as the price falls and sells as it rises, inside the range you choose.',
  '',
  '/grid – new grid (a few taps)',
  '/status – how your grids are doing',
  '/details – open orders and trade history',
  '/updates – how often I report',
  '/balance – what the wallet holds on-chain',
  '/pause · /resume – all grids',
  '/restart – restart a stuck grid with a new range',
  '/stop – end one grid',
  '/wallet – create, import or remove the trading wallet',
  '/cancel – quit setup',
].join('\n');
const menu = Markup.keyboard([['/grid', '/status'], ['/details', '/balance'], ['/help']]).resize();
bot.start((c) => c.reply(help, menu));
bot.help((c) => c.reply(help, menu));
const newGrid = (ctx: Ctx, userId: number) => {
  const d: Draft = { step: 0 };
  drafts.set(userId, d);
  return offerTokens(ctx, d, '');
};
bot.command('grid', (c) => newGrid(c, c.from.id));
bot.command('cancel', (c) => { drafts.delete(c.from.id); importing.delete(c.from.id); return c.reply('Setup cancelled.'); });
bot.action('cancel', async (c) => { await c.answerCbQuery(); drafts.delete(c.from.id); await c.reply('Setup cancelled.'); });

bot.command('status', async (c) => {
  const all = await load();
  const open = all.filter((s) => s.grid.status === 'active');
  if (!open.length) return c.reply('No running grids. Send /grid to start one.');
  const rate = await bchRate().catch(() => undefined);
  const ended = all.length - open.length;
  return c.reply([...open.map((s) => statusCard(s, rate)), ...(ended ? [`${ended} ended grid(s) not shown.`] : [])].join('\n\n'));
});

async function showDetails(ctx: Ctx, s: State, rate?: string) {
  return ctx.reply(detailText(s.grid, rate), txButtons(recentTxids(s.grid)));
}
bot.command('details', async (c) => {
  const running = (await load()).filter((s) => s.grid.status === 'active');
  if (!running.length) return c.reply('No running grids. Send /grid to start one.');
  if (running.length === 1) return showDetails(c, running[0], await bchRate().catch(() => undefined));
  return c.reply('Which grid?', Markup.inlineKeyboard(running.map((s) => [Markup.button.callback(`${s.grid.displayName} ${s.grid.id.slice(0, 4)}`, `det:${s.grid.id}`)])));
});
bot.action(/^det:(.+)$/, async (c) => {
  await c.answerCbQuery();
  const s = (await load()).find((x) => x.grid.id === c.match[1]);
  if (s) await showDetails(c, s, await bchRate().catch(() => undefined));
});

bot.command('updates', (c) => c.reply('How often should I send a status update? Trade alerts always arrive.',
  Markup.inlineKeyboard([[['15 min', 15], ['1 hour', 60], ['6 hours', 360], ['Off', 0]].map(([label, n]) => Markup.button.callback(String(label), `every:${n}`))].flat())));
bot.action(/^every:(\d+)$/, async (c) => {
  await c.answerCbQuery();
  const minutes = Number(c.match[1]);
  await store.set('reportMinutes', String(minutes));
  await store.set('reportedAt', String(Date.now()));
  await c.editMessageText(minutes ? `OK, a status update every ${minutes} minutes.` : 'Status updates are off. Trade alerts still arrive.');
});

const importing = new Set<number>();
const hasRunningGrid = async () => (await load()).some((s) => s.grid.status === 'active');
bot.command('wallet', async (c) => {
  const wallet = await vault.open();
  if (!wallet) return c.reply('No wallet yet. Use a new, separate wallet with only a few dollars.',
    Markup.inlineKeyboard([button('Create', 'w:create'), button('Import', 'w:import')]));
  return c.reply(`Trading wallet\n${wallet.cashaddr}\n\nSend /balance to see what it holds.`,
    Markup.inlineKeyboard([button('Remove from bot', 'w:remove')]));
});
bot.action(/^w:(create|import|remove|yes)$/, async (c) => {
  await c.answerCbQuery();
  const action = c.match[1];
  if (await hasRunningGrid()) return void await c.reply('Stop all running grids first.');
  if (action === 'remove') return void await c.reply('Remove the wallet? Without your seed backup the funds are lost.', Markup.inlineKeyboard([button('Yes, remove', 'w:yes')]));
  if (action === 'yes') { await vault.remove(); return void await c.reply('Wallet removed.'); }
  if (await vault.open()) return void await c.reply('A wallet already exists. Remove it first.');
  if (action === 'import') {
    importing.add(c.from.id);
    return void await c.reply('Send the seed phrase or WIF now. I delete your message right away.\nBot chats are not end-to-end encrypted, so use a small, separate wallet. /cancel to stop.');
  }
  const made = await vault.create();
  const secret = await c.reply(`Write this down now. It is deleted in 5 minutes.\n\n${made.mnemonic}\n\nPath m/44'/145'/0'/0/0`, { protect_content: true });
  await deleteLater(c.chat!.id, secret.message_id);
  await c.reply(`Wallet created. Fund this address with a small amount:\n${made.wallet.cashaddr}`);
});

bot.command('balance', async (c) => {
  try {
    const wallet = await vault.open();
    if (!wallet) return await c.reply('No wallet yet. Send /wallet to create or import one.');
    const [utxos, rate, all] = await Promise.all([wallet.getUtxos(), bchRate().catch(() => undefined), load()]);
    const { spendableSats, tokens } = holdings(utxos);
    const claimed = reservedSats(all);
    const bch = (sats: bigint) => `${m.formatFixedDecimal(sats, 8)} BCH${rate ? ` (${money(sats, rate)})` : ''}`;
    const rows = await Promise.all([...tokens].slice(0, 20).map(async ([category, amount]) => {
      const id = category.slice(0, 8);
      try {
        const t = await withDetails({ category, name: id }, INDEXER);
        return `${t.symbol ?? t.name}: ${m.formatFixedDecimal(amount, t.decimals!)} · ${id}`;
      } catch { return `${id}: ${amount} (smallest units, details unavailable)`; }
    }));
    await c.reply([
      `Wallet balance\n${wallet.cashaddr}`,
      '',
      `BCH: ${bch(spendableSats)}`,
      `Claimed by running grids: ${bch(claimed)}`,
      `Free for new grids: ${bch(spendableSats > claimed ? spendableSats - claimed : 0n)}`,
      '',
      rows.length ? `Tokens\n${rows.join('\n')}` : 'No tokens.',
      ...(tokens.size > 20 ? [`…and ${tokens.size - 20} more.`] : []),
    ].join('\n'));
  } catch (e) {
    console.error('Balance failed', e instanceof Error ? e.message : e);
    await c.reply('Could not read the wallet balance. Try again in a moment.');
  }
});

const setPaused = (paused: boolean) => locked(async () => {
  for (const s of await load()) {
    // Forget the old price on resume, so moves made while paused do not trigger trades.
    if (!paused) delete s.grid.lastPriceBchScaled;
    if (!paused && s.pending) continue;
    await store.save({ ...s, paused, guard: undefined } as State);
  }
});
bot.command('pause', async (c) => { await setPaused(true); return c.reply('All grids paused.'); });
bot.command('resume', async (c) => {
  await setPaused(false);
  const active = (await load()).filter((s) => s.grid.status === 'active');
  if (!active.length) return c.reply('No active grids.');
  const ok = active.filter((s) => !s.pending).map((s) => s.grid.displayName);
  return c.reply([
    ok.length ? `▶️ Resumed: ${ok.join(', ')}` : 'No grids were resumed.',
    ...active.filter((s) => s.pending).map((s) => stuckText(s.grid.displayName, s.pending!)),
  ].join('\n\n'));
});

/** For a stuck grid. A stuck sell is also checked against the wallet: the tokens must still be there. */
async function restartPlan(id: string) {
  const all = await load();
  const s = all.find((x) => x.grid.id === id);
  if (!s?.pending || s.grid.status !== 'active') throw new Error('This grid is not stuck');
  if (s.pending.side === 'sell') {
    const needed = all.filter((x) => x.grid.status === 'active' && x.grid.category === s.grid.category)
      .reduce((sum, x) => sum + g.autoSpotGridHoldingAmountRaw(x.grid), 0n);
    const have = holdings(await (await liveWallet()).getUtxos()).tokens.get(s.grid.category) ?? 0n;
    if (have < needed) throw new Error(`The wallet holds ${m.formatFixedDecimal(have, s.grid.decimals)} ${s.grid.displayName}, but ${m.formatFixedDecimal(needed, s.grid.decimals)} is expected. The sell may have gone through`);
  }
  const mk = await market(s.grid.category);
  return { next: recentre(s, mk), mk, side: s.pending.side };
}
bot.command('restart', async (c) => {
  const stuck = (await load()).filter((s) => s.grid.status === 'active' && s.pending);
  if (!stuck.length) return c.reply('No stuck grids.');
  return c.reply('Which stuck grid?', Markup.inlineKeyboard(stuck.map((s) => [button(s.grid.displayName, `re:${s.grid.id}`)])));
});
bot.action(/^re:(.+)$/, async (c) => {
  await c.answerCbQuery();
  try {
    const { next, mk, side } = await restartPlan(c.match[1]!);
    const at = (i: number) => (Number(next.grid.levelPricesBch![i]) / 10 ** g.GRID_PRICE_DECIMALS * Number(mk.bchUsd)).toPrecision(5);
    const sells = next.grid.lots.filter((l) => l.status === 'holding')
      .map((l) => `SELL ${m.formatFixedDecimal(BigInt(l.amountRaw), next.grid.decimals)} at about $${at(l.sellLevelIndex)}`);
    await c.reply([
      `Restart ${next.grid.displayName} with a new range?`,
      `Price now: $${priceNow(mk, next.grid.decimals)}`,
      `New range: $${next.grid.lowPriceUsd} – $${next.grid.highPriceUsd}`,
      ...sells,
      '',
      `Nothing is traded now. Take profit and stop loss stay on. Continue only if you checked that the ${side} was NOT made, or it could be repeated.`,
    ].join('\n'), Markup.inlineKeyboard([[button(`✅ No ${side} was made, restart`, `reyes:${next.grid.id}`)], cancelRow]));
  } catch (e) { await c.reply(`Cannot restart: ${e instanceof Error ? e.message : 'error'}`); }
});
bot.action(/^reyes:(.+)$/, async (c) => {
  await c.answerCbQuery();
  try {
    await locked(async () => {
      const { next, mk } = await restartPlan(c.match[1]!);
      await save(next);
      await c.editMessageText(`Restarted.\n\n${statusCard(next, mk.bchUsd)}`);
    });
  } catch (e) { await c.reply(`Not restarted: ${e instanceof Error ? e.message : 'error'}`); }
});

bot.command('stop', async (c) => {
  const active = (await load()).filter((s) => s.grid.status === 'active');
  if (!active.length) return c.reply('No active grids.');
  return c.reply('Which grid?', Markup.inlineKeyboard(active.map((s) => [Markup.button.callback(s.grid.displayName, `ask:${s.grid.id}`)])));
});
bot.action(/^ask:(.+)$/, async (c) => {
  await c.answerCbQuery();
  const found = (await load()).find((x) => x.grid.id === c.match[1]);
  const id = c.match[1];
  const canSell = found && !found.pending && g.autoSpotGridHoldingAmountRaw(found.grid) > 0n;
  await c.reply('Stop this grid for good?', Markup.inlineKeyboard(canSell
    ? [[button('Stop and sell tokens', `sell:${id}`)], [button('Stop, keep tokens', `stop:${id}`)]]
    : [[button('Yes, stop', `stop:${id}`)]]));
});
bot.action(/^stop:(.+)$/, async (c) => {
  await c.answerCbQuery();
  await locked(async () => {
    const s = (await load()).find((x) => x.grid.id === c.match[1]);
    // updatedAt starts the 15-day countdown to deletion.
    if (s) await store.save({ ...s, grid: { ...s.grid, status: 'cancelled' as g.AutoSpotGrid['status'], updatedAt: Date.now() } });
  });
  await c.editMessageText('Grid stopped. Any tokens it bought stay in the wallet.');
});
bot.action(/^sell:(.+)$/, async (c) => {
  await c.answerCbQuery();
  try {
    await locked(async () => {
      const s = (await load()).find((x) => x.grid.id === c.match[1]);
      if (!s || s.pending || s.grid.status !== 'active') return;
      const done = await trade(s, exitPlan(s.grid, await market(s.grid.category)), executor(await liveWallet()), save);
      await c.reply(done.message, txButtons(done.txids));
    });
  } catch (e) { await c.reply(`Not sold: ${e instanceof Error ? e.message : 'error'}. The grid is still running.`); }
});

function askAmount(ctx: Ctx, d: Draft) {
  d.step = 4;
  return ctx.reply(`How much to invest, in USD? Tap one or type a number (limit $${maxLiveUsd} per grid).`,
    Markup.inlineKeyboard([[1, 5, 10, 100].filter((n) => n <= maxLiveUsd).map((n) => button(`$${n}`, `amt:${n}`)), cancelRow]));
}

/** The entered amount covers everything: the fee buffer is taken out of it, the rest is traded. */
const budgetSats = (d: Draft, mk: Market) => BigInt(Math.floor((d.usd! / Number(mk.bchUsd)) * 1e8));
const build = (d: Draft, mk: Market) => planGrid({
  id: randomBytes(6).toString('hex'), category: d.token!.category, name: d.token!.symbol ?? d.token!.name, decimals: d.token!.decimals!,
  min: d.min!, max: d.max!, intervals: d.intervals!, investmentSats: budgetSats(d, mk) - FEE_BUFFER_SATS,
  takeProfit: d.takeProfit!, stopLoss: d.stopLoss!,
}, mk);

/** Builds the grid once without saving, so problems show before Create. */
async function review(ctx: Ctx, d: Draft) {
  if (d.usd! > maxLiveUsd) { await ctx.reply(`The limit is $${maxLiveUsd} per grid.`); return askAmount(ctx, d); }
  try {
    if (!await vault.open()) { d.step = 4; return ctx.reply('No wallet yet. Send /wallet, fund it, then type the amount again.'); }
    const mk = await market(d.token!.category);
    const planned = build(d, mk).grid;
    const now = priceNow(mk, d.token!.decimals!);
    const warning = Number(now) < Number(d.min) || Number(now) > Number(d.max) ? '\n⚠️ The price is outside your range.' : '';
    const small = roundTooSmall(BigInt(planned.investmentSats), Number(d.min), Number(d.max), d.intervals!)
      ? '\n⚠️ Trades this small may lose to miner fees. Use a larger amount or fewer intervals.' : '';
    d.step = 5;
    d.nonce = randomBytes(4).toString('hex');
    return ctx.reply(`Check your grid\n\n${d.token!.symbol ?? d.token!.name}\nPrice now: $${now}\nRange: $${d.min} – $${d.max}\nIntervals: ${d.intervals}\nInvest: $${d.usd} (fee buffer included)\nTake profit ${d.takeProfit}% · Stop loss ${d.stopLoss}%${warning}${small}`,
      Markup.inlineKeyboard([[button('✅ Create grid (real BCH)', `golive:${d.nonce}`)], cancelRow]));
  } catch (e) {
    await ctx.reply(`That will not work: ${e instanceof Error ? e.message : 'error'}`);
    return askAmount(ctx, d);
  }
}

async function showStyles(ctx: Ctx, d: Draft, token: CauldronListedToken) {
  d.token = token; d.step = 1; d.askDecimals = false;
  let now: string | undefined;
  try { now = priceNow(await market(token.category), token.decimals!); }
  catch (e) { console.error('Price failed', e instanceof Error ? e.message : e); }
  const styles = now ? PRESETS.map((p) => [button(`${p.label}: ±${p.rangePercent}%, ${p.intervals} intervals`, `style:${p.id}`)]) : [];
  return ctx.reply(`${token.symbol ?? token.name}\n${token.category}\n${now ? `Price now: $${now}` : 'Price unavailable right now.'}\n\nPick a style:`,
    Markup.inlineKeyboard([...styles, [button('✏️ Set my own range', 'style:custom')], cancelRow]));
}

/** For tokens with no published details. A grid needs a Cauldron pool, so that is checked first. */
async function askDecimals(ctx: Ctx, d: Draft, token: CauldronListedToken) {
  let price: string | null;
  try { price = await fetchPoolSpotPriceText(token.category); }
  catch (e) {
    console.error('Pool lookup failed', e instanceof Error ? e.message : e);
    return ctx.reply('Could not check this token\'s Cauldron pools. Try again in a moment.');
  }
  if (!price) return ctx.reply('This token has no active Cauldron pool, so it has no price to trade on. Pick another.');
  d.token = token; d.askDecimals = true;
  return ctx.reply('I found a Cauldron pool, but no published details for this token.\n\nHow many decimals does it have? Purze assumes 0 for unregistered tokens. Tap one or type 0–18, then check that the price shown looks right.',
    Markup.inlineKeyboard([[0, 2, 8].map((n) => button(String(n), `dec:${n}`)), cancelRow]));
}

bot.action(/^tok:(\d)$/, async (c) => {
  await c.answerCbQuery();
  const d = drafts.get(c.from.id);
  const t = d?.tokens?.[Number(c.match[1])];
  if (!d || !t || d.step !== 0) return;
  let full: CauldronListedToken;
  try { full = await withDetails(t, INDEXER); }
  catch (e) {
    console.error('Token details failed', e instanceof Error ? e.message : e);
    return void await askDecimals(c, d, t);
  }
  await showStyles(c, d, full);
});

bot.action(/^dec:(\d+)$/, async (c) => {
  await c.answerCbQuery();
  const d = drafts.get(c.from.id);
  if (!d?.token || !d.askDecimals || d.step !== 0) return;
  await showStyles(c, d, { ...d.token, decimals: Number(c.match[1]) });
});

bot.action(/^style:(.+)$/, async (c) => {
  await c.answerCbQuery();
  const d = drafts.get(c.from.id);
  if (!d?.token || d.step !== 1 || d.custom) return;
  if (c.match[1] === 'custom') {
    Object.assign(d, { custom: true, takeProfit: '10', stopLoss: '5' });
    return void await c.reply('Lowest price in USD? (bottom of your range)');
  }
  const preset = PRESETS.find((p) => p.id === c.match[1]);
  if (!preset) return;
  try {
    const mk = await market(d.token.category);
    const range = g.suggestAutoSpotGridPriceRange(g.marketPriceUsdScaledFromSatsPerUnit(mk.satsPerUnit, d.token.decimals!, mk.bchUsd), preset.rangePercent);
    Object.assign(d, {
      min: m.formatFixedDecimal(range.lowPriceUsdScaled, g.GRID_PRICE_DECIMALS),
      max: m.formatFixedDecimal(range.highPriceUsdScaled, g.GRID_PRICE_DECIMALS),
      intervals: preset.intervals, takeProfit: preset.takeProfitPercent, stopLoss: preset.stopLossPercent,
    });
    await askAmount(c, d);
  } catch { await c.reply('Price unavailable. Tap the style again in a moment.'); }
});

bot.action(/^amt:(\d+)$/, async (c) => {
  await c.answerCbQuery();
  const d = drafts.get(c.from.id);
  if (!d || d.step !== 4) return;
  d.usd = Number(c.match[1]);
  await review(c, d);
});

bot.action(/^golive:(.+)$/, async (c) => {
  await c.answerCbQuery();
  const d = drafts.get(c.from.id);
  if (!d?.token || d.nonce !== c.match[1]) return;
  await c.reply(`This spends real BCH: about $${d.usd} on ${d.token.symbol ?? d.token.name}.\n${d.token.category}\nYou can lose it.`,
    Markup.inlineKeyboard([[button('Yes, trade for real', `live:${d.nonce}`)], cancelRow]));
});
bot.action(/^live:(.+)$/, async (c) => {
  await c.answerCbQuery();
  const d = drafts.get(c.from.id);
  if (!d?.token || d.nonce !== c.match[1]) return;
  drafts.delete(c.from.id);
  try {
    await locked(async () => {
      if (d.usd! > maxLiveUsd) throw new Error(`The limit is $${maxLiveUsd} per grid`);
      const wallet = await liveWallet();
      const mk = await market(d.token!.category);
      const planned = build(d, mk).grid;
      const free = holdings(await wallet.getUtxos()).spendableSats - reservedSats(await load());
      const need = budgetSats(d, mk);
      if (free < need) throw new Error(`Not enough free BCH: running grids have claimed part of the balance. Send at least ${need - free} sats to ${wallet.cashaddr}`);
      // Nothing is held until the first buy really fills.
      const empty: State = { live: true, grid: { ...planned, lots: [], cashBalanceSats: planned.investmentSats, history: [] } as Logged };
      const done = await trade(empty, entryPlan(planned, mk), executor(wallet), save);
      if (!done.filled && !done.state.paused) {
        await save({ ...done.state, grid: { ...done.state.grid, status: 'cancelled' as g.AutoSpotGrid['status'] } });
        throw new Error(done.message);
      }
      await c.reply(done.state.paused ? statusCard(done.state, mk.bchUsd) : `${done.message}\n\n${statusCard(done.state, mk.bchUsd)}`, txButtons(done.txids) ?? menu);
    });
  } catch (e) { await c.reply(`Not created: ${e instanceof Error ? e.message : 'error'}`); }
});

bot.on('text', async (c) => {
  const d = drafts.get(c.from.id);
  const text = c.message.text.trim();
  if (importing.delete(c.from.id)) {
    const deleted = await c.deleteMessage().then(() => true, () => false);
    if (!deleted) await c.reply('⚠️ I could not delete your message. Delete it yourself.');
    try { return void await c.reply(`Imported. Check that this is your address:\n${(await vault.import(text)).cashaddr}`); }
    catch { return void await c.reply('Could not import that. Check it, then try /wallet again.'); }
  }
  if (!d) return c.reply('Send /grid to start a grid, or /help.');
  if (d.step === 0) {
    if (d.askDecimals && /^\d{1,2}$/.test(text) && Number(text) <= 18) return showStyles(c, d, { ...d.token!, decimals: Number(text) });
    d.askDecimals = false;
    return offerTokens(c, d, text);
  }
  if (d.step === 1 && !d.custom) return c.reply('Tap a style above, or /cancel.');
  if (d.step === 5) return c.reply('Tap Create above, or /cancel.');
  const value = text.replace(/^\$/, '');
  const n = Number(value);
  if (!/^\d+(\.\d{1,18})?$/.test(value) || n <= 0) return c.reply('Type a positive number, for example 0.95');
  if (d.step === 1) { d.min = value; d.step = 2; return c.reply('Highest price in USD? (top of your range)'); }
  if (d.step === 2) {
    if (n <= Number(d.min)) return c.reply('The highest price must be above the lowest.');
    d.max = value; d.step = 3; return c.reply('How many intervals? 10 is a good start.');
  }
  if (d.step === 3) {
    if (!Number.isInteger(n) || n < 2) return c.reply('Type a whole number, 2 or more.');
    d.intervals = n; return askAmount(c, d);
  }
  d.usd = n;
  return review(c, d);
});
bot.catch((e) => console.error('Bot error', e instanceof Error ? e.message : 'unknown'));

const app = express();
app.get('/', (_q, r) => { r.send('ok'); });
app.get('/health', (_q, r) => { const stale = Date.now() - lastOk > 180_000; r.status(stale ? 503 : 200).send(stale ? 'stale' : 'ok'); });
app.use(await bot.createWebhook({ domain: env('RENDER_EXTERNAL_URL'), path: '/telegram-webhook', secret_token: createHash('sha256').update(token).digest('hex') }));
await bot.telegram.setMyCommands(['grid:New grid', 'status:How grids are doing', 'details:Orders and history', 'updates:Update frequency', 'balance:Wallet balance', 'pause:Pause all', 'resume:Resume all', 'restart:Restart a stuck grid', 'stop:End a grid', 'wallet:Trading wallet', 'cancel:Quit setup', 'help:Help']
  .map((x) => { const [command, description] = x.split(':'); return { command, description }; })).catch(() => console.warn('Could not set the command menu'));
app.listen(Number(process.env.PORT ?? 10000), '0.0.0.0');
setInterval(() => void loop(), 30_000);
