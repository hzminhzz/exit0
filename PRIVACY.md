# Exit0 Privacy Policy

Effective Date: December 8, 2026  
Android Package: `com.exit0.app`  
Hosted Policy URL: https://exit0-8ceb0.web.app/privacy (mirror: https://exit0-api.minhvh-coding.workers.dev/privacy)

## 1. Non-Custodial Architecture
Exit0 is a non-custodial Solana Mobile wallet shield. Exit0 never requests, accesses, transmits, or stores seed phrases, private keys, or signing secrets. All Sign-In With Solana (SIWS) sessions and emergency swap transactions are signed locally inside your Solana Mobile wallet via Mobile Wallet Adapter / Seeker Connect.

## 2. Data Processed
- **Public Solana Wallet Address:** Used to query public on-chain balances, verify Seeker Genesis Token (SGT) tier, resolve public `.skr` domains, and monitor liquidity/Token-2022 risk signals.
- **Push Notification Token (Optional):** Stored only when notification permissions are granted, solely to deliver critical threat alerts via Expo / Firebase Cloud Messaging (FCM).
- **Camera Access (Optional):** Used strictly on-device when you open the QR scanner to read Solana mint addresses, DEX URLs, or wallet QR codes; camera frames are never recorded or uploaded.

## 3. Third-Party Services
- Market telemetry: CoinGecko API (*Data by CoinGecko API*).
- Swap routing & on-chain verification: Jupiter Swap v1 and Solana Mainnet RPC.
- Backend & push infrastructure: Cloudflare Workers, Neon Postgres, Firebase Cloud Messaging (FCM), and Firebase Hosting.

## 4. Retention & Deletion
Session bearer tokens expire automatically after 7 days. Disconnecting your wallet clears local session storage immediately. To request deletion of stored push tokens or watch entries for a wallet address, open an issue on the Exit0 GitHub repository.
