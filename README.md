# Exit0

**1-Swipe Escape From Rug Pulls on Solana Seeker & Android.**

Exit0 is a native, non-custodial Android emergency wallet shield built for Solana Seeker and Mobile Wallet Adapter (MWA) wallets. It monitors long-tail Solana holdings for liquidity drains, 7-day holder exodus, Sybil wash-farm traps, and Token-2022 authority traps — firing MAX-priority Android lockscreen siren alerts, updating a 4×2 home-screen shield widget, and executing single-flight haptic Slide-to-Eject swaps into Safe Harbor assets (`USDC`, `USDY`, `GLDx`, `XAUT0`).

> **[Data by CoinGecko API](https://www.coingecko.com/en/api)** — All risk scores, threat levels, and eject recommendations are **Exit0 computed risk signals — not CoinGecko fields**.

- **Demo Video (1:17, on real Android 15 + MWA):** [Watch on X](https://x.com/Michaelvu04/status/2130499803629199449)
- **Standalone Release APK (v1.0.1, arm64-v8a):** [Download Latest GitHub Release APK](https://github.com/hzminhzz/exit0/releases/latest)
- **Live API:** `https://exit0-api.minhvh-coding.workers.dev` (`/health`, `/.well-known/assetlinks.json`, `/privacy`)
- **Hosted Site & Privacy Policy (Firebase Hosting):** `https://exit0-8ceb0.web.app` ([Privacy Policy](https://exit0-8ceb0.web.app/privacy))
- **Built for the Long Tail Hackathon (Dec 2026):** All code written from scratch starting December 7, 2026.

## Screenshots

Captured directly from the standalone `v1.0.0` (`versionCode 6`) signed Release APK running on Android 15 (zero dev server):

| Wallet Shield & Active RED Siren | CoinGecko Verified RWA & 7d Sparkline | Stage 1/2 Pre-Rug & Token-2022 Audit | Live Jupiter v1 Slide-to-Eject |
| :---: | :---: | :---: | :---: |
| ![Wallet Shield & RED Siren](docs/screenshots/01-shield-siren.png) | ![TSLAx Token Audit & 7d Sparkline](docs/screenshots/02-rwa-token-audit.png) | ![Stage 1/2 Pre-Rug Intelligence](docs/screenshots/03-stage12-prerug.png) | ![Emergency Slide-to-Eject](docs/screenshots/04-slide-to-eject.png) |

## Core Domain Terms

- **Wallet Shield**: Aggregate worst-case threat posture (`Green`, `Amber`, `Red`, `Ejecting`, `Ejected`), 24h PnL summary, CoinGecko realized/unrealized PnL, and riskiest active holding across a connected Solana wallet (rendered on Shield home and the 4×2 Android Home-Screen Widget).
- **Position Shield**: Stateful monitored holding keyed by `(wallet, mint, epoch)` governed by the formally verified `@exit0/shield-machine` (Dafny + Z3 + Quint, 67 proofs across 12,000 traces). Enforces cooldowns, authenticated actor roles (`Monitor`, `WalletOwner`, `System`), single-flight 100% emergency ejection, and terminal `Ejected` state upon confirmed exit.
- **Token Audit**: Stateless pre-trade, QR-scan, or Share-to-Scan risk report for any Solana token mint (or DEX pool URL resolved to its base mint), combining CoinGecko Onchain pre-rug intelligence (7d holder sparkline, Sybil/bot tape, 5m/15m velocity, primary LP) with live Token-2022 mint extension decoding.

## How Coingecko API Is Used

All CoinGecko Pro API calls run strictly server-side in `apps/api` (`x-cg-pro-api-key` never enters the mobile APK or repository), guarded by a daily credit circuit breaker (`DAILY_CREDIT_CAP`, default `20,000`) and a 45-second Cloudflare Edge Cache on public scans:

- **Portfolio & Wallet PnL**: `GET /onchain/wallets/{address}/balances?networks=solana&value_usd_min=0.1` and `GET /onchain/wallets/{address}/pnl?networks=solana` hydrate monitored holdings (`>= $0.10`), allowlisted safe harbors, and wallet PnL.
- **Credit-Safe Baseline & Foreground Sweeps**: Batched `GET /onchain/simple/networks/solana/token_price/{addresses}` (`include_total_reserve_in_usd=true`, `include_24hr_price_change=true`, `include_24hr_vol=true`) plus `GET /onchain/networks/solana/tokens/multi/{addresses}?include=top_pools` track reserve drawdowns, 5m/15m price velocity, and 5m buy/sell flow on 15-minute Cloudflare Cron ticks (0 idle credit burn when no active mints) and 30-second foreground sweeps.
- **Stage 1/2 Pre-Rug Intelligence & Token Audit**:
  - `GET /onchain/networks/solana/tokens/{address}/info` (CoinGecko Verified ID for regulated RWA false-positive gating, GT Score, creation score, top-10 concentration, holder count)
  - `GET /onchain/networks/solana/tokens/{address}/holders_chart?days=7` (7-day holder trajectory sparkline, holder exodus drawdown, frozen Sybil holder detection)
  - `GET /onchain/networks/solana/tokens/{address}/trades` (on-demand bot tape / dust trade & clip-bot verification)
  - `GET /onchain/networks/solana/pools/{address}?include=base_token` (DexScreener / GeckoTerminal pool URL resolution to base mint)
- **Attribution**: Clickable `Data by CoinGecko API` attribution and computed-signal disclaimer are displayed across every mobile screen (`Shield`, `Scan`, `Token Audit`, `Emergency Eject`, `Sandbox`), the 4×2 Android widget, the hosted web page, and API JSON responses.

## How Solana Mobile Is Used

- **1-Tap Seeker Connect & MWA 2.0**: Native Android wallet connection and signing via `@solana-mobile/seeker-connect-react-native` and `@solana/kit`. Uses 1-prompt Sign-In With Solana (SIWS) with atomic Postgres single-use nonces (`@solana/wallet-standard-util`), with verified Ed25519 `signMessages` fallback (`64B` detached or MWA `message || 64B` payload) and exact `Content-Type: application/json` Digital Asset Links (`/.well-known/assetlinks.json`).
- **Seeker Genesis Token (SGT)**: Server-side mainnet SGT verification via `@solana-mobile/skr-genesis-token` unlocks the **Verified Seeker** badge and 4× Shield capacity (20 monitored tokens vs 5 standard), with graceful RPC degradation and clear status visibility for non-Seeker devices.
- **`.skr` Domain Resolution**: Server-side mainnet forward and reverse `.skr` resolution via `@solana-mobile/skr-domain` (`POST /v1/skr/resolve-domain` and `POST /v1/skr/resolve-address`), displaying `name.skr` alongside the connected wallet address and letting users mirror any `.skr` wallet in Shadow Watch.
- **Mobile-Native Android Surface**: MAX-priority alarm notification channel (`exit0-critical-v2`) with custom siren audio (`exit0_siren.wav`) + `EJECT NOW → USDC` / `SILENCE SIREN` actions + Firebase Cloud Messaging (FCM), haptic Reanimated `Slide-to-Eject`, native 4×2 Android home-screen widget (`react-native-android-widget`), on-device camera QR scanner (`expo-camera`), and Android `ACTION_SEND` Share-to-Scan (`expo-share-intent`).
- **Token-2022 & Jupiter v1 Execution**: Batched mainnet `getMultipleAccounts` decoded via `@solana-program/token-2022` flags `PermanentDelegate`, `TransferHook`, `TransferFeeConfig`, `Pausable`, `DefaultAccountState`, `MintCloseAuthority`, and live authority mutations. Emergency swaps use server-orchestrated Jupiter Swap v1 (`/swap/v1/quote` + `/swap/v1/swap`) with `numRequiredSignatures === 1` enforcement, pre-flight `simulateTransaction({ sigVerify: false })`, MWA on-device signing, and blockheight-bounded reconciliation.

## Architecture & Packages

- `packages/shield-machine`: Formally verified Vibestack state machine (`spec/index.md`, Dafny 4.11 + Z3 + Quint, Effect 4.1.1).
- `apps/api`: Stateless Cloudflare Workers (`workerd` + `nodejs_compat`) backed by **Neon Postgres 18** (`NEON_DATABASE_URL`, HTTP SQL driver) with 15-minute Cloudflare Cron ticks (`*/15 * * * *`) and 45s Edge Cache for public token scans. Includes an optional Durable Object (`Exit0CoordinatorDO`) fallback when `NEON_DATABASE_URL` is unset.
- `apps/mobile`: Standalone Expo 58 / React Native 0.88 native Android app (`com.exit0.app`, `arm64-v8a`), dApp Store publishing metadata (`apps/mobile/publishing/`), and EAS `dapp-store` APK build profile.
- `hosting/`: Firebase Hosting static site (`exit0-8ceb0.web.app`) serving the landing page, Privacy Policy (`/privacy`), Terms (`/terms`), and Android Digital Asset Links.

## Local Setup

Requires **Node 26+** (for `vibestack` formal proofs & `apps/api`), **pnpm 11+**, and **npm** (for `apps/mobile`).

```bash
# 1. Configure environment templates (never commit real secrets)
cp .env.example .env
cp apps/api/.dev.vars.example apps/api/.dev.vars
cp apps/mobile/.env.example apps/mobile/.env

# 2. Verify formal proofs and state machine tests (requires Node >= 26)
pnpm check:machine

# 3. Typecheck, test, and dry-run bundle the API
pnpm --filter @exit0/api run typecheck
pnpm --filter @exit0/api run typecheck:worker
pnpm --filter @exit0/api run test
pnpm --filter @exit0/api run deploy:dry-run

# 4. Run full API locally via Wrangler
pnpm --filter @exit0/api run dev:cf
```

## Deploying Backend & Firebase

### Cloudflare Workers + Neon Postgres 18

```bash
cd apps/api
npx wrangler secret put COINGECKO_API_KEY
npx wrangler secret put SOLANA_MAINNET_RPC_URL
npx wrangler secret put NEON_DATABASE_URL
npx wrangler secret put SESSION_SIGNING_SECRET
pnpm run deploy:cf
```

### Firebase Hosting & Android FCM (`exit0-8ceb0`)

```bash
# Deploy landing page, /privacy, /terms, and /.well-known/assetlinks.json
npx -y firebase-tools@latest deploy --only hosting --project exit0-8ceb0

# Fetch Android google-services.json (kept gitignored locally & stored as EAS file secret)
npx -y firebase-tools@latest apps:sdkconfig ANDROID <ANDROID_APP_ID> --project exit0-8ceb0 > apps/mobile/google-services.json
```

## Building the Standalone Release APK (EAS)

```bash
cd apps/mobile
npm run format:check && npx tsc --noEmit && npm run lint:check && npm run test

# Build release-signed arm64-v8a standalone APK for Solana dApp Store & Judges
eas build --platform android --profile dapp-store --non-interactive --wait
```
