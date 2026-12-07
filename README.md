# Exit0

Exit0 is a Solana Mobile emergency wallet shield for Seeker and Android MWA wallets. It monitors long-tail Solana token holdings for LP drains, Token-2022 authority traps, insider dumps, and rapid drawdowns, and lets traders execute single-flight Slide-to-Eject swaps into Safe Harbor assets (`USDC`, `USDY`, `GLDx`, `XAUT0`).

> **Data by CoinGecko API** — All risk scores, threat levels, and eject recommendations are **Exit0 computed risk signals — not CoinGecko fields**.

## Core Domain Terms

- **Wallet Shield**: Aggregate worst-case threat posture (`Green`, `Amber`, `Red`, `Ejecting`, `Ejected`), 24h PnL summary, and riskiest active holding across a connected Solana wallet (surfaced on the dashboard and the 4×2 Android Home-Screen Widget).
- **Position Shield**: Stateful monitored holding keyed by `(wallet, mint, epoch)` and governed by the formally verified `@exit0/shield-machine` (Dafny + Z3 + Quint). Each epoch enforces cooldowns, authenticated actor permissions (`Monitor`, `WalletOwner`, `System`), single-flight 100% emergency ejection, and terminal `Ejected` status upon confirmed exit.
- **Token Scan**: Stateless pre-trade or Share-to-Scan risk report for any Solana token mint (or DEX pool URL resolved to its base mint), combining CoinGecko telemetry with live Solana Token-2022 mint extension decoding.

## How CoinGecko API Is Used

- **Portfolio & PnL**: `GET /onchain/wallets/{address}/balances?networks=solana&value_usd_min=1` and `GET /onchain/wallets/{address}/pnl?networks=solana` hydrate monitored holdings and wallet PnL.
- **Credit-Safe Baseline Monitoring**: 30s batched `GET /onchain/simple/networks/solana/token_price/{addresses}` (`include_total_reserve_in_usd=true`, `include_24hr_price_change=true`, `include_24hr_vol=true`) plus 5m `GET /onchain/networks/solana/tokens/multi/{addresses}?include=top_pools` track reserve deltas and short-window sell pressure within strict daily credit budgets.
- **On-Demand Real-Time Streaming**: CoinGecko WebSocket (`wss://stream.coingecko.com/v1`, `G1` `OnchainSimpleTokenPrice` and `G5` `OnchainPoolStats`) attaches only for active foreground sessions (5m idle TTL), `Amber`/`Red` triage (15m TTL), or Fire Drills, capped globally at `<= 10` mints.
- **Token Scan & Triage**: `GET /onchain/networks/solana/tokens/{address}/info`, `top_holders`, `trades`, and `pools/{address}` (for Dexscreener/GeckoTerminal pool-link resolution).
- All CoinGecko API keys stay strictly server-side in `apps/api` (never in the mobile app or repository).

## How Solana Is Used

- **Wallet & Signing**: Mobile Wallet Adapter via `@solana-mobile/seeker-connect-react-native` and `@solana/kit` on Android; server-issued Sign-In With Solana (SIWS) with atomic single-use nonces and address-derived signature verification (`@solana/wallet-standard-util`).
- **Seeker Genesis Token (SGT)**: Server-side mainnet verification via `@solana-mobile/skr-genesis-token` grants the Verified Seeker badge and expanded monitoring tier.
- **Token-2022 Extension Inspection**: Batched Solana mainnet `getMultipleAccounts` decoded via `@solana-program/token-2022` flags `PermanentDelegate`, `TransferHook`, `TransferFeeConfig`, `Pausable`, `DefaultAccountState`, `MintCloseAuthority`, and active SPL authorities.
- **Emergency Execution**: Server-orchestrated Jupiter Swap v1 (`/swap/v1/quote` + `/swap/v1/swap`) with `numRequiredSignatures === 1` verification, pre-flight `simulateTransaction({ sigVerify: false })`, MWA on-device signing, and `getSignatureStatuses` confirmation up to `lastValidBlockHeight`.

## Architecture & Packages

- `packages/shield-machine`: Formally verified Vibestack state machine (`spec/index.md`, Dafny 4.11 + Z3 + Quint, Effect 4.1.1).
- `apps/api`: Cloudflare Workers (`workerd` + `nodejs_compat`) backed by a single-writer SQLite Durable Object (`Exit0CoordinatorDO`) and `@exit0/shield-machine` (primary), with a Node 26 + Effect 4.1.1 + built-in `node:sqlite` fallback (`Dockerfile` / `railway.toml`).
- `apps/mobile`: Standalone Expo / React Native Android app (`com.exit0.app`) with Seeker Connect, 4×2 `Exit0Shield` Android widget, Share-to-Scan (`expo-share-intent`), and `expo-notifications`.

## Local Setup

Requires **Node 26+** and **pnpm 11+** for `packages/shield-machine` and `apps/api`, and **npm** for `apps/mobile`.

```bash
cp .env.example .env
# Fill in COINGECKO_API_KEY and SOLANA_MAINNET_RPC_URL in .env

# 1. Verify formal proofs and state machine tests
pnpm check:machine

# 2. Typecheck and test API
pnpm typecheck:api
pnpm test:api

# 3. Run API locally
pnpm dev:api
```

## Deploying `apps/api` to Cloudflare Workers + SQLite Durable Objects (Primary)

`apps/api` runs on Cloudflare Workers (`workerd` + `nodejs_compat`) backed by a single-writer SQLite Durable Object (`Exit0CoordinatorDO`) defined in `apps/api/wrangler.jsonc`. Zero secrets are stored in `wrangler.jsonc`.

```bash
cd apps/api

# 1. Authenticate Wrangler (interactive login or export CLOUDFLARE_API_TOKEN)
npx wrangler whoami

# 2. Set production secrets (never in wrangler.jsonc)
npx wrangler secret put COINGECKO_API_KEY
npx wrangler secret put SOLANA_MAINNET_RPC_URL
npx wrangler secret put SESSION_SIGNING_SECRET

# 3. Verify bundle + deploy
pnpm run typecheck:worker
pnpm run deploy:dry-run
pnpm run deploy:cf
```

After deploy, verify `GET https://<worker>.<subdomain>.workers.dev/health`, `GET https://<worker>.<subdomain>.workers.dev/favicon.ico`, and `GET https://<worker>.<subdomain>.workers.dev/.well-known/assetlinks.json` (served with exact `Content-Type: application/json` without `; charset=utf-8`, required by `solana-mobile/digital-asset-links-android` for MWA 2.0 Android identity verification).

## Building the Android APK (EAS)

`apps/mobile` is standalone `npm` (CNG-managed; never commit `apps/mobile/android/`) and pins `arm64-v8a` via `plugins/with-arm64-only.js`.

```bash
cd apps/mobile
npm run format:check && npx tsc --noEmit && npm run lint:check
npx vitest run --exclude scripts/reset-project.test.ts

# Internal preview APK
eas build --platform android --profile preview --non-interactive --wait

# Solana dApp Store release APK
eas build --platform android --profile dapp-store --non-interactive --wait
```

## Fallback: Deploying `apps/api` to Railway (Node 26 Docker)

1. Create a new Railway service pointed at this repository (`railway.toml` automatically selects `apps/api/Dockerfile` on `node:26-slim` with `/health` healthcheck).
2. Attach a persistent volume mounted at `/data`.
3. Configure service environment variables:
   - `SQLITE_PATH=/data/exit0.sqlite`
   - `PUBLIC_API_ORIGIN=https://<your-service>.up.railway.app`
   - `COINGECKO_API_KEY=<your-analyst-key>`
   - `SOLANA_MAINNET_RPC_URL=<your-dedicated-mainnet-rpc>`
   - `DAILY_CREDIT_CAP=20000`
   - `SGT_DEV_ALLOWLIST=<optional-comma-separated-wallets>`
4. Verify `GET https://<your-service>.up.railway.app/health` and `GET https://<your-service>.up.railway.app/favicon.ico`.
