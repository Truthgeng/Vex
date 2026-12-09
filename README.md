# Vex

Vex watches the crypto projects a KOL promotes and tells them on Telegram when the hype stops being real: insiders selling, bought followers, recycled X accounts, serial promoters. It pays for its own checks from a capped Altana tab on the user's passkey wallet, and never holds their keys.

Built for the Agents Open for Business hackathon (Loops House, Celo), Altana Agent Wallets track.

- Live app: https://vex-black.vercel.app
- The desk: https://vex-black.vercel.app/app
- Demo desk with sample data: https://vex-black.vercel.app/demo
- Proof of every charge and cap test: https://vex-black.vercel.app/proof
- Agent card: https://vex-black.vercel.app/agent.json

## The job it does

A KOL or community strategist puts their name behind projects. When the buzz turns out to be bots and the team quietly sells, their reputation takes the hit. Vex watches the projects they promote, re-checks them every day, and messages them on Telegram when something changes.

Vex pays for its own data, so it needs money it can spend while the user is away. It never gets their keys. The user opens a **tab**: an Altana session on their own passkey wallet that lets Vex call `USDT.transfer` only, up to a daily cap, until an end date. Celo enforces all three. The user can close the tab or withdraw at any time.

## How it works

1. **Wallet.** The user creates an Altana wallet with a passkey (Face ID or Touch ID). No seed phrase, no extension.
2. **Funding.** They send USDT on Celo for the checks. Altana's KeyStore also takes a one-time registration fee in CELO, priced in USD, when a new wallet registers its keys; the desk reads the fee and the wallet's CELO and says how much to add before the user hits an error.
3. **The tab.** For example 1 USDT a day for 7 days. They pick **Personal** (a KOL watching projects they promote) or **Project** (a team watching its own token); it only changes the wording.
4. **The watchlist.** They add projects: an X handle, a token on Celo or Ethereum, or both. The first deep check runs straight away and becomes the baseline.
5. **Every day** Vercel Cron calls `/api/cron` at 11:00 UTC, and Vex decides what to spend on each watch (see below). Each purchase is one USDT transfer from that user's tab. If a charge breaks the cap, the allowed call or the end date, Altana refuses it and the watch pauses.
6. **Data.** Vex buys its data through [buy](https://usebuy.ai) on Celo: TikHub's X tools and a Chainstack Celo RPC. Holders come free from Blockscout. Every paid call is listed on the report.
7. **Alerts.** On its own, Vex messages Telegram only when a verdict flips or a score moves 15 points or more. A deep check the user asks for always reports back.
8. **Proof.** Every charged check appears on `/proof` with its Celo transaction, marked as run on schedule or by the user.

## What a check looks at

- **Insiders (Celo and Ethereum).** The deployer and the 10 biggest wallets, read free from Blockscout on every run. Pools, lockers, bridges and exchange wallets are left out, since they hold tokens for everyone. Vex alerts when the deployer or a top wallet cuts its holding by 30% or more, or by 1% of supply outright, and when a new wallet suddenly holds 2%+.
- **Linked wallets (deep checks).** For the deployer and each top wallet, Vex reads who first funded it and who sent it its first tokens (free Blockscout calls, two at a time). Wallets that share a funder, were funded by the deployer, or got their first tokens from the deployer are grouped as one likely owner; a shared funder that is an exchange or a contract does not count. A group holding 10%+ of supply (or 3%+ with the deployer in it) lowers the score, and a group that cuts its holding by 30% together counts as an insider sale. On Ubeswap it found a top wallet funded by the deployer and four top wallets sharing one funder. Try it free: `GET /api/holders?chain=celo&contract=0x...&linked=1`.
- **The X account.** Through buy's X tools, paid on Celo:
  - **Username changes**, from X's "About this account". Only a rename in the last 12 months counts against a project; old rebrands are normal.
  - **Follower quality.** A sample of followers, counted as bought when they show two or more of: under 20 followers, under 90 days old, no picture, never posted.
  - **Engagement.** Likes per post against follower count, with a lower bar for big accounts, since engagement always falls as accounts grow.
- **Who's pushing it.** The accounts posting about the project, with followers, age and likes, and flags for brand-new accounts, tiny accounts and **serial promoters**: accounts that posted about 3 or more other projects Vex watches in the last 30 days. Each account is labelled *personal*, *team* (its bio names the project next to a role) or *official* (a handle built on the project's own). Only personal accounts count as promoters, and when 40% or more of the posts come from the project's own side, the score drops.
- **Transfers (Celo).** Token transfers through Chainstack: how many wallets, how concentrated, how much goes back and forth. The last hour is read first; a token busy enough to overflow a day's read (CELO itself, a big stablecoin) is judged on that hour.

Flags are signals, not proof, and every finding says where it came from.

`GET /api/holders?chain=celo&contract=0x...` returns the holder snapshot for any token, free.

## When a data source is down

buy's X search was switched off during the hackathon (`available: false` in its catalog; it answers 404 before any payment). Vex handles it without anyone noticing a broken page:

1. It still tries X search first on every run, so it switches back on its own.
2. If search is down, "Who's pushing it" reads the **replies under the project's latest posts** instead, and the findings say so.
3. If the first replies tool fails on the provider's side, the gateway reports the payment as not settled, and Vex tries the second replies tool at no extra cost.
4. If every source fails, the charge is refunded to the user's tab.

Within one check, the same paid request is bought once and shared.

### Known issue, 9 Dec 2026: buy's gateway backed up

After the deadline, buy's gateway started refusing payments with `verify_payment_failed: bad_signature (verify_busy)`, then settling them 90 to 150 seconds after the request. Checks with an X handle hung, and the agent paid for data that arrived too late to use. Vex now:

1. Caps every paid call at 40 seconds and the paid part of a check at 45, so a check never hangs.
2. Pays for at most two calls at once, and tries a call again when the gateway says `verify_busy` (nothing settles on a busy refusal, so this cannot pay twice).
3. After one slow or busy answer, stops paying the gateway for 15 minutes. Holder checks are free and keep working; the report says the X data is paused.
4. Shows the last X findings for that project, dated, when it has them. The score only uses what came in that day.
5. Charges the scan price, not the deep price, when the paid data could not be bought, and sends the difference back. A check with only an X handle is refused before any charge while the gateway is paused.

When the gateway recovers, Vex goes back to normal on its own.

## How Vex decides what to spend

A deep check costs five times a scan, so Vex doesn't buy one every day. The rules are fixed in `lib/server/watcher.ts`, so the same numbers always lead to the same decision:

1. **Deep check straight away** when there is no baseline yet, the watch has no X handle, a scan asked for one yesterday, or a week has passed since the last one.
2. **Otherwise a scan** (0.01 USDT, plus the free holder read), compared with the last deep check. Insider selling always counts, and so do big moves in post volume, new or tiny accounts, copy-paste posts, or how much the top 3 accounts post.
3. **Nothing moved:** stop. **Something moved:** read today's remaining allowance from the user's account on Celo. If a deep check fits, buy it. If not, say so, alert the user, and go deep on the next run.

Each decision is written in plain words to the activity feed, the watch and the Telegram alert.

## Proof the cap is real

"Test the cap" (in the wallet menu or the "Wallet and tab" view) asks Altana to move 0.01 USDT more than the tab has left today, with the same session key and call Vex uses for every check. The account refuses it. Every live result is listed on `/proof` with the cap and amount spent read from the chain. If a test ever went through, the code refunds it at once and the proof page says so.

## Onchain proof

| What | Where |
|---|---|
| Agent wallet | [`0x8b0EaB92617b04E46F8a8a29896C65bcf3c0C399`](https://celoscan.io/address/0x8b0EaB92617b04E46F8a8a29896C65bcf3c0C399) |
| ERC-8004 identity | agent #10275, [registration tx](https://celoscan.io/tx/0x4ef2b01dba701e2555f2abe25bd5184f90b324aa72af20d15d23f69a8ed84b6e) |
| A deep check charged from a tab | [tx](https://celoscan.io/tx/0x5249dc80f249c90b96856a7fc7f1ccfa52a906c7996fac758c6385f0a0b52c3d) (Ubeswap) |
| A scan run on schedule, no one clicking | [tx](https://celoscan.io/tx/0xe4bc247d28654e665b7035a18be22e96ea186b04837d90fb282bb389445e59db) |
| A cap test refused by Altana | listed on [/proof](https://vex-black.vercel.app/proof) (nothing reaches the chain) |
| A tab revoked by its owner | [tx](https://celoscan.io/tx/0xace9e473c96ee431ac0918367166e91b2ca8503febf32ba008e2bcb8b1907e99) (`KeyRevoked` on Altana's KeyStore, `Revoked` on the wallet) |
| Everything else | [/proof](https://vex-black.vercel.app/proof) |

The charges so far come from the builder's own test tab.

## Attribution

Altana SDK 1.2.0 tags every transaction it sends with ERC-8021. Vex passes `appCode: ["vex", ATTRIBUTION_CODE]`, so tab charges, opens, closes and withdrawals all carry the hackathon code `celo_ef8180832b68`. The agent's own wallet (refunds, ERC-8004 registration) tags with `@celo/attribution-tags`.

## Two payment modes

- **tab (default):** one capped charge per check from the user's wallet, then the agent pays the services from its own wallet. The cap is enforced onchain on every charge.
- **direct (`PAY_MODE=direct`, experimental):** the agent pays each service straight from the user's wallet with an ERC-1271 x402 signature (`fetchWithX402`). The SDK checks the cap before signing, but that check runs in the SDK and its count lives in memory, which resets on serverless hosting. So tab mode stays the default: its charges go through `execute`, where the chain enforces the cap.

## Pages

- `/` the landing page, with live counts from the proof record
- `/app` the real desk: guided setup, then a watchlist and a dossier per project (findings, score over time, holders, the X account, who's pushing it, what Vex spent), activity, and wallet and tab
- `/demo` the demo desk: sample data, a band on every screen saying so, and its own login, so it never replaces the real desk. Demo tabs are never charged, skipped by the daily run and kept off the proof page
- `/proof` every charge and cap test, with Celo transactions
- `/api/health` storage, Telegram bot and webhook status, no secrets

## Wallets and passkeys

- A new passkey wallet's key only reaches Altana's KeyStore with its first transaction, so the SDK can't recover it before then. The desk keeps the passkey's public details (credential id and public key, nothing secret) in the browser, and "I already have one" rebuilds them from two passkey signatures: two ECDSA signatures from one key share exactly one recoverable P-256 public key (`lib/client/passkeyRescue.ts`).
- A tab belongs to the browser that opened it: that browser holds the owner token Vex asks for on every call. On another browser, the desk offers "Close that tab from here". It revokes Vex's key with the wallet's passkey, and only once the key is gone onchain does the server forget the old tab, so the revoke itself is the proof of ownership.
- Revoking also removes Vex's key from Altana's KeyStore, so a new tab pays the CELO registration fee again. The setup screen reads the KeyStore and only asks for CELO when Vex's key isn't there.
- New passkeys are named with a date, so several on one device can be told apart.
- The wallet menu (click the address) has the full address, copy, USDT and CELO balances, Celoscan, Telegram, the cap test and switching wallets.

## Storage

Upstash Redis if `KV_REST_API_URL` and `KV_REST_API_TOKEN` are set. Otherwise a private Vercel Blob store (`BLOB_READ_WRITE_TOKEN`), one private JSON file per key. Without either, memory, for local runs only. Production uses Blob.

## Setup

```bash
npm install
cp .env.example .env.local
npm run keys          # paste the two keys into .env.local
npm run dev           # demo mode, sample data
npm test              # decision rules, alerts, insiders, account kinds, X account, passkey rescue
```

Going live on Celo mainnet:

1. Enroll on Loops House and put the code you get in `ATTRIBUTION_CODE` before any transaction.
2. Fund the agent wallet that `npm run keys` printed with a little CELO and USDT on Celo. It pays the services in USDT and gas in CELO or USDT.
3. In Vercel: connect a Blob store or Upstash Redis, set the env vars from `.env.example` with `MOCK=0`, and set `PUBLIC_URL`.
4. Telegram: make a bot with @BotFather, set the `TELEGRAM_*` vars, then run `npm run telegram` once.
5. Mint the ERC-8004 identity from the agent wallet: `npm run register`, or set `REGISTER_IDENTITY=1` and open `/api/identity?register=1` once.
6. Add the agent wallet to your hackathon entry.

## Test from the terminal

```bash
npm run cli -- wallet            # your test Altana wallet, fund it
npm run cli -- open-tab 1 7      # up to 1 USDT a day, 7 days
npm run cli -- check celo 0x71e26d0E519D14591b9dE9a0fE9513A398101490   # Ubeswap
npm run cli -- decide celo       # the daily decision: scan, deep only if something moved
npm run cli -- cap-test          # should be refused
npm run cli -- close-tab
```
