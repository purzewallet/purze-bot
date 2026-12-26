# Purze Grid Bot

A private Telegram bot for spot grid trading of Bitcoin Cash **CashTokens** on **Cauldron**, using the grid logic of Purze Wallet. It runs in **paper mode** by default. **Live mode** trades real BCH and is off until you enable it.

> ## ⚠️ Read before using real funds
>
> - **You can lose money**, including everything you put in. Nothing here is financial advice.
> - **Experimental software, not audited.** It comes with no warranty. You are responsible for every trade it makes.
> - **This is a hot wallet on a server.** Anyone with both your database and your server secrets can take the funds. Use a new, separate wallet holding only a small amount. Never import your main wallet.
> - **Telegram bot chats are not end-to-end encrypted.** A seed phrase or private key sent or shown there passes through Telegram. Messages are deleted by the bot, but that does not guarantee nobody saw or saved them. Anyone who takes over your Telegram account can control the bot.
> - **Take profit and stop loss are not guaranteed.** They only work while the server is awake, price feeds respond and the pool can fill the trade. The fill can be worse than the trigger price.
> - **Token names can be copied.** Always check the full token ID. Thin pools can be hard or impossible to sell into.
> - **Small grids can lose money to fees** even when the price moves your way.
> - Broadcast transactions **cannot be reversed**.

## Features

- Pick a token by symbol, name or token ID, including unregistered tokens that have a Cauldron pool
- Presets: Mild (±8%), Balanced (±15%), Risk taker (±30%), or your own range
- Paper trading with pool and miner fee estimates
- Live trading with a created or imported wallet, ToknSight transaction buttons
- Trade alerts, periodic updates, open orders and trade history

## How the grid works

The bot splits your range into price levels. About half of the investment buys tokens at the start. It then sells as the price rises through a level and buys as the price falls through one. It checks about every 30 seconds.

- The "open orders" are price levels the bot watches. **Nothing is placed on-chain** until a level triggers.
- Levels are fixed in BCH, so their USD values move with the BCH price.
- After a sharp fall through several levels, buys wait until the price settles.
- The grid ends at take profit or stop loss, or when the price falls far enough below the range.

## Requirements

- A Telegram bot token from [@BotFather](https://t.me/BotFather)
- Your numeric Telegram user ID
- A [Turso](https://turso.tech) database (URL and auth token)
- A host with a public HTTPS address, such as [Render](https://render.com)
- Node.js 22 for local development

## Configuration

| Variable | Required | Meaning |
| - | - | - |
| `TELEGRAM_BOT_TOKEN` | yes | From BotFather |
| `ALLOWED_TELEGRAM_USER_IDS` | yes | Comma-separated IDs allowed to use the bot |
| `TURSO_DATABASE_URL` | yes | Database URL |
| `TURSO_AUTH_TOKEN` | yes | Database token |
| `RENDER_EXTERNAL_URL` | yes | Public HTTPS URL of the app. Render sets it for you |
| `LIVE_TRADING` | no | `true` enables real trades. Default off |
| `WALLET_ENCRYPTION_KEY` | for live | At least 16 characters. Generate with `openssl rand -hex 32` |
| `MAX_LIVE_USD` | no | Largest live grid. Default `5` |
| `PORT` | no | Default `10000` |

Never commit `.env` or share these values. If you change or lose `WALLET_ENCRYPTION_KEY`, the stored wallet cannot be opened, so keep your seed backup.

`ALLOWED_TELEGRAM_USER_IDS` should normally hold **only your own ID**: every allowed user shares the same grids and wallet.

## Setup on Render

1. Run `npm install && npm test`, then push the repo to GitHub.
2. In Render: **New > Blueprint**, pick the repo and fill in the variables.
3. Open `https://<app>.onrender.com/health`. It should say `ok`.
4. Add an HTTP monitor (for example UptimeRobot) on that URL every 5 minutes, so the free service stays awake.
5. Send `/start` to your bot.

### Local or Codespaces

```bash
npm install
npm test
cp .env.example .env    # fill it in
set -a; . ./.env; set +a
npm start
```

`RENDER_EXTERNAL_URL` must be a publicly reachable HTTPS address (in Codespaces, set the forwarded port to public). Do not run two copies with the same bot token: the last one started receives the messages, while both may keep trading from the same database.

## Commands

| Command | What it does |
| - | - |
| `/grid` | Create a grid |
| `/status` | Running grids and profit or loss |
| `/details` | Open orders and trade history |
| `/balance` | Cash and tokens held by each grid |
| `/updates` | Status update interval: 15 min, 1 h, 6 h or off |
| `/pause`, `/resume` | Pause or resume all grids |
| `/stop` | End a grid. Live grids: sell the tokens or keep them |
| `/wallet` | Create, import, view or remove the live wallet |
| `/cancel` | Quit setup |
| `/help` | Help |

## Paper trading (start here)

1. Send `/grid`, pick a token and check its ID.
2. Pick a style and an amount.
3. Tap **Create PAPER**.
4. Watch several buys and sells before considering live mode.

Paper fills assume a 0.3% pool fee and 640 sats miner fee per trade. They ignore price impact and slippage, so real results can be worse.

## Live trading

1. Set `LIVE_TRADING=true` and `WALLET_ENCRYPTION_KEY`, then redeploy.
2. Send `/wallet` and **Create** (write the seed down; it is deleted after 5 minutes) or **Import** (seed phrase or WIF; your message is deleted right away).
3. Send BCH to the address shown: your investment plus at least 10,000 sats.
4. Send `/grid`, choose an amount within the limit, tap **Create LIVE** and confirm.
5. Check the transaction on ToknSight.

Limits: one live grid at a time, single address at `m/44'/145'/0'/0/0` (an imported HD wallet shows only that address).

If a broadcast result is unclear, or the bot stops in the middle of a trade, the grid pauses and is **not retried**. Check the wallet on ToknSight, then `/stop` that grid.

`/pause` stops new trades; it cannot cancel a transaction already sent. `LIVE_TRADING=false` stops live checks entirely, **including stop loss**.

## Project layout

```
src/index.ts     Telegram commands and price loop
src/engine/      paper and live trading, wallet, history, storage
src/grid/        grid and Cauldron logic from Purze Wallet
tests/           npm test
```

External services: Cauldron (Riften) pools and indexer, Coinbase BCH/USD price, Paytaca token registry, public Fulcrum servers, ToknSight links. An outage in any of them can delay or stop trading.

## Support this project ❤️

Donations are optional and appreciated. Please check the address before sending.

**BCH**

```
bitcoincash:qzpqd03t44jxhurupha9s2px0pv0ztpgcgardzcfkm
```

**CashToken-aware** (for tokens)

```
bitcoincash:zzpqd03t44jxhurupha9s2px0pv0ztpgcg6f7uk0fg
```
