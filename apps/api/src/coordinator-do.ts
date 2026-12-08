import { DurableObject } from "cloudflare:workers";
import {
  allowsMainnetBroadcast,
  allowsThreatSimulation,
  authenticateMonitor,
  authenticateSystem,
  authenticateWalletOwner,
  decodeState,
  EXEMPT_BLUECHIP_MINTS,
  SAFE_HARBOR_MINTS,
  ShieldRegistry,
  type AlarmState,
  type PortfolioMode as SpecPortfolioMode,
  type PositionEpochSnapshot,
  type SafeHarbor,
  type Shield,
} from "@exit0/shield-machine";
import { getBase58Encoder, isAddress } from "@solana/kit";
import { Effect } from "effect";
import {
  authenticateRequest,
  buildFallbackAuthMessage,
  consumeSiwsNonce,
  createSession,
  issueSiwsNonce,
  verifyWalletAuth,
  type SessionRecord,
} from "./cf/auth.ts";
import {
  canSpendCredits,
  fetchSimpleTokenPrices,
  fetchTokenHoldersChart,
  fetchTokenInfo,
  fetchTokensMulti,
  fetchTokenTrades,
  fetchWalletBalances,
  fetchWalletPnl,
  getTodayCredits,
  recordCredits,
  resolvePoolToBaseMint,
} from "./cf/coingecko.ts";
import { buildJupiterSwapTx, getJupiterQuote } from "./cf/jupiter.ts";
import {
  analyzeHoldersSeries,
  analyzeTradeTapeBotSignals,
  ATTRIBUTION,
  evaluateThreat,
  parseRollingSamples,
  RISK_DISCLAIMER,
  updateRollingWindowSamples,
  type MintSecurityAudit,
} from "./cf/risk.ts";
import {
  assertSingleSignerSwapTx,
  checkSignatureOnce,
  fetchWalletSgtMints,
  getWalletTokenBalanceRaw,
  inspectMintsBatch,
  reconcileUncertainEject,
  simulateUnsignedSwap,
} from "./cf/solana.ts";

export interface WorkerEnv {
  readonly COORDINATOR: DurableObjectNamespace;
  readonly PUBLIC_API_ORIGIN: string;
  readonly JUPITER_API_BASE_URL: string;
  readonly DAILY_CREDIT_CAP: string;
  readonly SGT_DEV_ALLOWLIST: string;
  readonly CORS_ORIGIN: string;
  readonly COINGECKO_API_KEY?: string;
  readonly SOLANA_MAINNET_RPC_URL?: string;
  readonly SESSION_SIGNING_SECRET?: string;
  readonly JUPITER_API_KEY?: string;
  readonly NEON_DATABASE_URL?: string;
}

const DRILL_DEFAULT_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const DRILL_SIM_INPUT_MINT = DRILL_DEFAULT_MINT;
const DRILL_SIM_AMOUNT_RAW = "100000000000";
const DRILL_SIM_DECIMALS = 5;
const DRILL_SIM_UI = 1_000_000;
const SCAN_CACHE_TTL_MS = 45_000;
const SCAN_CACHE_MAX_ENTRIES = 100;
const MIN_WATCH_USD = 0.1;
const MAX_GLOBAL_WS_MINTS = 10;
const FOREGROUND_IDLE_MS = 120_000;
const TRIAGE_WS_TTL_MS = 120_000;
const QUOTE_LOCK_TTL_SECS = 120;

export type PortfolioMode = "live" | "synthetic" | "shadow";

const SAFE_HARBOR_META: Record<
  Exclude<SafeHarbor, "NoTarget">,
  { readonly symbol: string; readonly name: string; readonly decimals: number }
> = {
  Usdc: { symbol: "USDC", name: "USD Coin", decimals: 6 },
  Usdy: { symbol: "USDY", name: "Ondo US Dollar Yield", decimals: 6 },
  Gldx: { symbol: "GLDx", name: "Gold xStock", decimals: 8 },
  Xaut0: { symbol: "XAUT0", name: "Tether Gold", decimals: 6 },
};

const SYNTHETIC_BASKET: ReadonlyArray<{
  readonly mint: string;
  readonly priceLookupMint: string;
  readonly symbol: string;
  readonly name: string;
  readonly decimals: number;
  readonly balanceUi: number;
  readonly balanceRaw: string;
  readonly fallbackPriceUsd: number;
  readonly isExempt: boolean;
  readonly initialStatus?: "Green" | "Amber" | "Red";
  readonly initialReason?: string;
}> = [
  {
    mint: "11111111111111111111111111111111",
    priceLookupMint: "So11111111111111111111111111111111111111112",
    symbol: "SOL",
    name: "Solana",
    decimals: 9,
    balanceUi: 5.0,
    balanceRaw: "5000000000",
    fallbackPriceUsd: 61,
    isExempt: true,
  },
  {
    mint: SAFE_HARBOR_MINTS.Usdc,
    priceLookupMint: SAFE_HARBOR_MINTS.Usdc,
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
    balanceUi: 450.0,
    balanceRaw: "450000000",
    fallbackPriceUsd: 1,
    isExempt: true,
  },
  {
    mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    priceLookupMint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    symbol: "BONK",
    name: "Bonk",
    decimals: 5,
    balanceUi: 12_000_000,
    balanceRaw: "1200000000000",
    fallbackPriceUsd: 0.000002,
    isExempt: false,
    initialStatus: "Green",
  },
  {
    mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
    priceLookupMint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
    symbol: "WIF",
    name: "dogwifhat",
    decimals: 6,
    balanceUi: 45,
    balanceRaw: "45000000",
    fallbackPriceUsd: 0.125,
    isExempt: false,
    initialStatus: "Amber",
    initialReason: "[SYNTHETIC] Simulated -24% 15m drawdown — test 5% Amber Slide-to-Eject",
  },
  {
    mint: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
    priceLookupMint: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
    symbol: "POPCAT",
    name: "Popcat",
    decimals: 9,
    balanceUi: 320,
    balanceRaw: "320000000000",
    fallbackPriceUsd: 0.024,
    isExempt: false,
    initialStatus: "Red",
    initialReason: "[SYNTHETIC] Simulated 48% primary LP drain — test 15% Red Slide-to-Eject",
  },
];

const DO_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS siws_nonces (
  nonce TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  seeker_verified INTEGER NOT NULL,
  sgt_mints_json TEXT NOT NULL,
  watch_cap INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS watched_wallets (
  wallet TEXT PRIMARY KEY,
  push_token TEXT,
  active_foreground_until INTEGER NOT NULL DEFAULT 0,
  summary_json TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS shield_positions (
  wallet TEXT NOT NULL,
  mint TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  state_json TEXT NOT NULL,
  session_uncertain INTEGER NOT NULL DEFAULT 0,
  quote_expires_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (wallet, mint, epoch)
);

CREATE TABLE IF NOT EXISTS credit_usage (
  day_utc TEXT PRIMARY KEY,
  credits_used REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS alarm_schedule (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  next_rest_at INTEGER NOT NULL DEFAULT 0,
  next_rpc_at INTEGER NOT NULL DEFAULT 0,
  next_ws_idle_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS token_telemetry (
  mint TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  name TEXT NOT NULL,
  decimals INTEGER NOT NULL DEFAULT 6,
  image_url TEXT,
  coingecko_coin_id TEXT,
  gt_score REAL,
  pool_address TEXT,
  price_usd REAL NOT NULL DEFAULT 0,
  peak_price_15m REAL NOT NULL DEFAULT 0,
  reserve_usd REAL NOT NULL DEFAULT 0,
  peak_reserve_15m REAL NOT NULL DEFAULT 0,
  total_reserve_usd REAL NOT NULL DEFAULT 0,
  peak_total_reserve_15m REAL NOT NULL DEFAULT 0,
  price_change_24h REAL NOT NULL DEFAULT 0,
  mint_audit_json TEXT,
  snapshot_hash TEXT,
  clean_ticks INTEGER NOT NULL DEFAULT 0,
  reasons_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS wallet_holdings (
  wallet TEXT NOT NULL,
  mint TEXT NOT NULL,
  symbol TEXT NOT NULL,
  name TEXT NOT NULL,
  decimals INTEGER NOT NULL DEFAULT 6,
  balance_raw TEXT NOT NULL DEFAULT '0',
  balance_ui REAL NOT NULL DEFAULT 0,
  value_usd REAL NOT NULL DEFAULT 0,
  price_change_24h REAL NOT NULL DEFAULT 0,
  is_exempt INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (wallet, mint)
);

CREATE TABLE IF NOT EXISTS eject_inflight (
  wallet TEXT NOT NULL,
  mint TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  target TEXT NOT NULL,
  signature TEXT,
  prior_raw_balance TEXT NOT NULL DEFAULT '0',
  last_valid_block_height INTEGER NOT NULL DEFAULT 0,
  quote_expires_at INTEGER NOT NULL DEFAULT 0,
  is_drill INTEGER NOT NULL DEFAULT 0,
  drill_mode TEXT NOT NULL DEFAULT 'mainnet',
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (wallet, mint)
);

INSERT OR IGNORE INTO alarm_schedule (id, next_rest_at, next_rpc_at, next_ws_idle_at)
VALUES (1, 0, 0, 0);
`;

const STATUS_RANK: Record<string, number> = {
  Red: 5,
  Ejecting: 4,
  Amber: 3,
  Green: 2,
  Ejected: 1,
};

function toSpecPortfolioMode(mode: PortfolioMode): SpecPortfolioMode {
  if (mode === "synthetic") return "Synthetic";
  if (mode === "shadow") return "Shadow";
  return "Live";
}

function migrateLegacyShieldRow(raw: unknown): unknown {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (!("alarm" in obj) || !("alarmAckAt" in obj) || !("pushCount" in obj)) {
      const status = typeof obj.status === "string" ? obj.status : "Green";
      const alertCount = typeof obj.alertCount === "number" ? obj.alertCount : 0;
      return {
        ...obj,
        alarm:
          obj.alarm ??
          (status === "Red" ? "Siren" : status === "Amber" ? "Banner" : "Silent"),
        alarmAckAt: typeof obj.alarmAckAt === "number" ? obj.alarmAckAt : 0,
        pushCount: typeof obj.pushCount === "number" ? obj.pushCount : alertCount,
      };
    }
  }
  return raw;
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function parseSafeHarbor(value: unknown): Exclude<SafeHarbor, "NoTarget"> | null {
  if (value === "Usdc" || value === "Usdy" || value === "Gldx" || value === "Xaut0") {
    return value;
  }
  return null;
}

function safeDecodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function formatPnlLabel(usd: number): string {
  const sign = usd >= 0 ? "+" : "-";
  const formatted = Math.abs(usd).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}$${formatted} (24h)`;
}

export class Exit0CoordinatorDO extends DurableObject<WorkerEnv> {
  private cgWs: WebSocket | null = null;
  private wsSubscribedMints = new Set<string>();
  private wsSubscribedPools = new Set<string>();
  private registryService: ShieldRegistry["Service"] | null = null;
  private scanIpHits = new Map<string, { windowStart: number; count: number }>();
  private nonceIpHits = new Map<string, { windowStart: number; count: number }>();
  private scanCache = new Map<string, { expiresAt: number; payload: unknown }>();
  private wsLiveStats = new Map<string, { bvo: number; svo: number; updatedAt: number }>();
  private wsEvalLastAt = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(DO_SCHEMA_SQL);
      const cols = this.ctx.storage.sql
        .exec<{ name: string }>("PRAGMA table_info(watched_wallets)")
        .toArray()
        .map((c) => c.name);
      if (!cols.includes("portfolio_mode")) {
        this.ctx.storage.sql.exec(
          "ALTER TABLE watched_wallets ADD COLUMN portfolio_mode TEXT NOT NULL DEFAULT 'live'",
        );
      }
      if (!cols.includes("shadow_wallet")) {
        this.ctx.storage.sql.exec("ALTER TABLE watched_wallets ADD COLUMN shadow_wallet TEXT");
      }
      const telCols = this.ctx.storage.sql
        .exec<{ name: string }>("PRAGMA table_info(token_telemetry)")
        .toArray()
        .map((c) => c.name);
      const telemetryMigrations: ReadonlyArray<readonly [string, string]> = [
        ["price_samples_json", "TEXT NOT NULL DEFAULT '[]'"],
        ["gt_score_creation", "REAL"],
        ["holder_dd_pct", "REAL"],
        ["holder_peak_count", "INTEGER"],
        ["frozen_sybil", "INTEGER NOT NULL DEFAULT 0"],
        ["holders_checked_at", "INTEGER NOT NULL DEFAULT 0"],
        ["h24_volume_usd", "REAL NOT NULL DEFAULT 0"],
      ];
      for (const [col, def] of telemetryMigrations) {
        if (!telCols.includes(col)) {
          this.ctx.storage.sql.exec(`ALTER TABLE token_telemetry ADD COLUMN ${col} ${def}`);
        }
      }
      await this.initRegistry();
    });
  }

  private getWalletMode(wallet: string): {
    readonly portfolioMode: PortfolioMode;
    readonly shadowWallet: string | null;
  } {
    const row = this.ctx.storage.sql
      .exec<{ portfolio_mode: string | null; shadow_wallet: string | null }>(
        "SELECT portfolio_mode, shadow_wallet FROM watched_wallets WHERE wallet = ?",
        wallet,
      )
      .toArray()[0];
    const raw = row?.portfolio_mode;
    const portfolioMode: PortfolioMode =
      raw === "synthetic" || raw === "shadow" ? raw : "live";
    return { portfolioMode, shadowWallet: row?.shadow_wallet ?? null };
  }

  private async clearSimulatedPortfolio(wallet: string): Promise<void> {
    const simKey = `sim:${wallet}`;
    this.ctx.storage.sql.exec("DELETE FROM wallet_holdings WHERE wallet = ?", simKey);
    this.ctx.storage.sql.exec("DELETE FROM shield_positions WHERE wallet = ?", simKey);
    this.ctx.storage.sql.exec("DELETE FROM eject_inflight WHERE wallet = ?", simKey);
    this.registryService = null;
    await this.initRegistry();
  }

  private get creditCap(): number {
    return Number.parseInt(this.env.DAILY_CREDIT_CAP || "20000", 10) || 20000;
  }

  private get rpcUrl(): string {
    return this.env.SOLANA_MAINNET_RPC_URL || "https://api.mainnet-beta.solana.com";
  }

  private get signingSecret(): string {
    return this.env.SESSION_SIGNING_SECRET || "exit0-local-dev-secret";
  }

  private get devAllowlist(): Set<string> {
    return new Set(
      (this.env.SGT_DEV_ALLOWLIST || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }

  private async initRegistry(): Promise<ShieldRegistry["Service"]> {
    if (this.registryService !== null) return this.registryService;
    const registry = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* ShieldRegistry;
      }).pipe(Effect.provide(ShieldRegistry.layer)),
    );

    const rows = this.ctx.storage.sql
      .exec<{
        wallet: string;
        mint: string;
        epoch: number;
        state_json: string;
        session_uncertain: number;
      }>(
        `SELECT p.wallet, p.mint, p.epoch, p.state_json, p.session_uncertain
         FROM shield_positions p
         INNER JOIN (
           SELECT wallet, mint, MAX(epoch) AS max_epoch
           FROM shield_positions
           GROUP BY wallet, mint
         ) latest
           ON p.wallet = latest.wallet
          AND p.mint = latest.mint
          AND p.epoch = latest.max_epoch`,
      )
      .toArray();

    for (const row of rows) {
      const parsed: unknown = migrateLegacyShieldRow(JSON.parse(row.state_json));
      const validShield: Shield = await Effect.runPromise(decodeState(parsed));
      await Effect.runPromise(
        registry.hydrate(row.wallet, row.mint, row.epoch, validShield, row.session_uncertain === 1),
      );
    }

    this.registryService = registry;
    return registry;
  }

  private async dispatchPushAlert(
    wallet: string,
    payload: {
      readonly mint: string;
      readonly symbol: string;
      readonly status: Shield["status"];
      readonly alarm: AlarmState;
      readonly reason: string;
      readonly isDrill?: boolean;
      readonly isSimulated?: boolean;
      readonly simMode?: "synthetic" | "shadow";
    },
  ): Promise<void> {
    const baseWallet = wallet.replace(/^(?:sim:|drill:)/, "");
    const row = this.ctx.storage.sql
      .exec<{ push_token: string | null }>(
        "SELECT push_token FROM watched_wallets WHERE wallet = ?",
        baseWallet,
      )
      .toArray()[0];
    const token = row?.push_token?.trim();
    if (!token || !token.startsWith("ExponentPushToken[")) return;

    const prefix = payload.isDrill
      ? "[DRILL] "
      : payload.simMode === "shadow"
        ? "[SHADOW] "
        : payload.simMode === "synthetic"
          ? "[SYNTH] "
          : "";
    const title =
      payload.alarm === "Siren"
        ? `🚨 ${prefix}EXIT0 RED SIREN: ${payload.symbol}`
        : `⚠️ ${prefix}EXIT0 ${payload.status.toUpperCase()}: ${payload.symbol}`;
    try {
      await fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          to: token,
          priority: "high",
          channelId: "exit0-critical-v2",
          categoryId: "exit0-emergency",
          sound: "exit0_siren.wav",
          title,
          body: payload.reason,
          data: {
            mint: payload.mint,
            symbol: payload.symbol,
            status: payload.status,
            alarm: payload.alarm,
            isDrill: Boolean(payload.isDrill),
            isSimulated: Boolean(payload.isSimulated),
            simMode: payload.simMode ?? "",
          },
        }),
      });
    } catch {
      // Best-effort push delivery; never fail state persistence
    }
  }

  private persistPosition(snap: PositionEpochSnapshot): void {
    const nowSec = Math.floor(Date.now() / 1000);
    this.ctx.storage.sql.exec(
      `INSERT INTO shield_positions (wallet, mint, epoch, state_json, session_uncertain, quote_expires_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(wallet, mint, epoch) DO UPDATE SET
         state_json = excluded.state_json,
         session_uncertain = excluded.session_uncertain,
         quote_expires_at = excluded.quote_expires_at,
         updated_at = excluded.updated_at`,
      snap.wallet,
      snap.mint,
      snap.epoch,
      JSON.stringify(snap.shield),
      snap.sessionUncertain ? 1 : 0,
      snap.shield.quoteExpiresAt,
      nowSec,
    );
  }

  private async scheduleNextAlarm(): Promise<void> {
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const sched = this.ctx.storage.sql
      .exec<{ next_rest_at: number; next_rpc_at: number; next_ws_idle_at: number }>(
        "SELECT next_rest_at, next_rpc_at, next_ws_idle_at FROM alarm_schedule WHERE id = 1",
      )
      .one();

    const quoteRows = this.ctx.storage.sql
      .exec<{ min_exp: number | null }>(
        `SELECT MIN(quote_expires_at) AS min_exp FROM shield_positions
         WHERE quote_expires_at > ? AND state_json LIKE '%"status":"Ejecting"%'`,
        nowSec,
      )
      .toArray();
    const minQuoteExpMs =
      quoteRows[0]?.min_exp !== null && quoteRows[0]?.min_exp !== undefined
        ? quoteRows[0].min_exp * 1000
        : 0;

    const inflightRows = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM eject_inflight WHERE is_drill = 0")
      .one();
    const reconcileAtMs = inflightRows.cnt > 0 ? nowMs + 8_000 : 0;

    // Never schedule an alarm in the past (prevents infinite tight-spin DO row-read exhaustion)
    const wsIdleCandidate = this.cgWs !== null && sched.next_ws_idle_at > 0 ? sched.next_ws_idle_at : 0;
    const candidates = [
      sched.next_rest_at,
      sched.next_rpc_at,
      wsIdleCandidate,
      minQuoteExpMs,
      reconcileAtMs,
    ].filter((ts) => ts > 0);

    if (candidates.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }

    const nextAlarmMs = Math.max(Math.min(...candidates), nowMs + 5_000);
    await this.ctx.storage.setAlarm(nextAlarmMs);
  }

  private async ensureOnDemandCoinGeckoWs(
    mints: ReadonlyArray<string>,
    pools: ReadonlyArray<string>,
    idleTtlMs: number,
  ): Promise<void> {
    const apiKey = this.env.COINGECKO_API_KEY;
    if (!apiKey || mints.length === 0) return;
    if (!canSpendCredits(this.ctx.storage.sql, this.creditCap, 1)) return;

    const boundedMints = mints.slice(0, MAX_GLOBAL_WS_MINTS);
    const boundedPools = pools.filter(Boolean).slice(0, MAX_GLOBAL_WS_MINTS);
    const nextIdle = Date.now() + idleTtlMs;

    if (this.cgWs === null) {
      try {
        const resp = await fetch("https://stream.coingecko.com/v1", {
          headers: {
            Upgrade: "websocket",
            "x-cg-pro-api-key": apiKey,
          },
        });
        const ws = resp.webSocket;
        if (!ws) return;
        ws.accept();
        this.cgWs = ws;
        this.wsSubscribedMints.clear();
        this.wsSubscribedPools.clear();

        ws.addEventListener("message", (event) => {
          this.handleCoinGeckoWsMessage(String(event.data));
        });
        ws.addEventListener("close", () => {
          if (this.cgWs === ws) {
            this.cgWs = null;
            this.wsSubscribedMints.clear();
            this.wsSubscribedPools.clear();
          }
        });

        ws.send(
          JSON.stringify({
            command: "subscribe",
            identifier: JSON.stringify({ channel: "OnchainSimpleTokenPrice" }),
          }),
        );
        if (boundedPools.length > 0) {
          ws.send(
            JSON.stringify({
              command: "subscribe",
              identifier: JSON.stringify({ channel: "OnchainPoolStats" }),
            }),
          );
        }
      } catch {
        return;
      }
    }

    if (this.cgWs !== null) {
      const mintDiff = boundedMints.some((m) => !this.wsSubscribedMints.has(m));
      if (mintDiff) {
        try {
          this.cgWs.send(
            JSON.stringify({
              command: "message",
              identifier: JSON.stringify({ channel: "OnchainSimpleTokenPrice" }),
              data: JSON.stringify({
                "network_id:token_addresses": boundedMints.map((m) => `solana:${m}`),
                action: "set_tokens",
              }),
            }),
          );
          this.wsSubscribedMints = new Set(boundedMints);
        } catch {
          this.closeCoinGeckoWs("send-failed");
        }
      }

      const poolDiff = boundedPools.some((p) => !this.wsSubscribedPools.has(p));
      if (poolDiff && boundedPools.length > 0 && this.cgWs !== null) {
        try {
          this.cgWs.send(
            JSON.stringify({
              command: "message",
              identifier: JSON.stringify({ channel: "OnchainPoolStats" }),
              data: JSON.stringify({
                "network_id:pool_addresses": boundedPools.map((p) => `solana:${p}`),
                action: "set_pools",
              }),
            }),
          );
          this.wsSubscribedPools = new Set(boundedPools);
        } catch {
          this.closeCoinGeckoWs("send-failed");
        }
      }

      const existing = this.ctx.storage.sql
        .exec<{ next_ws_idle_at: number }>(
          "SELECT next_ws_idle_at FROM alarm_schedule WHERE id = 1",
        )
        .one();
      if (nextIdle > existing.next_ws_idle_at) {
        this.ctx.storage.sql.exec(
          "UPDATE alarm_schedule SET next_ws_idle_at = ? WHERE id = 1",
          nextIdle,
        );
        await this.scheduleNextAlarm();
      }
    }
  }

  private handleCoinGeckoWsMessage(raw: string): void {
    try {
      const msg = JSON.parse(raw) as Record<string, unknown>;
      const ch = msg.c;
      if (ch !== "G1" && ch !== "G5") return;
      recordCredits(this.ctx.storage.sql, 0.1);
      if (!canSpendCredits(this.ctx.storage.sql, this.creditCap, 0.1)) {
        this.closeCoinGeckoWs("credit-cap");
        return;
      }
      const nowSec = Math.floor(Date.now() / 1000);
      if (ch === "G1" && typeof msg.ta === "string") {
        const mint = msg.ta;
        const price = typeof msg.p === "number" ? msg.p : 0;
        const reserve = typeof msg.r === "number" ? msg.r : 0;
        const totalReserve = typeof msg.tr === "number" ? msg.tr : 0;
        const pp = typeof msg.pp === "number" ? msg.pp : 0;
        const pa = typeof msg.pa === "string" ? msg.pa : null;
        const prev = this.ctx.storage.sql
          .exec<{ price_samples_json: string | null }>(
            "SELECT price_samples_json FROM token_telemetry WHERE mint = ?",
            mint,
          )
          .toArray()[0];
        const rolling = updateRollingWindowSamples(
          parseRollingSamples(prev?.price_samples_json),
          nowSec,
          price,
          reserve,
          totalReserve,
        );
        this.ctx.storage.sql.exec(
          `UPDATE token_telemetry
           SET price_usd = ?,
               peak_price_15m = ?,
               reserve_usd = ?,
               peak_reserve_15m = ?,
               total_reserve_usd = ?,
               peak_total_reserve_15m = ?,
               price_samples_json = ?,
               price_change_24h = ?,
               pool_address = COALESCE(?, pool_address),
               updated_at = ?
           WHERE mint = ?`,
          price,
          rolling.peakPrice15mUsd,
          reserve,
          rolling.peakPrimaryReserve15mUsd,
          totalReserve,
          rolling.peakTotalReserve15mUsd,
          JSON.stringify(rolling.samples),
          pp,
          pa,
          nowSec,
          mint,
        );
        const nowMs = Date.now();
        const lastEval = this.wsEvalLastAt.get(mint) ?? 0;
        if (nowMs - lastEval >= 1_000) {
          this.wsEvalLastAt.set(mint, nowMs);
          this.ctx.waitUntil(this.evaluateMintFromWsTick(mint).catch(() => undefined));
        }
      } else if (ch === "G5" && typeof msg.pa === "string" && typeof msg.m5 === "object" && msg.m5 !== null) {
        const m5 = msg.m5 as { bvo?: number; svo?: number };
        this.wsLiveStats.set(msg.pa, {
          bvo: typeof m5.bvo === "number" ? m5.bvo : 0,
          svo: typeof m5.svo === "number" ? m5.svo : 0,
          updatedAt: Date.now(),
        });
      }
    } catch {
      // Ignore non-JSON heartbeat frames
    }
  }

  private closeCoinGeckoWs(reason = "idle-ttl"): void {
    if (this.cgWs !== null) {
      try {
        this.cgWs.close(1000, reason);
      } catch {
        // Already closed
      }
      this.cgWs = null;
      this.wsSubscribedMints.clear();
      this.wsSubscribedPools.clear();
    }
    this.ctx.storage.sql.exec("UPDATE alarm_schedule SET next_ws_idle_at = 0 WHERE id = 1");
  }

  private async rebuildWalletSummary(wallet: string): Promise<{
    readonly status: "GREEN" | "AMBER" | "RED" | "EJECTING" | "EJECTED";
    readonly pnl24hUsd: string;
    readonly totalValueUsd: number;
    readonly riskiestSymbol: string;
    readonly riskiestMint: string | null;
    readonly riskiestDetail: string;
    readonly updatedLabel: string;
    readonly updatedAt: number;
    readonly attribution: string;
    readonly disclaimer: string;
  }> {
    const { portfolioMode } = this.getWalletMode(wallet);
    const isSim = portfolioMode !== "live";
    const activeKey = isSim ? `sim:${wallet}` : wallet;
    const simTag = portfolioMode === "synthetic" ? "[SYNTH]" : portfolioMode === "shadow" ? "[SHADOW]" : "";

    const registry = await this.initRegistry();
    const realPositions = await Effect.runPromise(registry.listForWallet(activeKey));
    const drillPositions = isSim ? [] : await Effect.runPromise(registry.listForWallet(`drill:${wallet}`));
    const activeDrill = drillPositions.find((p) => p.shield.status !== "Ejected");
    const combined = activeDrill ? [...realPositions, activeDrill] : realPositions;

    const holdings = this.ctx.storage.sql
      .exec<{
        mint: string;
        symbol: string;
        value_usd: number;
        price_change_24h: number;
      }>("SELECT mint, symbol, value_usd, price_change_24h FROM wallet_holdings WHERE wallet = ?", activeKey)
      .toArray();
    const holdingMap = new Map(holdings.map((h) => [h.mint, h]));

    let totalValueUsd = 0;
    let delta24hUsd = 0;
    for (const h of holdings) {
      totalValueUsd += h.value_usd;
      const pct = h.price_change_24h / 100;
      if (pct > -0.99) {
        delta24hUsd += h.value_usd - h.value_usd / (1 + pct);
      }
    }

    let worstStatus: Shield["status"] = "Green";
    let worstAlarm: AlarmState = "Silent";
    let worstRank = 0;
    let riskiestSymbol = isSim ? `${simTag} Portfolio` : "SOL";
    let riskiestMint: string | null = null;
    let riskiestDetail = isSim
      ? `${portfolioMode === "synthetic" ? "Synthetic demo" : "Shadow mirror"} — live CoinGecko prices`
      : "Monitoring active";

    for (const pos of combined) {
      if (pos.shield.alarm === "Siren") {
        worstAlarm = "Siren";
      } else if (pos.shield.alarm === "Banner" && worstAlarm === "Silent") {
        worstAlarm = "Banner";
      }
      const rank = STATUS_RANK[pos.shield.status] ?? 0;
      if (rank > worstRank) {
        worstRank = rank;
        worstStatus = pos.shield.status;
        const isDrillPos = pos.wallet.startsWith("drill:");
        const h = holdingMap.get(pos.mint);
        const tel = this.ctx.storage.sql
          .exec<{ symbol: string; reasons_json: string }>(
            "SELECT symbol, reasons_json FROM token_telemetry WHERE mint = ?",
            pos.mint,
          )
          .toArray()[0];
        const baseSym = h?.symbol ?? tel?.symbol ?? pos.mint.slice(0, 6);
        riskiestSymbol = isDrillPos
          ? `[DRILL] ${tel?.symbol ?? h?.symbol ?? "BONK"}`
          : isSim
            ? `${simTag} ${baseSym}`
            : baseSym;
        riskiestMint = pos.mint;
        const reasons = tel ? (JSON.parse(tel.reasons_json) as string[]) : [];
        riskiestDetail = isDrillPos
          ? "Simulated Fire Drill — tap to Slide-to-Eject"
          : (reasons[0] ??
            (pos.shield.lastTrigger !== "NoTrigger"
              ? `Trigger: ${pos.shield.lastTrigger}`
              : isSim
                ? `${portfolioMode === "synthetic" ? "Synthetic demo" : "Shadow mirror"} — monitoring active`
                : "Monitoring active"));
      }
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const summary = {
      status: worstStatus.toUpperCase() as "GREEN" | "AMBER" | "RED" | "EJECTING" | "EJECTED",
      alarm: worstAlarm,
      pnl24hUsd: formatPnlLabel(delta24hUsd),
      totalValueUsd: Number(totalValueUsd.toFixed(2)),
      riskiestSymbol,
      riskiestMint,
      riskiestDetail,
      updatedLabel: ATTRIBUTION,
      updatedAt: nowSec,
      attribution: ATTRIBUTION,
      disclaimer: RISK_DISCLAIMER,
    };

    this.ctx.storage.sql.exec(
      `INSERT INTO watched_wallets (wallet, summary_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(wallet) DO UPDATE SET
         summary_json = excluded.summary_json,
         updated_at = excluded.updated_at`,
      wallet,
      JSON.stringify(summary),
      nowSec,
    );

    return summary;
  }

  private hasActiveForeground(nowMs: number): boolean {
    const row = this.ctx.storage.sql
      .exec<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM watched_wallets WHERE active_foreground_until > ?",
        nowMs,
      )
      .one();
    return row.cnt > 0;
  }

  private getMonitorableMints(nowMs: number): string[] {
    const rows = this.ctx.storage.sql
      .exec<{ mint: string }>(
        `SELECT DISTINCT mint FROM wallet_holdings
         WHERE is_exempt = 0
           AND balance_ui > 0
           AND (
             wallet IN (SELECT wallet FROM watched_wallets WHERE COALESCE(portfolio_mode, 'live') = 'live')
             OR wallet IN (SELECT 'sim:' || wallet FROM watched_wallets WHERE COALESCE(portfolio_mode, 'live') != 'live' AND active_foreground_until > ?)
           )`,
        nowMs,
      )
      .toArray();
    return rows.map((r) => r.mint);
  }

  private async rearmAlarmsIfSleeping(nowMs: number): Promise<void> {
    this.ctx.storage.sql.exec(
      `UPDATE alarm_schedule
       SET next_rest_at = CASE WHEN next_rest_at = 0 THEN ? ELSE next_rest_at END,
           next_rpc_at = CASE WHEN next_rpc_at = 0 THEN ? ELSE next_rpc_at END
       WHERE id = 1`,
      nowMs + 30_000,
      nowMs + 300_000,
    );
    await this.scheduleNextAlarm();
  }

  private async runBaselineRestSweep(): Promise<void> {
    const apiKey = this.env.COINGECKO_API_KEY;
    if (!apiKey) return;
    const nowMs = Date.now();
    const mints = this.getMonitorableMints(nowMs);
    if (mints.length === 0) return;

    const prices = await fetchSimpleTokenPrices(apiKey, this.ctx.storage.sql, this.creditCap, mints);
    const nowSec = Math.floor(Date.now() / 1000);
    const registry = await this.initRegistry();
    const monitor = authenticateMonitor();

    const escalateMints: string[] = [];
    const escalatePools: string[] = [];

    for (const mint of mints) {
      const p = prices.get(mint);
      if (!p) continue;
      const existing = this.ctx.storage.sql
        .exec<{
          pool_address: string | null;
          coingecko_coin_id: string | null;
          gt_score: number | null;
          gt_score_creation: number | null;
          reserve_usd: number;
          price_samples_json: string | null;
          holder_dd_pct: number | null;
          holder_peak_count: number | null;
          frozen_sybil: number;
          mint_audit_json: string | null;
          snapshot_hash: string | null;
          clean_ticks: number;
        }>(
          `SELECT pool_address, coingecko_coin_id, gt_score, gt_score_creation, reserve_usd,
                  price_samples_json, holder_dd_pct, holder_peak_count, frozen_sybil,
                  mint_audit_json, snapshot_hash, clean_ticks
           FROM token_telemetry WHERE mint = ?`,
          mint,
        )
        .toArray()[0];

      const primaryReserveNow = existing?.reserve_usd || p.totalReserveUsd;
      const rolling = updateRollingWindowSamples(
        parseRollingSamples(existing?.price_samples_json),
        nowSec,
        p.priceUsd,
        primaryReserveNow,
        p.totalReserveUsd,
      );
      const audit = existing?.mint_audit_json
        ? (JSON.parse(existing.mint_audit_json) as MintSecurityAudit)
        : null;
      const wsStats = existing?.pool_address ? this.wsLiveStats.get(existing.pool_address) : undefined;

      const evalRes = evaluateThreat({
        mint,
        mintAudit: audit,
        coingeckoCoinId: existing?.coingecko_coin_id ?? null,
        gtScore: existing?.gt_score ?? null,
        gtScoreCreation: existing?.gt_score_creation ?? null,
        primaryPoolReserveUsd: primaryReserveNow,
        peakPrimaryReserve15mUsd: rolling.peakPrimaryReserve15mUsd,
        totalReserveUsd: p.totalReserveUsd,
        peakTotalReserve15mUsd: rolling.peakTotalReserve15mUsd,
        priceUsd: p.priceUsd,
        peakPrice5mUsd: rolling.peakPrice5mUsd,
        peakPrice15mUsd: rolling.peakPrice15mUsd,
        priceChange24hPct: p.h24PriceChangePct,
        h24VolumeUsd: p.h24VolumeUsd,
        holderDrawdownPct: existing?.holder_dd_pct ?? null,
        holderPeakCount: existing?.holder_peak_count ?? null,
        frozenSybilHolders: existing?.frozen_sybil === 1,
        wsM5BuyVolumeUsd: wsStats?.bvo ?? null,
        wsM5SellVolumeUsd: wsStats?.svo ?? null,
      });

      const nextCleanTicks = evalRes.severity === "Green" ? (existing?.clean_ticks ?? 0) + 1 : 0;
      this.ctx.storage.sql.exec(
        `UPDATE token_telemetry
         SET price_usd = ?, peak_price_15m = ?, peak_reserve_15m = ?,
             total_reserve_usd = ?, peak_total_reserve_15m = ?, price_samples_json = ?,
             price_change_24h = ?, h24_volume_usd = ?, clean_ticks = ?, reasons_json = ?, updated_at = ?
         WHERE mint = ?`,
        p.priceUsd,
        rolling.peakPrice15mUsd,
        rolling.peakPrimaryReserve15mUsd,
        p.totalReserveUsd,
        rolling.peakTotalReserve15mUsd,
        JSON.stringify(rolling.samples),
        p.h24PriceChangePct,
        p.h24VolumeUsd,
        nextCleanTicks,
        JSON.stringify(evalRes.reasons),
        nowSec,
        mint,
      );

      const wallets = this.ctx.storage.sql
        .exec<{ wallet: string }>(
          `SELECT wallet FROM wallet_holdings
           WHERE mint = ?
             AND balance_ui > 0
             AND (
               wallet IN (SELECT wallet FROM watched_wallets WHERE COALESCE(portfolio_mode, 'live') = 'live')
               OR wallet IN (SELECT 'sim:' || wallet FROM watched_wallets WHERE COALESCE(portfolio_mode, 'live') != 'live' AND active_foreground_until > ?)
             )`,
          mint,
          nowMs,
        )
        .toArray();

      for (const { wallet } of wallets) {
        if (evalRes.severity === "Red" && evalRes.trigger !== "NoTrigger") {
          const next = await Effect.runPromise(
            registry
              .send(wallet, mint, { type: "escalateRed", trigger: evalRes.trigger, now: nowSec }, monitor)
              .pipe(Effect.option),
          );
          if (next._tag === "Some") {
            this.persistPosition(next.value);
            if (!wallet.startsWith("sim:")) {
              escalateMints.push(mint);
              if (existing?.pool_address) escalatePools.push(existing.pool_address);
            }
            await this.dispatchPushAlert(wallet, {
              mint,
              symbol: mint.slice(0, 6),
              status: next.value.shield.status,
              alarm: next.value.shield.alarm,
              reason: evalRes.reasons[0] ?? `Critical ${evalRes.trigger} detected — tap to Slide-to-Eject`,
            });
          }
        } else if (evalRes.severity === "Amber" && evalRes.trigger !== "NoTrigger") {
          const next = await Effect.runPromise(
            registry
              .send(wallet, mint, { type: "warn", trigger: evalRes.trigger, now: nowSec }, monitor)
              .pipe(Effect.option),
          );
          if (next._tag === "Some") {
            this.persistPosition(next.value);
            if (!wallet.startsWith("sim:")) {
              escalateMints.push(mint);
              if (existing?.pool_address) escalatePools.push(existing.pool_address);
            }
            await this.dispatchPushAlert(wallet, {
              mint,
              symbol: mint.slice(0, 6),
              status: next.value.shield.status,
              alarm: next.value.shield.alarm,
              reason: evalRes.reasons[0] ?? `Warning ${evalRes.trigger} detected`,
            });
          }
        } else if (nextCleanTicks >= 3 && !evalRes.persistentRed && !wallet.startsWith("sim:")) {
          const next = await Effect.runPromise(
            registry
              .send(wallet, mint, { type: "recover", now: nowSec }, monitor)
              .pipe(Effect.option),
          );
          if (next._tag === "Some") this.persistPosition(next.value);
        }
      }
    }

    if (escalateMints.length > 0) {
      const uniqueMints = Array.from(new Set(escalateMints));
      const uniquePools = Array.from(new Set(escalatePools));
      await this.ensureOnDemandCoinGeckoWs(uniqueMints, uniquePools, TRIAGE_WS_TTL_MS);
    }

    const watched = this.ctx.storage.sql
      .exec<{ wallet: string }>("SELECT wallet FROM watched_wallets")
      .toArray();
    for (const { wallet } of watched) {
      await this.rebuildWalletSummary(wallet);
    }
  }

  private async evaluateMintFromWsTick(mint: string): Promise<void> {
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const existing = this.ctx.storage.sql
      .exec<{
        symbol: string;
        pool_address: string | null;
        coingecko_coin_id: string | null;
        gt_score: number | null;
        gt_score_creation: number | null;
        price_usd: number;
        reserve_usd: number;
        total_reserve_usd: number;
        price_change_24h: number;
        h24_volume_usd: number;
        price_samples_json: string | null;
        holder_dd_pct: number | null;
        holder_peak_count: number | null;
        frozen_sybil: number;
        mint_audit_json: string | null;
      }>(
        `SELECT symbol, pool_address, coingecko_coin_id, gt_score, gt_score_creation,
                price_usd, reserve_usd, total_reserve_usd, price_change_24h, h24_volume_usd,
                price_samples_json, holder_dd_pct, holder_peak_count, frozen_sybil, mint_audit_json
         FROM token_telemetry WHERE mint = ?`,
        mint,
      )
      .toArray()[0];
    if (!existing) return;

    const rolling = updateRollingWindowSamples(
      parseRollingSamples(existing.price_samples_json),
      nowSec,
      existing.price_usd,
      existing.reserve_usd || existing.total_reserve_usd,
      existing.total_reserve_usd,
    );
    const audit = existing.mint_audit_json
      ? (JSON.parse(existing.mint_audit_json) as MintSecurityAudit)
      : null;
    const wsStats = existing.pool_address ? this.wsLiveStats.get(existing.pool_address) : undefined;

    const evalRes = evaluateThreat({
      mint,
      mintAudit: audit,
      coingeckoCoinId: existing.coingecko_coin_id,
      gtScore: existing.gt_score,
      gtScoreCreation: existing.gt_score_creation,
      primaryPoolReserveUsd: existing.reserve_usd || existing.total_reserve_usd,
      peakPrimaryReserve15mUsd: rolling.peakPrimaryReserve15mUsd,
      totalReserveUsd: existing.total_reserve_usd,
      peakTotalReserve15mUsd: rolling.peakTotalReserve15mUsd,
      priceUsd: existing.price_usd,
      peakPrice5mUsd: rolling.peakPrice5mUsd,
      peakPrice15mUsd: rolling.peakPrice15mUsd,
      priceChange24hPct: existing.price_change_24h,
      h24VolumeUsd: existing.h24_volume_usd,
      holderDrawdownPct: existing.holder_dd_pct,
      holderPeakCount: existing.holder_peak_count,
      frozenSybilHolders: existing.frozen_sybil === 1,
      wsM5BuyVolumeUsd: wsStats?.bvo ?? null,
      wsM5SellVolumeUsd: wsStats?.svo ?? null,
    });

    if (evalRes.severity === "Green" || evalRes.trigger === "NoTrigger") return;

    this.ctx.storage.sql.exec(
      "UPDATE token_telemetry SET reasons_json = ?, clean_ticks = 0, updated_at = ? WHERE mint = ?",
      JSON.stringify(evalRes.reasons),
      nowSec,
      mint,
    );

    const registry = await this.initRegistry();
    const monitor = authenticateMonitor();
    const wallets = this.ctx.storage.sql
      .exec<{ wallet: string }>(
        `SELECT wallet FROM wallet_holdings
         WHERE mint = ?
           AND balance_ui > 0
           AND wallet IN (SELECT wallet FROM watched_wallets WHERE COALESCE(portfolio_mode, 'live') = 'live')`,
        mint,
      )
      .toArray();

    for (const { wallet } of wallets) {
      const ev =
        evalRes.severity === "Red"
          ? ({ type: "escalateRed", trigger: evalRes.trigger, now: nowSec } as const)
          : ({ type: "warn", trigger: evalRes.trigger, now: nowSec } as const);
      const next = await Effect.runPromise(
        registry.send(wallet, mint, ev, monitor).pipe(Effect.option),
      );
      if (next._tag === "Some") {
        this.persistPosition(next.value);
        await this.dispatchPushAlert(wallet, {
          mint,
          symbol: existing.symbol || mint.slice(0, 6),
          status: next.value.shield.status,
          alarm: next.value.shield.alarm,
          reason: evalRes.reasons[0] ?? `Live ${evalRes.trigger} detected`,
        });
        await this.rebuildWalletSummary(wallet);
      }
    }
  }

  private async runRpcMintSweep(): Promise<void> {
    const mints = this.getMonitorableMints(Date.now());
    if (mints.length === 0) return;

    const audits = await inspectMintsBatch(this.rpcUrl, mints);
    const nowSec = Math.floor(Date.now() / 1000);
    const registry = await this.initRegistry();
    const monitor = authenticateMonitor();

    for (const [mint, audit] of audits.entries()) {
      const existing = this.ctx.storage.sql
        .exec<{ snapshot_hash: string | null; coingecko_coin_id: string | null; gt_score: number | null }>(
          "SELECT snapshot_hash, coingecko_coin_id, gt_score FROM token_telemetry WHERE mint = ?",
          mint,
        )
        .toArray()[0];

      const evalRes = evaluateThreat({
        mint,
        mintAudit: audit,
        previousSnapshotHash: existing?.snapshot_hash ?? null,
        coingeckoCoinId: existing?.coingecko_coin_id ?? null,
        gtScore: existing?.gt_score ?? null,
      });

      this.ctx.storage.sql.exec(
        `UPDATE token_telemetry
         SET mint_audit_json = ?, snapshot_hash = ?, reasons_json = ?, updated_at = ?
         WHERE mint = ?`,
        JSON.stringify(audit),
        audit.snapshotHash,
        JSON.stringify(evalRes.reasons),
        nowSec,
        mint,
      );

      if (evalRes.severity === "Red" || evalRes.severity === "Amber") {
        const wallets = this.ctx.storage.sql
          .exec<{ wallet: string }>("SELECT wallet FROM wallet_holdings WHERE mint = ?", mint)
          .toArray();
        for (const { wallet } of wallets) {
          const ev =
            evalRes.severity === "Red"
              ? ({ type: "escalateRed", trigger: "AuthorityMutation", now: nowSec } as const)
              : ({ type: "warn", trigger: "AuthorityMutation", now: nowSec } as const);
          const next = await Effect.runPromise(
            registry.send(wallet, mint, ev, monitor).pipe(Effect.option),
          );
          if (next._tag === "Some") this.persistPosition(next.value);
        }
      }
    }

    const apiKey = this.env.COINGECKO_API_KEY;
    if (apiKey && canSpendCredits(this.ctx.storage.sql, this.creditCap, 2)) {
      const multi = await fetchTokensMulti(apiKey, this.ctx.storage.sql, this.creditCap, mints);
      for (const [mint, m] of multi.entries()) {
        const prev = this.ctx.storage.sql
          .exec<{
            price_samples_json: string | null;
            holders_checked_at: number;
            gt_score_creation: number | null;
          }>(
            "SELECT price_samples_json, holders_checked_at, gt_score_creation FROM token_telemetry WHERE mint = ?",
            mint,
          )
          .toArray()[0];
        const rolling = updateRollingWindowSamples(
          parseRollingSamples(prev?.price_samples_json),
          nowSec,
          m.priceUsd,
          m.primaryPoolReserveUsd,
          m.totalReserveUsd,
        );
        this.ctx.storage.sql.exec(
          `UPDATE token_telemetry
           SET pool_address = COALESCE(?, pool_address),
               reserve_usd = ?,
               peak_reserve_15m = ?,
               total_reserve_usd = ?,
               peak_total_reserve_15m = ?,
               price_samples_json = ?,
               h24_volume_usd = ?,
               coingecko_coin_id = COALESCE(?, coingecko_coin_id),
               updated_at = ?
           WHERE mint = ?`,
          m.topPoolAddress,
          m.primaryPoolReserveUsd,
          rolling.peakPrimaryReserve15mUsd,
          m.totalReserveUsd,
          rolling.peakTotalReserve15mUsd,
          JSON.stringify(rolling.samples),
          m.h24VolumeUsd,
          m.coingeckoCoinId,
          nowSec,
          mint,
        );

        // Stage 1 slow-cadence (15m) holder-exodus & Sybil wash-farm check (<= 96 credits/day/mint)
        const staleHolders = nowSec - (prev?.holders_checked_at ?? 0) >= 900;
        if (staleHolders && canSpendCredits(this.ctx.storage.sql, this.creditCap, 2)) {
          const holdersSeries = await fetchTokenHoldersChart(
            apiKey,
            this.ctx.storage.sql,
            this.creditCap,
            mint,
            "7",
          ).catch(() => []);
          const hStats = analyzeHoldersSeries(holdersSeries);
          const isFresh = prev?.gt_score_creation === null || prev?.gt_score_creation === undefined || prev.gt_score_creation < 50;
          const looksFrozen =
            isFresh &&
            hStats.frozenDelta4 !== null &&
            hStats.frozenDelta4 <= 2 &&
            (hStats.currentHolders ?? 0) >= 500 &&
            m.h24VolumeUsd >= 100_000;
          let confirmedSybil = false;
          if (looksFrozen && canSpendCredits(this.ctx.storage.sql, this.creditCap, 1)) {
            const trades = await fetchTokenTrades(
              apiKey,
              this.ctx.storage.sql,
              this.creditCap,
              mint,
              1500,
            ).catch(() => []);
            const tape = analyzeTradeTapeBotSignals(trades.map((t) => t.volumeInUsd));
            confirmedSybil = tape.tradeCount >= 50 && (tape.dustPct >= 85 || tape.clipBot);
          }
          this.ctx.storage.sql.exec(
            `UPDATE token_telemetry
             SET holder_dd_pct = ?, holder_peak_count = ?, frozen_sybil = ?, holders_checked_at = ?
             WHERE mint = ?`,
            hStats.holderDrawdownPct,
            hStats.peakHolders,
            confirmedSybil ? 1 : 0,
            nowSec,
            mint,
          );
        }
      }
    }
  }

  private async reconcileInflightEjects(): Promise<void> {
    const registry = await this.initRegistry();
    const system = authenticateSystem();
    const nowSec = Math.floor(Date.now() / 1000);

    const rows = this.ctx.storage.sql
      .exec<{
        wallet: string;
        mint: string;
        epoch: number;
        signature: string | null;
        prior_raw_balance: string;
        last_valid_block_height: number;
        quote_expires_at: number;
        is_drill: number;
      }>("SELECT wallet, mint, epoch, signature, prior_raw_balance, last_valid_block_height, quote_expires_at, is_drill FROM eject_inflight WHERE is_drill = 0")
      .toArray();

    for (const row of rows) {
      let outcome: "confirmed" | "aborted" | "pending" = "pending";
      try {
        if (row.signature) {
          const check = await checkSignatureOnce(this.rpcUrl, row.signature, row.last_valid_block_height);
          if (check.state === "confirmed") outcome = "confirmed";
          else if (check.state === "failed" || check.state === "expired") outcome = "aborted";
        } else {
          const snap = await Effect.runPromise(registry.get(row.wallet, row.mint));
          if (snap.sessionUncertain) {
            outcome = await reconcileUncertainEject(
              this.rpcUrl,
              row.wallet,
              row.mint,
              BigInt(row.prior_raw_balance || "0"),
              row.last_valid_block_height,
            );
          } else if (row.quote_expires_at > 0 && nowSec >= row.quote_expires_at) {
            outcome = "aborted";
          }
        }
      } catch {
        if (row.quote_expires_at > 0 && nowSec >= row.quote_expires_at + 30) {
          outcome = "aborted";
        }
      }

      if (outcome === "confirmed") {
        const next = await Effect.runPromise(
          registry.send(row.wallet, row.mint, { type: "confirmEject", now: nowSec }, system).pipe(Effect.option),
        );
        if (next._tag === "Some") this.persistPosition(next.value);
        this.ctx.storage.sql.exec("DELETE FROM eject_inflight WHERE wallet = ? AND mint = ?", row.wallet, row.mint);
        await this.rebuildWalletSummary(row.wallet);
      } else if (outcome === "aborted") {
        const next = await Effect.runPromise(
          registry.send(row.wallet, row.mint, { type: "abortEject", now: nowSec }, system).pipe(Effect.option),
        );
        if (next._tag === "Some") this.persistPosition(next.value);
        this.ctx.storage.sql.exec("DELETE FROM eject_inflight WHERE wallet = ? AND mint = ?", row.wallet, row.mint);
        await this.rebuildWalletSummary(row.wallet);
      }
    }
  }

  override async alarm(): Promise<void> {
    if (this.env.NEON_DATABASE_URL) {
      // Automatically retire legacy DO alarms once cut over to Neon Postgres 18 + Cron
      if (this.cgWs !== null) {
        try {
          this.cgWs.close(1000, "migrated-to-neon");
        } catch {
          // ignore
        }
        this.cgWs = null;
      }
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const nowMs = Date.now();
    const sched = this.ctx.storage.sql
      .exec<{ next_rest_at: number; next_rpc_at: number; next_ws_idle_at: number }>(
        "SELECT next_rest_at, next_rpc_at, next_ws_idle_at FROM alarm_schedule WHERE id = 1",
      )
      .one();

    const hasFg = this.hasActiveForeground(nowMs);
    const hasWork = this.getMonitorableMints(nowMs).length > 0;
    if (
      (this.cgWs !== null &&
        ((sched.next_ws_idle_at > 0 && nowMs >= sched.next_ws_idle_at) ||
          (!hasFg && sched.next_ws_idle_at === 0) ||
          (!hasFg && !hasWork))) ||
      (this.cgWs === null && sched.next_ws_idle_at > 0 && nowMs >= sched.next_ws_idle_at)
    ) {
      this.closeCoinGeckoWs("idle-sleep");
    }

    // Clear stale expired quotes from shield_positions so they never linger or spin alarms
    const nowSec = Math.floor(nowMs / 1000);
    const expiredQuotes = this.ctx.storage.sql
      .exec<{ wallet: string; mint: string }>(
        `SELECT DISTINCT wallet, mint FROM shield_positions
         WHERE quote_expires_at > 0 AND quote_expires_at <= ?
           AND state_json LIKE '%"status":"Ejecting"%'`,
        nowSec,
      )
      .toArray();
    if (expiredQuotes.length > 0) {
      const registry = await this.initRegistry();
      const system = authenticateSystem();
      for (const { wallet, mint } of expiredQuotes) {
        const next = await Effect.runPromise(
          registry.send(wallet, mint, { type: "abortEject", now: nowSec }, system).pipe(Effect.option),
        );
        if (next._tag === "Some") {
          this.persistPosition(next.value);
        }
        this.ctx.storage.sql.exec(
          "UPDATE shield_positions SET quote_expires_at = 0 WHERE wallet = ? AND mint = ? AND quote_expires_at <= ?",
          wallet,
          mint,
          nowSec,
        );
      }
    }

    if (sched.next_rest_at > 0 && nowMs >= sched.next_rest_at) {
      if (hasWork) {
        try {
          await this.runBaselineRestSweep();
        } catch {
          // Keep alarm loop alive across transient CoinGecko errors
        }
      }
      this.ctx.storage.sql.exec(
        "UPDATE alarm_schedule SET next_rest_at = ? WHERE id = 1",
        hasWork ? nowMs + (hasFg ? 30_000 : 120_000) : 0,
      );
    }

    if (sched.next_rpc_at > 0 && nowMs >= sched.next_rpc_at) {
      if (hasWork) {
        try {
          await this.runRpcMintSweep();
        } catch {
          // Keep alarm loop alive across transient RPC errors
        }
      }
      this.ctx.storage.sql.exec(
        "UPDATE alarm_schedule SET next_rpc_at = ? WHERE id = 1",
        hasWork ? nowMs + (hasFg ? 300_000 : 600_000) : 0,
      );
    }

    await this.reconcileInflightEjects();
    await this.scheduleNextAlarm();
  }

  private checkScanRateLimit(request: Request): boolean {
    const ip = request.headers.get("cf-connecting-ip") || "local";
    const now = Date.now();
    const cur = this.scanIpHits.get(ip);
    if (!cur || now - cur.windowStart > 60_000) {
      this.scanIpHits.set(ip, { windowStart: now, count: 1 });
      return true;
    }
    if (cur.count >= 30) return false;
    cur.count += 1;
    return true;
  }

  private checkNonceRateLimit(request: Request): boolean {
    const ip = request.headers.get("cf-connecting-ip") || "local";
    const now = Date.now();
    const cur = this.nonceIpHits.get(ip);
    if (!cur || now - cur.windowStart > 60_000) {
      this.nonceIpHits.set(ip, { windowStart: now, count: 1 });
      return true;
    }
    if (cur.count >= 20) return false;
    cur.count += 1;
    return true;
  }

  private async requireAuth(request: Request): Promise<SessionRecord | Response> {
    const session = await authenticateRequest(this.ctx.storage.sql, this.signingSecret, request);
    if (!session) {
      return jsonRes({ error: "Unauthorized — valid SIWS bearer token required" }, 401);
    }
    return session;
  }

  private async buildPositionsPayload(
    auth: SessionRecord,
    wallet: string,
    opts?: { readonly touchForeground?: boolean; readonly forceSummary?: boolean },
  ) {
    const nowMs = Date.now();
    const walletRow = this.ctx.storage.sql
      .exec<{
        portfolio_mode: string | null;
        shadow_wallet: string | null;
        active_foreground_until: number;
        summary_json: string | null;
      }>(
        "SELECT portfolio_mode, shadow_wallet, active_foreground_until, summary_json FROM watched_wallets WHERE wallet = ?",
        wallet,
      )
      .toArray()[0];

    const rawMode = walletRow?.portfolio_mode;
    const portfolioMode: PortfolioMode =
      rawMode === "synthetic" || rawMode === "shadow" ? rawMode : "live";
    const shadowWallet = walletRow?.shadow_wallet ?? null;

    if (opts?.touchForeground) {
      // Throttle foreground heartbeat writes to at most once every ~45s
      if ((walletRow?.active_foreground_until ?? 0) < nowMs + 75_000) {
        this.ctx.storage.sql.exec(
          "UPDATE watched_wallets SET active_foreground_until = ? WHERE wallet = ?",
          nowMs + FOREGROUND_IDLE_MS,
          wallet,
        );
      }
      const schedRow = this.ctx.storage.sql
        .exec<{ next_rest_at: number }>("SELECT next_rest_at FROM alarm_schedule WHERE id = 1")
        .one();
      if (schedRow.next_rest_at === 0) {
        await this.rearmAlarmsIfSleeping(nowMs);
      }
    }

    const isSimMode = portfolioMode !== "live";
    const activeKey = isSimMode ? `sim:${wallet}` : wallet;

    const registry = await this.initRegistry();
    const holdings = this.ctx.storage.sql
      .exec<{
        mint: string;
        symbol: string;
        name: string;
        decimals: number;
        balance_raw: string;
        balance_ui: number;
        value_usd: number;
        price_change_24h: number;
        is_exempt: number;
        image_url: string | null;
        pool_address: string | null;
        reserve_usd: number | null;
        reasons_json: string | null;
        mint_audit_json: string | null;
      }>(
        `SELECT h.mint, h.symbol, h.name, h.decimals, h.balance_raw, h.balance_ui,
                h.value_usd, h.price_change_24h, h.is_exempt,
                t.image_url, t.pool_address, t.reserve_usd, t.reasons_json, t.mint_audit_json
         FROM wallet_holdings h
         LEFT JOIN token_telemetry t ON t.mint = h.mint
         WHERE h.wallet = ?
         ORDER BY h.value_usd DESC`,
        activeKey,
      )
      .toArray();

    const nonExemptHoldings = holdings.filter((h) => h.is_exempt === 0);
    const safeHarbors = holdings
      .filter((h) => h.is_exempt === 1)
      .map((h) => ({
        mint: h.mint,
        symbol: h.symbol,
        name: h.name,
        balance_ui: h.balance_ui,
        value_usd: h.value_usd,
        image_url: h.image_url,
      }));

    const wsMints: string[] = [];
    const wsPools: string[] = [];
    const positions = [];

    for (const h of nonExemptHoldings) {
      const snap = await Effect.runPromise(registry.get(activeKey, h.mint));
      if (snap.shield.status !== "Ejected") {
        wsMints.push(h.mint);
        if (h.pool_address) wsPools.push(h.pool_address);
      }

      positions.push({
        wallet: activeKey,
        mint: h.mint,
        symbol: h.symbol,
        name: h.name,
        imageUrl: h.image_url ?? null,
        decimals: h.decimals,
        balanceRaw: h.balance_raw,
        balanceUi: h.balance_ui,
        valueUsd: h.value_usd,
        priceChange24h: h.price_change_24h,
        epoch: snap.epoch,
        status: snap.shield.status,
        alarm: snap.shield.alarm,
        alarmAckAt: snap.shield.alarmAckAt,
        pushCount: snap.shield.pushCount,
        lastTrigger: snap.shield.lastTrigger,
        alertCount: snap.shield.alertCount,
        ejectTarget: snap.shield.ejectTarget,
        quoteExpiresAt: snap.shield.quoteExpiresAt,
        sessionUncertain: snap.sessionUncertain,
        reserveUsd: h.reserve_usd ?? 0,
        reasons: h.reasons_json ? (JSON.parse(h.reasons_json) as string[]) : [],
        token2022Flags: h.mint_audit_json
          ? (JSON.parse(h.mint_audit_json) as MintSecurityAudit).flags
          : [],
        isDrill: false,
        isSimulated: isSimMode,
        simMode: isSimMode ? portfolioMode : undefined,
      });
    }

    const drillList = isSimMode ? [] : await Effect.runPromise(registry.listForWallet(`drill:${wallet}`));
    for (const d of drillList) {
      positions.unshift({
        wallet: d.wallet,
        mint: d.mint,
        symbol: "BONK",
        name: "[DRILL] Fire Drill Position",
        imageUrl: null,
        decimals: DRILL_SIM_DECIMALS,
        balanceRaw: DRILL_SIM_AMOUNT_RAW,
        balanceUi: DRILL_SIM_UI,
        valueUsd: 2,
        priceChange24h: -42.5,
        epoch: d.epoch,
        status: d.shield.status,
        alarm: d.shield.alarm,
        alarmAckAt: d.shield.alarmAckAt,
        pushCount: d.shield.pushCount,
        lastTrigger: d.shield.lastTrigger,
        alertCount: d.shield.alertCount,
        ejectTarget: d.shield.ejectTarget,
        quoteExpiresAt: d.shield.quoteExpiresAt,
        sessionUncertain: d.sessionUncertain,
        reserveUsd: 185000,
        reasons: ["[DRILL] Simulated 48% primary LP drain — tap Slide-to-Eject"],
        token2022Flags: ["SimulatedLpDrain"],
        isDrill: true,
        isSimulated: true,
        simMode: undefined,
      });
    }

    if (wsMints.length > 0) {
      this.ctx.waitUntil(
        this.ensureOnDemandCoinGeckoWs(wsMints, wsPools, FOREGROUND_IDLE_MS).catch(() => undefined),
      );
    } else if (this.cgWs !== null && this.getMonitorableMints(nowMs).length === 0) {
      this.closeCoinGeckoWs("no-mints");
    }

    positions.sort((a, b) => (STATUS_RANK[b.status] ?? 0) - (STATUS_RANK[a.status] ?? 0));
    const sirenPos = positions.find((p) => p.alarm === "Siren") ?? null;
    const activeSiren = sirenPos
      ? {
          mint: sirenPos.mint,
          symbol: sirenPos.symbol,
          reason: sirenPos.reasons[0] ?? `Critical ${sirenPos.lastTrigger} alert`,
          isDrill: sirenPos.isDrill,
          isSimulated: Boolean(sirenPos.isSimulated),
          simMode: sirenPos.simMode,
          pushCount: sirenPos.pushCount,
        }
      : null;

    const summary =
      !opts?.forceSummary && walletRow?.summary_json
        ? JSON.parse(walletRow.summary_json)
        : await this.rebuildWalletSummary(wallet);

    return {
      wallet,
      portfolioMode,
      shadowWallet,
      seekerVerified: auth.seekerVerified,
      watchCap: auth.watchCap,
      summary,
      activeSiren,
      positions,
      safeHarbors,
      attribution: ATTRIBUTION,
      disclaimer: RISK_DISCLAIMER,
    };
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method;

    try {
      if (method === "GET" && path === "/health") {
        const pingRow = this.ctx.storage.sql.exec<{ ok: number }>("SELECT 1 AS ok").one();
        const sqliteReady = pingRow.ok === 1;
        const used = getTodayCredits(this.ctx.storage.sql);
        const nowMs = Date.now();
        const sched = this.ctx.storage.sql
          .exec<{ next_rest_at: number; next_rpc_at: number; next_ws_idle_at: number }>(
            "SELECT next_rest_at, next_rpc_at, next_ws_idle_at FROM alarm_schedule WHERE id = 1",
          )
          .one();
        const usdcKeyBytes = getBase58Encoder().encode(SAFE_HARBOR_MINTS.Usdc);
        return jsonRes({
          ok: sqliteReady,
          service: "exit0-api",
          runtime: "cloudflare-workers-do",
          sqliteReady,
          publicApiOrigin: this.env.PUBLIC_API_ORIGIN,
          attribution: ATTRIBUTION,
          disclaimer: RISK_DISCLAIMER,
          safeHarborMints: SAFE_HARBOR_MINTS,
          exemptBluechipCount: EXEMPT_BLUECHIP_MINTS.size,
          creditBudget: { used, cap: this.creditCap },
          wsActive: this.cgWs !== null,
          activeForeground: this.hasActiveForeground(nowMs),
          monitorableMintCount: this.getMonitorableMints(nowMs).length,
          alarmSchedule: {
            nextRestAt: sched.next_rest_at,
            nextRpcAt: sched.next_rpc_at,
            nextWsIdleAt: sched.next_ws_idle_at,
          },
          modules: {
            shieldMachine: EXEMPT_BLUECHIP_MINTS.has(SAFE_HARBOR_MINTS.Usdc),
            effect: true,
            solanaKit: isAddress(SAFE_HARBOR_MINTS.Usdc) && usdcKeyBytes.length === 32,
            skrGenesisToken: typeof fetchWalletSgtMints === "function",
            walletStandardUtil: typeof verifyWalletAuth === "function",
          },
        });
      }

      if (method === "POST" && path === "/v1/auth/siws/nonce") {
        if (!this.checkNonceRateLimit(request)) {
          return jsonRes({ error: "Rate limit exceeded (20 nonce requests/min)" }, 429);
        }
        const rawBody = await request.text();
        if (rawBody.trim().length > 0) {
          try {
            JSON.parse(rawBody);
          } catch {
            return jsonRes({ error: "Malformed JSON body" }, 400);
          }
        }
        const payload = issueSiwsNonce(this.ctx.storage.sql, this.env.PUBLIC_API_ORIGIN);
        return jsonRes({
          payload,
          fallbackTemplate: buildFallbackAuthMessage(payload, "<WALLET_ADDRESS>"),
        });
      }

      if (method === "POST" && path === "/v1/auth/siws/verify") {
        const body = (await request.json().catch(() => null)) as {
          address?: string;
          nonce?: string;
          mode?: "siws" | "message";
          signature?: number[];
          signedMessage?: number[];
        } | null;
        if (!body?.address || !body.nonce || !Array.isArray(body.signature)) {
          return jsonRes({ error: "Missing address, nonce, or signature" }, 400);
        }
        const issued = consumeSiwsNonce(this.ctx.storage.sql, body.nonce);
        if (!issued) {
          return jsonRes({ error: "Invalid, expired, or already-used nonce" }, 401);
        }
        const valid = await verifyWalletAuth(issued, {
          address: body.address,
          mode: body.mode,
          signature: body.signature,
          signedMessage: body.signedMessage,
        });
        if (!valid) {
          return jsonRes({ error: "Invalid wallet signature" }, 401);
        }

        let sgtMints: ReadonlyArray<string> = [];
        try {
          sgtMints = await fetchWalletSgtMints(this.rpcUrl, body.address);
        } catch (err) {
          return jsonRes(
            {
              error: "Solana Mainnet RPC unavailable during SGT check",
              detail: err instanceof Error ? err.message : String(err),
            },
            503,
          );
        }

        const allowlisted = this.devAllowlist.has(body.address);
        const seekerVerified = sgtMints.length > 0 || allowlisted;
        const watchCap = seekerVerified ? 20 : 5;
        const { token, expiresAt } = await createSession(
          this.ctx.storage.sql,
          this.signingSecret,
          body.address,
          seekerVerified,
          sgtMints,
          watchCap,
        );

        return jsonRes({
          token,
          expiresAt,
          wallet: body.address,
          seekerVerified,
          sgtMints,
          watchCap,
          attribution: ATTRIBUTION,
        });
      }

      const scanMatch = path.match(/^\/v1\/scan\/([^/]+)$/);
      if (method === "GET" && scanMatch) {
        if (!this.checkScanRateLimit(request)) {
          return jsonRes({ error: "Rate limit exceeded (30 scans/min)" }, 429);
        }
        const rawAddr = safeDecodeSegment(scanMatch[1]!);
        if (!rawAddr) {
          return jsonRes({ error: "Invalid URL encoding" }, 400);
        }
        if (!isAddress(rawAddr)) {
          return jsonRes({ error: "Invalid Solana base58 address" }, 400);
        }
        const typeHint = url.searchParams.get("type");
        const cacheKey = `${rawAddr}:${typeHint ?? "token"}`;
        const cached = this.scanCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          return jsonRes(cached.payload);
        }
        const apiKey = this.env.COINGECKO_API_KEY;
        if (!apiKey) {
          return jsonRes({ error: "Server missing COINGECKO_API_KEY" }, 503);
        }

        let resolvedMint = rawAddr;
        let resolvedFromPool: string | null = null;
        let info: Awaited<ReturnType<typeof fetchTokenInfo>> = null;
        let multiMap: Awaited<ReturnType<typeof fetchTokensMulti>>;
        let auditMap: Awaited<ReturnType<typeof inspectMintsBatch>>;
        let holdersSeries: Awaited<ReturnType<typeof fetchTokenHoldersChart>> = [];

        if (typeHint === "pool") {
          const baseMint = await resolvePoolToBaseMint(apiKey, this.ctx.storage.sql, this.creditCap, rawAddr);
          if (baseMint && isAddress(baseMint)) {
            resolvedFromPool = rawAddr;
            resolvedMint = baseMint;
          }
          [info, multiMap, auditMap, holdersSeries] = await Promise.all([
            fetchTokenInfo(apiKey, this.ctx.storage.sql, this.creditCap, resolvedMint).catch(() => null),
            fetchTokensMulti(apiKey, this.ctx.storage.sql, this.creditCap, [resolvedMint]),
            inspectMintsBatch(this.rpcUrl, [resolvedMint]),
            fetchTokenHoldersChart(apiKey, this.ctx.storage.sql, this.creditCap, resolvedMint, "7").catch(() => []),
          ]);
        } else {
          // Parallelize token info + market multi + Token-2022 RPC + Stage 1 holders chart in one round-trip
          [info, multiMap, auditMap, holdersSeries] = await Promise.all([
            fetchTokenInfo(apiKey, this.ctx.storage.sql, this.creditCap, rawAddr).catch(() => null),
            fetchTokensMulti(apiKey, this.ctx.storage.sql, this.creditCap, [rawAddr]),
            inspectMintsBatch(this.rpcUrl, [rawAddr]),
            fetchTokenHoldersChart(apiKey, this.ctx.storage.sql, this.creditCap, rawAddr, "7").catch(() => []),
          ]);

          if (!info && !multiMap.get(rawAddr)) {
            const baseMint = await resolvePoolToBaseMint(apiKey, this.ctx.storage.sql, this.creditCap, rawAddr);
            if (baseMint && isAddress(baseMint)) {
              resolvedFromPool = rawAddr;
              resolvedMint = baseMint;
              [info, multiMap, auditMap, holdersSeries] = await Promise.all([
                fetchTokenInfo(apiKey, this.ctx.storage.sql, this.creditCap, resolvedMint).catch(() => null),
                fetchTokensMulti(apiKey, this.ctx.storage.sql, this.creditCap, [resolvedMint]),
                inspectMintsBatch(this.rpcUrl, [resolvedMint]),
                fetchTokenHoldersChart(apiKey, this.ctx.storage.sql, this.creditCap, resolvedMint, "7").catch(() => []),
              ]);
            }
          }
        }

        const multi = multiMap.get(resolvedMint);
        const audit = auditMap.get(resolvedMint) ?? null;
        const holderStats = analyzeHoldersSeries(holdersSeries);
        const isFreshOrUnverified =
          (info?.coingeckoCoinId ?? multi?.coingeckoCoinId ?? null) === null ||
          (info?.gtScoreCreation !== null && info?.gtScoreCreation !== undefined && info.gtScoreCreation < 50);
        const shouldInspectTape =
          isFreshOrUnverified &&
          ((holderStats.frozenDelta4 !== null && holderStats.frozenDelta4 <= 2) ||
            (holderStats.holderDrawdownPct !== null && holderStats.holderDrawdownPct <= -20) ||
            info?.gtScoreCreation === 0);

        let rawTradeVolumesUsd: number[] = [];
        if (shouldInspectTape) {
          // Strictly timeout-bounded (1.5s) so high-tx pools never stall Scan UX
          const trades = await fetchTokenTrades(
            apiKey,
            this.ctx.storage.sql,
            this.creditCap,
            resolvedMint,
            1500,
          ).catch(() => []);
          rawTradeVolumesUsd = trades.map((t) => t.volumeInUsd);
        }
        const tapeStats = analyzeTradeTapeBotSignals(rawTradeVolumesUsd);

        const evalRes = evaluateThreat({
          mint: resolvedMint,
          mintAudit: audit,
          coingeckoCoinId: info?.coingeckoCoinId ?? multi?.coingeckoCoinId ?? null,
          gtScore: info?.gtScore ?? null,
          gtScoreCreation: info?.gtScoreCreation ?? null,
          primaryPoolReserveUsd: multi?.primaryPoolReserveUsd ?? 0,
          peakPrimaryReserve15mUsd: multi?.primaryPoolReserveUsd ?? 0,
          totalReserveUsd: multi?.totalReserveUsd ?? 0,
          peakTotalReserve15mUsd: multi?.totalReserveUsd ?? 0,
          priceUsd: multi?.priceUsd ?? 0,
          priceChangeM5Pct: multi?.priceChangeM5 ?? 0,
          priceChangeM15Pct: multi?.priceChangeM15 ?? 0,
          priceChange24hPct: multi?.priceChangeH24 ?? 0,
          h24VolumeUsd: multi?.h24VolumeUsd ?? 0,
          m5Buys: multi?.m5Buys ?? 0,
          m5Sells: multi?.m5Sells ?? 0,
          m5VolumeUsd: multi?.m5VolumeUsd ?? 0,
          top10HolderPct: info?.top10Pct ?? null,
          holdersSeries,
          rawTradeVolumesUsd,
        });

        const scanPayload = {
          mint: resolvedMint,
          resolvedFromPool,
          name: info?.name ?? multi?.name ?? "Unknown Token",
          symbol: info?.symbol ?? multi?.symbol ?? resolvedMint.slice(0, 6),
          imageUrl: info?.imageUrl ?? multi?.imageUrl ?? null,
          verdict: evalRes.severity,
          trigger: evalRes.trigger,
          score: evalRes.score,
          exempt: evalRes.exempt,
          reasons: evalRes.reasons,
          coingecko: {
            coingeckoCoinId: info?.coingeckoCoinId ?? multi?.coingeckoCoinId ?? null,
            gtScore: info?.gtScore ?? null,
            gtScoreCreation: info?.gtScoreCreation ?? null,
            holdersCount: info?.holdersCount ?? holderStats.currentHolders ?? null,
            holderDrawdownPct:
              holderStats.holderDrawdownPct !== null
                ? Math.round(holderStats.holderDrawdownPct * 10) / 10
                : null,
            frozenSybilHolders:
              isFreshOrUnverified &&
              holderStats.frozenDelta4 !== null &&
              holderStats.frozenDelta4 <= 2 &&
              (holderStats.currentHolders ?? 0) >= 500 &&
              (multi?.h24VolumeUsd ?? 0) >= 100_000,
            tradeDustPct: tapeStats.tradeCount > 0 ? Math.round(tapeStats.dustPct * 10) / 10 : null,
            clipBotDetected: tapeStats.clipBot,
            top10HolderPct: info?.top10Pct ?? null,
            priceUsd: multi?.priceUsd ?? 0,
            priceChangeM5Pct: multi?.priceChangeM5 ?? 0,
            priceChangeM15Pct: multi?.priceChangeM15 ?? 0,
            priceChange24hPct: multi?.priceChangeH24 ?? 0,
            h24VolumeUsd: multi?.h24VolumeUsd ?? 0,
            primaryPoolAddress: multi?.topPoolAddress ?? null,
            primaryPoolReserveUsd: multi?.primaryPoolReserveUsd ?? 0,
            totalReserveUsd: multi?.totalReserveUsd ?? 0,
          },
          token2022Audit: audit,
          attribution: ATTRIBUTION,
          disclaimer: RISK_DISCLAIMER,
        };
        if (this.scanCache.size >= SCAN_CACHE_MAX_ENTRIES) {
          const oldestKey = this.scanCache.keys().next().value;
          if (oldestKey !== undefined) this.scanCache.delete(oldestKey);
        }
        this.scanCache.set(cacheKey, {
          expiresAt: Date.now() + SCAN_CACHE_TTL_MS,
          payload: scanPayload,
        });
        return jsonRes(scanPayload);
      }

      if (method === "POST" && path === "/v1/watch") {
        const auth = await this.requireAuth(request);
        if (auth instanceof Response) return auth;
        const body = (await request.json().catch(() => ({}))) as {
          pushToken?: string;
          resetToLive?: boolean;
        };
        const apiKey = this.env.COINGECKO_API_KEY;
        if (!apiKey) return jsonRes({ error: "Server missing COINGECKO_API_KEY" }, 503);

        if (body.resetToLive) {
          await this.clearSimulatedPortfolio(auth.wallet);
        }

        const nowSec = Math.floor(Date.now() / 1000);
        const [balances, pnl] = await Promise.all([
          fetchWalletBalances(apiKey, this.ctx.storage.sql, this.creditCap, auth.wallet, MIN_WATCH_USD),
          fetchWalletPnl(apiKey, this.ctx.storage.sql, this.creditCap, auth.wallet).catch(() => ({
            totalRealizedPnlUsd: 0,
            totalUnrealizedPnlUsd: 0,
          })),
        ]);

        const nonExempt = balances.holdings
          .filter((h) => !EXEMPT_BLUECHIP_MINTS.has(h.mint) && h.valueUsd >= MIN_WATCH_USD)
          .sort((a, b) => b.valueUsd - a.valueUsd)
          .slice(0, auth.watchCap);

        this.ctx.storage.sql.exec("DELETE FROM wallet_holdings WHERE wallet = ?", auth.wallet);
        const keptHoldings = [
          ...balances.holdings.filter((h) => EXEMPT_BLUECHIP_MINTS.has(h.mint)),
          ...nonExempt,
        ];
        for (const h of keptHoldings) {
          this.ctx.storage.sql.exec(
            `INSERT INTO wallet_holdings (wallet, mint, symbol, name, decimals, balance_raw, balance_ui, value_usd, price_change_24h, is_exempt, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            auth.wallet,
            h.mint,
            h.symbol,
            h.name,
            h.decimals,
            h.balanceRaw,
            h.balanceUi,
            h.valueUsd,
            h.priceChange24h,
            EXEMPT_BLUECHIP_MINTS.has(h.mint) ? 1 : 0,
            nowSec,
          );
        }

        const watchMints = nonExempt.map((h) => h.mint);
        const registry = await this.initRegistry();
        const monitor = authenticateMonitor();

        if (watchMints.length > 0) {
          const [multiMap, auditMap] = await Promise.all([
            fetchTokensMulti(apiKey, this.ctx.storage.sql, this.creditCap, watchMints),
            inspectMintsBatch(this.rpcUrl, watchMints),
          ]);

          for (const h of nonExempt) {
            const existingSnap = await Effect.runPromise(registry.get(auth.wallet, h.mint));
            let activeSnap = existingSnap;
            if (existingSnap.shield.status === "Ejected" && h.balanceUi > 0) {
              activeSnap = await Effect.runPromise(registry.startNextEpoch(auth.wallet, h.mint));
              this.persistPosition(activeSnap);
            }

            const multi = multiMap.get(h.mint);
            const audit = auditMap.get(h.mint) ?? null;
            const prevTel = this.ctx.storage.sql
              .exec<{ price_samples_json: string | null }>(
                "SELECT price_samples_json FROM token_telemetry WHERE mint = ?",
                h.mint,
              )
              .toArray()[0];
            const watchPrice = multi?.priceUsd ?? h.priceUsd;
            const watchPrimaryRes = multi?.primaryPoolReserveUsd ?? h.reserveInUsd;
            const watchTotalRes = multi?.totalReserveUsd ?? h.reserveInUsd;
            const watchRolling = updateRollingWindowSamples(
              parseRollingSamples(prevTel?.price_samples_json),
              nowSec,
              watchPrice,
              watchPrimaryRes,
              watchTotalRes,
            );
            const evalRes = evaluateThreat({
              mint: h.mint,
              mintAudit: audit,
              coingeckoCoinId: multi?.coingeckoCoinId ?? null,
              primaryPoolReserveUsd: watchPrimaryRes,
              peakPrimaryReserve15mUsd: watchRolling.peakPrimaryReserve15mUsd,
              totalReserveUsd: watchTotalRes,
              peakTotalReserve15mUsd: watchRolling.peakTotalReserve15mUsd,
              priceUsd: watchPrice,
              peakPrice5mUsd: watchRolling.peakPrice5mUsd,
              peakPrice15mUsd: watchRolling.peakPrice15mUsd,
              priceChangeM5Pct: multi?.priceChangeM5 ?? 0,
              priceChangeM15Pct: multi?.priceChangeM15 ?? 0,
              priceChange24hPct: multi?.priceChangeH24 ?? h.priceChange24h,
              h24VolumeUsd: multi?.h24VolumeUsd ?? 0,
              m5Buys: multi?.m5Buys ?? 0,
              m5Sells: multi?.m5Sells ?? 0,
              m5VolumeUsd: multi?.m5VolumeUsd ?? 0,
            });

            this.ctx.storage.sql.exec(
              `INSERT INTO token_telemetry
                (mint, symbol, name, decimals, image_url, coingecko_coin_id, pool_address,
                 price_usd, peak_price_15m, reserve_usd, peak_reserve_15m, total_reserve_usd,
                 peak_total_reserve_15m, price_samples_json, price_change_24h, h24_volume_usd,
                 mint_audit_json, snapshot_hash, clean_ticks, reasons_json, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
               ON CONFLICT(mint) DO UPDATE SET
                 symbol = excluded.symbol,
                 name = excluded.name,
                 image_url = COALESCE(excluded.image_url, token_telemetry.image_url),
                 coingecko_coin_id = COALESCE(excluded.coingecko_coin_id, token_telemetry.coingecko_coin_id),
                 pool_address = COALESCE(excluded.pool_address, token_telemetry.pool_address),
                 price_usd = excluded.price_usd,
                 peak_price_15m = excluded.peak_price_15m,
                 reserve_usd = excluded.reserve_usd,
                 peak_reserve_15m = excluded.peak_reserve_15m,
                 total_reserve_usd = excluded.total_reserve_usd,
                 peak_total_reserve_15m = excluded.peak_total_reserve_15m,
                 price_samples_json = excluded.price_samples_json,
                 price_change_24h = excluded.price_change_24h,
                 h24_volume_usd = excluded.h24_volume_usd,
                 mint_audit_json = excluded.mint_audit_json,
                 snapshot_hash = excluded.snapshot_hash,
                 reasons_json = excluded.reasons_json,
                 updated_at = excluded.updated_at`,
              h.mint,
              multi?.symbol ?? h.symbol,
              multi?.name ?? h.name,
              h.decimals,
              multi?.imageUrl ?? null,
              multi?.coingeckoCoinId ?? null,
              multi?.topPoolAddress ?? null,
              watchPrice,
              watchRolling.peakPrice15mUsd,
              watchPrimaryRes,
              watchRolling.peakPrimaryReserve15mUsd,
              watchTotalRes,
              watchRolling.peakTotalReserve15mUsd,
              JSON.stringify(watchRolling.samples),
              multi?.priceChangeH24 ?? h.priceChange24h,
              multi?.h24VolumeUsd ?? 0,
              audit ? JSON.stringify(audit) : null,
              audit?.snapshotHash ?? null,
              JSON.stringify(evalRes.reasons),
              nowSec,
            );

            if (evalRes.severity === "Red" && evalRes.trigger !== "NoTrigger") {
              const next = await Effect.runPromise(
                registry
                  .send(auth.wallet, h.mint, { type: "escalateRed", trigger: evalRes.trigger, now: nowSec }, monitor)
                  .pipe(Effect.option),
              );
              if (next._tag === "Some") this.persistPosition(next.value);
            } else if (evalRes.severity === "Amber" && evalRes.trigger !== "NoTrigger") {
              const next = await Effect.runPromise(
                registry
                  .send(auth.wallet, h.mint, { type: "warn", trigger: evalRes.trigger, now: nowSec }, monitor)
                  .pipe(Effect.option),
              );
              if (next._tag === "Some") this.persistPosition(next.value);
            } else {
              this.persistPosition(activeSnap);
            }
          }
        }

        const nowMs = Date.now();
        if (body.resetToLive) {
          this.ctx.storage.sql.exec(
            `INSERT INTO watched_wallets (wallet, push_token, portfolio_mode, shadow_wallet, active_foreground_until, updated_at)
             VALUES (?, ?, 'live', NULL, ?, ?)
             ON CONFLICT(wallet) DO UPDATE SET
               push_token = COALESCE(excluded.push_token, watched_wallets.push_token),
               portfolio_mode = 'live',
               shadow_wallet = NULL,
               active_foreground_until = excluded.active_foreground_until,
               updated_at = excluded.updated_at`,
            auth.wallet,
            body.pushToken ?? null,
            nowMs + FOREGROUND_IDLE_MS,
            nowSec,
          );
        } else {
          this.ctx.storage.sql.exec(
            `INSERT INTO watched_wallets (wallet, push_token, active_foreground_until, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(wallet) DO UPDATE SET
               push_token = COALESCE(excluded.push_token, watched_wallets.push_token),
               active_foreground_until = excluded.active_foreground_until,
               updated_at = excluded.updated_at`,
            auth.wallet,
            body.pushToken ?? null,
            nowMs + FOREGROUND_IDLE_MS,
            nowSec,
          );
        }

        this.ctx.storage.sql.exec(
          `UPDATE alarm_schedule
           SET next_rest_at = CASE WHEN next_rest_at = 0 THEN ? ELSE next_rest_at END,
               next_rpc_at = CASE WHEN next_rpc_at = 0 THEN ? ELSE next_rpc_at END
           WHERE id = 1`,
          nowMs + 30_000,
          nowMs + 300_000,
        );
        await this.scheduleNextAlarm();

        const summary = await this.rebuildWalletSummary(auth.wallet);
        const positionsData = await this.buildPositionsPayload(auth, auth.wallet);
        return jsonRes({
          ok: true,
          wallet: auth.wallet,
          watchedCount: watchMints.length,
          watchCap: auth.watchCap,
          totalValueUsd: balances.totalValueUsd,
          pnl,
          summary,
          positionsData,
          attribution: ATTRIBUTION,
          disclaimer: RISK_DISCLAIMER,
        });
      }

      const summaryMatch = path.match(/^\/v1\/wallet\/([^/]+)\/summary$/);
      if (method === "GET" && summaryMatch) {
        const wallet = safeDecodeSegment(summaryMatch[1]!);
        if (!wallet) {
          return jsonRes({ error: "Invalid URL encoding" }, 400);
        }
        if (!isAddress(wallet)) {
          return jsonRes({ error: "Invalid Solana base58 address" }, 400);
        }
        const row = this.ctx.storage.sql
          .exec<{ summary_json: string | null }>(
            "SELECT summary_json FROM watched_wallets WHERE wallet = ?",
            wallet,
          )
          .toArray()[0];
        if (!row || !row.summary_json) {
          return jsonRes({ error: "Wallet not watched" }, 404);
        }
        return jsonRes(JSON.parse(row.summary_json));
      }

      const positionsMatch = path.match(/^\/v1\/wallet\/([^/]+)\/positions$/);
      if (method === "GET" && positionsMatch) {
        const auth = await this.requireAuth(request);
        if (auth instanceof Response) return auth;
        const wallet = safeDecodeSegment(positionsMatch[1]!);
        if (!wallet) {
          return jsonRes({ error: "Invalid URL encoding" }, 400);
        }
        if (wallet !== auth.wallet) {
          return jsonRes({ error: "Forbidden — token wallet mismatch" }, 403);
        }

        const payload = await this.buildPositionsPayload(auth, wallet, {
          touchForeground: true,
        });
        return jsonRes(payload);
      }

      if (method === "POST" && path === "/v1/portfolio/mode") {
        const auth = await this.requireAuth(request);
        if (auth instanceof Response) return auth;
        const body = (await request.json().catch(() => null)) as {
          mode?: PortfolioMode;
          shadowWallet?: string;
        } | null;
        const mode = body?.mode;
        if (mode !== "live" && mode !== "synthetic" && mode !== "shadow") {
          return jsonRes({ error: "Invalid mode (expected live, synthetic, or shadow)" }, 400);
        }
        const apiKey = this.env.COINGECKO_API_KEY;
        if (!apiKey) return jsonRes({ error: "Server missing COINGECKO_API_KEY" }, 503);

        const nowSec = Math.floor(Date.now() / 1000);
        const nowMs = Date.now();

        if (mode === "live") {
          await this.clearSimulatedPortfolio(auth.wallet);
          this.ctx.storage.sql.exec(
            `INSERT INTO watched_wallets (wallet, portfolio_mode, shadow_wallet, active_foreground_until, updated_at)
             VALUES (?, 'live', NULL, ?, ?)
             ON CONFLICT(wallet) DO UPDATE SET
               portfolio_mode = 'live',
               shadow_wallet = NULL,
               active_foreground_until = excluded.active_foreground_until,
               updated_at = excluded.updated_at`,
            auth.wallet,
            nowMs + FOREGROUND_IDLE_MS,
            nowSec,
          );
          await this.rearmAlarmsIfSleeping(nowMs);
          const balances = await fetchWalletBalances(apiKey, this.ctx.storage.sql, this.creditCap, auth.wallet, MIN_WATCH_USD);
          const nonExempt = balances.holdings
            .filter((h) => !EXEMPT_BLUECHIP_MINTS.has(h.mint) && h.valueUsd >= MIN_WATCH_USD)
            .sort((a, b) => b.valueUsd - a.valueUsd)
            .slice(0, auth.watchCap);
          this.ctx.storage.sql.exec("DELETE FROM wallet_holdings WHERE wallet = ?", auth.wallet);
          for (const h of [
            ...balances.holdings.filter((b) => EXEMPT_BLUECHIP_MINTS.has(b.mint)),
            ...nonExempt,
          ]) {
            this.ctx.storage.sql.exec(
              `INSERT INTO wallet_holdings (wallet, mint, symbol, name, decimals, balance_raw, balance_ui, value_usd, price_change_24h, is_exempt, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              auth.wallet,
              h.mint,
              h.symbol,
              h.name,
              h.decimals,
              h.balanceRaw,
              h.balanceUi,
              h.valueUsd,
              h.priceChange24h,
              EXEMPT_BLUECHIP_MINTS.has(h.mint) ? 1 : 0,
              nowSec,
            );
          }
          if (nonExempt.length === 0 && this.cgWs !== null && this.getMonitorableMints(nowMs).length === 0) {
            this.closeCoinGeckoWs("no-mints");
          }
          const summary = await this.rebuildWalletSummary(auth.wallet);
          const positionsData = await this.buildPositionsPayload(auth, auth.wallet);
          return jsonRes({
            ok: true,
            mode: "live",
            shadowWallet: null,
            watchedCount: nonExempt.length,
            summary,
            positionsData,
            attribution: ATTRIBUTION,
            disclaimer: RISK_DISCLAIMER,
          });
        }

        if (mode === "synthetic") {
          await this.clearSimulatedPortfolio(auth.wallet);
          const simKey = `sim:${auth.wallet}`;
          const lookupMints = SYNTHETIC_BASKET.map((b) => b.priceLookupMint);
          const nonExemptMints = SYNTHETIC_BASKET.filter((b) => !b.isExempt).map((b) => b.mint);
          const [priceMap, multiMap, auditMap] = await Promise.all([
            fetchSimpleTokenPrices(apiKey, this.ctx.storage.sql, this.creditCap, lookupMints).catch(() => new Map()),
            fetchTokensMulti(apiKey, this.ctx.storage.sql, this.creditCap, nonExemptMints).catch(() => new Map()),
            inspectMintsBatch(this.rpcUrl, nonExemptMints).catch(() => new Map()),
          ]);

          const registry = await this.initRegistry();
          const monitor = authenticateMonitor();

          for (const item of SYNTHETIC_BASKET) {
            const p = priceMap.get(item.priceLookupMint);
            const m = multiMap.get(item.mint);
            const livePrice = m?.priceUsd || p?.priceUsd || item.fallbackPriceUsd;
            const valueUsd = Number((item.balanceUi * livePrice).toFixed(2));
            const change24h = m?.priceChangeH24 ?? p?.h24PriceChangePct ?? 0;

            this.ctx.storage.sql.exec(
              `INSERT INTO wallet_holdings (wallet, mint, symbol, name, decimals, balance_raw, balance_ui, value_usd, price_change_24h, is_exempt, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              simKey,
              item.mint,
              item.symbol,
              item.name,
              item.decimals,
              item.balanceRaw,
              item.balanceUi,
              valueUsd,
              change24h,
              item.isExempt ? 1 : 0,
              nowSec,
            );

            if (!item.isExempt) {
              const audit = auditMap.get(item.mint) ?? null;
              const reasons = item.initialReason ? [item.initialReason] : [];
              this.ctx.storage.sql.exec(
                `INSERT INTO token_telemetry
                  (mint, symbol, name, decimals, image_url, coingecko_coin_id, pool_address,
                   price_usd, peak_price_15m, reserve_usd, peak_reserve_15m, total_reserve_usd,
                   peak_total_reserve_15m, price_change_24h, mint_audit_json, snapshot_hash,
                   clean_ticks, reasons_json, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
                 ON CONFLICT(mint) DO UPDATE SET
                   symbol = excluded.symbol,
                   name = excluded.name,
                   pool_address = COALESCE(excluded.pool_address, token_telemetry.pool_address),
                   price_usd = excluded.price_usd,
                   reserve_usd = excluded.reserve_usd,
                   total_reserve_usd = excluded.total_reserve_usd,
                   price_change_24h = excluded.price_change_24h,
                   mint_audit_json = COALESCE(excluded.mint_audit_json, token_telemetry.mint_audit_json),
                   reasons_json = excluded.reasons_json,
                   updated_at = excluded.updated_at`,
                item.mint,
                m?.symbol ?? item.symbol,
                m?.name ?? item.name,
                item.decimals,
                m?.imageUrl ?? null,
                m?.coingeckoCoinId ?? null,
                m?.topPoolAddress ?? null,
                livePrice,
                livePrice,
                m?.primaryPoolReserveUsd ?? p?.totalReserveUsd ?? 100_000,
                m?.primaryPoolReserveUsd ?? p?.totalReserveUsd ?? 100_000,
                m?.totalReserveUsd ?? p?.totalReserveUsd ?? 100_000,
                m?.totalReserveUsd ?? p?.totalReserveUsd ?? 100_000,
                change24h,
                audit ? JSON.stringify(audit) : null,
                audit?.snapshotHash ?? null,
                JSON.stringify(reasons),
                nowSec,
              );

              let snap = await Effect.runPromise(registry.get(simKey, item.mint));
              if (item.initialStatus === "Red") {
                const res = await Effect.runPromise(
                  registry
                    .send(simKey, item.mint, { type: "escalateRed", trigger: "LpDrain", now: nowSec }, monitor)
                    .pipe(Effect.option),
                );
                if (res._tag === "Some") snap = res.value;
              } else if (item.initialStatus === "Amber") {
                const res = await Effect.runPromise(
                  registry
                    .send(simKey, item.mint, { type: "warn", trigger: "Drawdown", now: nowSec }, monitor)
                    .pipe(Effect.option),
                );
                if (res._tag === "Some") snap = res.value;
              }
              this.persistPosition(snap);
            }
          }

          this.ctx.storage.sql.exec(
            `INSERT INTO watched_wallets (wallet, portfolio_mode, shadow_wallet, active_foreground_until, updated_at)
             VALUES (?, 'synthetic', NULL, ?, ?)
             ON CONFLICT(wallet) DO UPDATE SET
               portfolio_mode = 'synthetic',
               shadow_wallet = NULL,
               active_foreground_until = excluded.active_foreground_until,
               updated_at = excluded.updated_at`,
            auth.wallet,
            nowMs + FOREGROUND_IDLE_MS,
            nowSec,
          );
          await this.rearmAlarmsIfSleeping(nowMs);
          const summary = await this.rebuildWalletSummary(auth.wallet);
          const positionsData = await this.buildPositionsPayload(auth, auth.wallet);
          return jsonRes({
            ok: true,
            mode: "synthetic",
            shadowWallet: null,
            watchedCount: nonExemptMints.length,
            summary,
            positionsData,
            attribution: ATTRIBUTION,
            disclaimer: RISK_DISCLAIMER,
          });
        }

        // mode === "shadow"
        const shadowWallet = (body?.shadowWallet ?? "").trim();
        if (!isAddress(shadowWallet)) {
          return jsonRes({ error: "Provide a valid Solana base58 wallet address to Shadow Watch" }, 400);
        }

        await this.clearSimulatedPortfolio(auth.wallet);
        const simKey = `sim:${auth.wallet}`;
        const balances = await fetchWalletBalances(apiKey, this.ctx.storage.sql, this.creditCap, shadowWallet, MIN_WATCH_USD);
        const nonExempt = balances.holdings
          .filter((h) => !EXEMPT_BLUECHIP_MINTS.has(h.mint) && h.valueUsd >= MIN_WATCH_USD)
          .sort((a, b) => b.valueUsd - a.valueUsd)
          .slice(0, auth.watchCap);

        const keptHoldings = [
          ...balances.holdings.filter((h) => EXEMPT_BLUECHIP_MINTS.has(h.mint)),
          ...nonExempt,
        ];
        for (const h of keptHoldings) {
          this.ctx.storage.sql.exec(
            `INSERT INTO wallet_holdings (wallet, mint, symbol, name, decimals, balance_raw, balance_ui, value_usd, price_change_24h, is_exempt, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            simKey,
            h.mint,
            h.symbol,
            h.name,
            h.decimals,
            h.balanceRaw,
            h.balanceUi,
            h.valueUsd,
            h.priceChange24h,
            EXEMPT_BLUECHIP_MINTS.has(h.mint) ? 1 : 0,
            nowSec,
          );
        }

        const watchMints = nonExempt.map((h) => h.mint);
        const registry = await this.initRegistry();
        const monitor = authenticateMonitor();

        if (watchMints.length > 0) {
          const [multiMap, auditMap] = await Promise.all([
            fetchTokensMulti(apiKey, this.ctx.storage.sql, this.creditCap, watchMints).catch(() => new Map()),
            inspectMintsBatch(this.rpcUrl, watchMints).catch(() => new Map()),
          ]);

          for (const h of nonExempt) {
            const multi = multiMap.get(h.mint);
            const audit = auditMap.get(h.mint) ?? null;
            const evalRes = evaluateThreat({
              mint: h.mint,
              mintAudit: audit,
              coingeckoCoinId: multi?.coingeckoCoinId ?? null,
              primaryPoolReserveUsd: multi?.primaryPoolReserveUsd ?? h.reserveInUsd,
              peakPrimaryReserve15mUsd: multi?.primaryPoolReserveUsd ?? h.reserveInUsd,
              totalReserveUsd: multi?.totalReserveUsd ?? h.reserveInUsd,
              peakTotalReserve15mUsd: multi?.totalReserveUsd ?? h.reserveInUsd,
              priceUsd: multi?.priceUsd ?? h.priceUsd,
              priceChangeM5Pct: multi?.priceChangeM5 ?? 0,
              priceChangeM15Pct: multi?.priceChangeM15 ?? 0,
              priceChange24hPct: multi?.priceChangeH24 ?? h.priceChange24h,
              h24VolumeUsd: multi?.h24VolumeUsd ?? 0,
              m5Buys: multi?.m5Buys ?? 0,
              m5Sells: multi?.m5Sells ?? 0,
              m5VolumeUsd: multi?.m5VolumeUsd ?? 0,
            });

            this.ctx.storage.sql.exec(
              `INSERT INTO token_telemetry
                (mint, symbol, name, decimals, image_url, coingecko_coin_id, pool_address,
                 price_usd, peak_price_15m, reserve_usd, peak_reserve_15m, total_reserve_usd,
                 peak_total_reserve_15m, price_change_24h, mint_audit_json, snapshot_hash,
                 clean_ticks, reasons_json, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
               ON CONFLICT(mint) DO UPDATE SET
                 symbol = excluded.symbol,
                 name = excluded.name,
                 pool_address = COALESCE(excluded.pool_address, token_telemetry.pool_address),
                 price_usd = excluded.price_usd,
                 reserve_usd = excluded.reserve_usd,
                 total_reserve_usd = excluded.total_reserve_usd,
                 price_change_24h = excluded.price_change_24h,
                 mint_audit_json = COALESCE(excluded.mint_audit_json, token_telemetry.mint_audit_json),
                 reasons_json = excluded.reasons_json,
                 updated_at = excluded.updated_at`,
              h.mint,
              multi?.symbol ?? h.symbol,
              multi?.name ?? h.name,
              h.decimals,
              multi?.imageUrl ?? null,
              multi?.coingeckoCoinId ?? null,
              multi?.topPoolAddress ?? null,
              multi?.priceUsd ?? h.priceUsd,
              multi?.priceUsd ?? h.priceUsd,
              multi?.primaryPoolReserveUsd ?? h.reserveInUsd,
              multi?.primaryPoolReserveUsd ?? h.reserveInUsd,
              multi?.totalReserveUsd ?? h.reserveInUsd,
              multi?.totalReserveUsd ?? h.reserveInUsd,
              multi?.priceChangeH24 ?? h.priceChange24h,
              audit ? JSON.stringify(audit) : null,
              audit?.snapshotHash ?? null,
              JSON.stringify(evalRes.reasons),
              nowSec,
            );

            let snap = await Effect.runPromise(registry.get(simKey, h.mint));
            if (evalRes.severity === "Red" && evalRes.trigger !== "NoTrigger") {
              const res = await Effect.runPromise(
                registry
                  .send(simKey, h.mint, { type: "escalateRed", trigger: evalRes.trigger, now: nowSec }, monitor)
                  .pipe(Effect.option),
              );
              if (res._tag === "Some") snap = res.value;
            } else if (evalRes.severity === "Amber" && evalRes.trigger !== "NoTrigger") {
              const res = await Effect.runPromise(
                registry
                  .send(simKey, h.mint, { type: "warn", trigger: evalRes.trigger, now: nowSec }, monitor)
                  .pipe(Effect.option),
              );
              if (res._tag === "Some") snap = res.value;
            }
            this.persistPosition(snap);
          }
        }

        this.ctx.storage.sql.exec(
          `INSERT INTO watched_wallets (wallet, portfolio_mode, shadow_wallet, active_foreground_until, updated_at)
           VALUES (?, 'shadow', ?, ?, ?)
           ON CONFLICT(wallet) DO UPDATE SET
             portfolio_mode = 'shadow',
             shadow_wallet = excluded.shadow_wallet,
             active_foreground_until = excluded.active_foreground_until,
             updated_at = excluded.updated_at`,
          auth.wallet,
          shadowWallet,
          nowMs + FOREGROUND_IDLE_MS,
          nowSec,
        );
        await this.rearmAlarmsIfSleeping(nowMs);
        const summary = await this.rebuildWalletSummary(auth.wallet);
        const positionsData = await this.buildPositionsPayload(auth, auth.wallet);
        return jsonRes({
          ok: true,
          mode: "shadow",
          shadowWallet,
          watchedCount: watchMints.length,
          summary,
          positionsData,
          attribution: ATTRIBUTION,
          disclaimer: RISK_DISCLAIMER,
        });
      }

      if (method === "POST" && path === "/v1/portfolio/simulate-threat") {
        const auth = await this.requireAuth(request);
        if (auth instanceof Response) return auth;
        const { portfolioMode } = this.getWalletMode(auth.wallet);
        if (!allowsThreatSimulation(toSpecPortfolioMode(portfolioMode))) {
          return jsonRes(
            { error: "Cannot simulate threats on a Live wallet — switch to Synthetic or Shadow mode" },
            400,
          );
        }
        const body = (await request.json().catch(() => null)) as {
          mint?: string;
          severity?: "Amber" | "Red";
        } | null;
        if (!body?.mint || !isAddress(body.mint)) {
          return jsonRes({ error: "Invalid mint address" }, 400);
        }
        const targetMint = body.mint;
        const severity = body.severity === "Amber" ? "Amber" : "Red";
        const simKey = `sim:${auth.wallet}`;
        const registry = await this.initRegistry();
        const current = await Effect.runPromise(registry.get(simKey, targetMint));
        if (current.shield.status === "Ejected") {
          const fresh = await Effect.runPromise(registry.startNextEpoch(simKey, targetMint));
          this.persistPosition(fresh);
        }
        const nowSec = Math.floor(Date.now() / 1000);
        const monitor = authenticateMonitor();
        const ev =
          severity === "Amber"
            ? ({ type: "warn", trigger: "Drawdown", now: nowSec } as const)
            : ({ type: "escalateRed", trigger: "LpDrain", now: nowSec } as const);
        const next = await Effect.runPromise(
          registry.send(simKey, targetMint, ev, monitor).pipe(Effect.catch(() => registry.get(simKey, targetMint))),
        );
        this.persistPosition(next);
        const tag = portfolioMode === "synthetic" ? "[SYNTHETIC]" : "[SHADOW]";
        this.ctx.storage.sql.exec(
          "UPDATE token_telemetry SET reasons_json = ?, updated_at = ? WHERE mint = ?",
          JSON.stringify([
            `${tag} Simulated ${severity === "Red" ? "48% primary LP drain" : "-24% 15m drawdown"} — tap Slide-to-Eject`,
          ]),
          nowSec,
          targetMint,
        );
        const summary = await this.rebuildWalletSummary(auth.wallet);
        await this.dispatchPushAlert(auth.wallet, {
          mint: targetMint,
          symbol: targetMint.slice(0, 6),
          status: next.shield.status,
          alarm: next.shield.alarm,
          reason: `${tag} Simulated ${severity === "Red" ? "48% primary LP drain" : "-24% 15m drawdown"} — tap Slide-to-Eject`,
          isSimulated: true,
          simMode: portfolioMode === "synthetic" ? "synthetic" : "shadow",
        });
        return jsonRes({
          ok: true,
          mint: targetMint,
          status: next.shield.status,
          alarm: next.shield.alarm,
          summary,
          attribution: ATTRIBUTION,
        });
      }

      if (method === "POST" && path === "/v1/shield/ack") {
        const auth = await this.requireAuth(request);
        if (auth instanceof Response) return auth;
        const body = (await request.json().catch(() => null)) as {
          mint?: string;
          isDrill?: boolean;
          isSimulated?: boolean;
        } | null;
        if (!body?.mint || !isAddress(body.mint)) {
          return jsonRes({ error: "Invalid mint address" }, 400);
        }
        const { portfolioMode } = this.getWalletMode(auth.wallet);
        const isDrill = Boolean(body.isDrill);
        const isPortfolioSim = !isDrill && (Boolean(body.isSimulated) || portfolioMode !== "live");
        const keyWallet = isDrill
          ? `drill:${auth.wallet}`
          : isPortfolioSim
            ? `sim:${auth.wallet}`
            : auth.wallet;

        const ackMint = body.mint;
        const registry = await this.initRegistry();
        const nowSec = Math.floor(Date.now() / 1000);
        const owner = authenticateWalletOwner();
        const acked = await Effect.runPromise(
          registry
            .send(keyWallet, ackMint, { type: "acknowledgeAlarm", now: nowSec }, owner)
            .pipe(Effect.catch(() => registry.get(keyWallet, ackMint))),
        );
        this.persistPosition(acked);
        const summary = await this.rebuildWalletSummary(auth.wallet);
        return jsonRes({
          ok: true,
          mint: ackMint,
          status: acked.shield.status,
          alarm: acked.shield.alarm,
          alarmAckAt: acked.shield.alarmAckAt,
          summary,
          attribution: ATTRIBUTION,
        });
      }

      if (method === "POST" && path === "/v1/eject/quote") {
        const auth = await this.requireAuth(request);
        if (auth instanceof Response) return auth;
        const body = (await request.json().catch(() => null)) as {
          mint?: string;
          target?: string;
          slippageBps?: number;
          isDrill?: boolean;
          isSimulated?: boolean;
          drillMode?: "simulate" | "mainnet";
        } | null;

        const target = parseSafeHarbor(body?.target ?? "Usdc");
        if (!body?.mint || !isAddress(body.mint) || !target) {
          return jsonRes({ error: "Invalid mint or SafeHarbor target" }, 400);
        }

        const { portfolioMode } = this.getWalletMode(auth.wallet);
        const isDrill = Boolean(body.isDrill);
        const canBroadcast = allowsMainnetBroadcast(toSpecPortfolioMode(portfolioMode), isDrill);
        const isPortfolioSim = !isDrill && (Boolean(body.isSimulated) || !canBroadcast);
        const isDrillSim = isDrill && (body.drillMode ?? "simulate") === "simulate";

        const outputMint = SAFE_HARBOR_MINTS[target];
        const inputMint = isDrillSim ? DRILL_SIM_INPUT_MINT : body.mint;
        const outputMeta = SAFE_HARBOR_META[target];
        const outputDecimals = outputMeta.decimals;

        if (inputMint === outputMint) {
          return jsonRes({ error: "Input token is already the selected Safe Harbor" }, 400);
        }

        let amountRaw = DRILL_SIM_AMOUNT_RAW;
        let inputDecimals = isDrillSim ? DRILL_SIM_DECIMALS : 6;
        let inputSymbol = isDrillSim ? "BONK" : body.mint.slice(0, 6);
        if (isPortfolioSim) {
          const row = this.ctx.storage.sql
            .exec<{ balance_raw: string; decimals: number; symbol: string }>(
              "SELECT balance_raw, decimals, symbol FROM wallet_holdings WHERE wallet = ? AND mint = ?",
              `sim:${auth.wallet}`,
              body.mint,
            )
            .toArray()[0];
          if (!row || !row.balance_raw || row.balance_raw === "0") {
            return jsonRes({ error: "Zero simulated balance for this token" }, 400);
          }
          amountRaw = row.balance_raw;
          inputDecimals = row.decimals;
          inputSymbol = row.symbol;
        } else if (!isDrillSim) {
          const liveBal = await getWalletTokenBalanceRaw(this.rpcUrl, auth.wallet, body.mint);
          if (liveBal <= 0n) {
            return jsonRes({ error: "Zero on-chain balance for this token" }, 400);
          }
          amountRaw = liveBal.toString();
          const hRow = this.ctx.storage.sql
            .exec<{ decimals: number; symbol: string }>(
              "SELECT decimals, symbol FROM wallet_holdings WHERE wallet = ? AND mint = ?",
              auth.wallet,
              body.mint,
            )
            .toArray()[0];
          if (hRow) {
            inputDecimals = hRow.decimals;
            inputSymbol = hRow.symbol;
          }
        }

        const slippageBps = Math.max(50, Math.min(3000, Math.round(body.slippageBps ?? 1500)));
        const quote = await getJupiterQuote(
          this.env.JUPITER_API_BASE_URL,
          this.env.JUPITER_API_KEY,
          { inputMint, outputMint, amountRaw, slippageBps },
        );

        return jsonRes({
          mint: body.mint,
          inputMint,
          outputMint,
          inputSymbol,
          outputSymbol: outputMeta.symbol,
          inputDecimals,
          outputDecimals,
          target,
          slippageBps,
          inAmount: quote.inAmount,
          outAmount: quote.outAmount,
          minOutAmount: quote.otherAmountThreshold,
          priceImpactPct: Number(quote.priceImpactPct || "0"),
          routeCount: quote.routePlan.length,
          isDrillSim: isDrillSim || isPortfolioSim,
          attribution: ATTRIBUTION,
        });
      }

      if (method === "POST" && path === "/v1/eject/prepare") {
        const auth = await this.requireAuth(request);
        if (auth instanceof Response) return auth;
        const body = (await request.json().catch(() => null)) as {
          mint?: string;
          target?: string;
          slippageBps?: number;
          isDrill?: boolean;
          isSimulated?: boolean;
          drillMode?: "simulate" | "mainnet";
        } | null;

        const target = parseSafeHarbor(body?.target ?? "Usdc");
        if (!body?.mint || !isAddress(body.mint) || !target) {
          return jsonRes({ error: "Invalid mint or SafeHarbor target" }, 400);
        }

        const { portfolioMode } = this.getWalletMode(auth.wallet);
        const isDrill = Boolean(body.isDrill);
        const canBroadcast = allowsMainnetBroadcast(toSpecPortfolioMode(portfolioMode), isDrill);
        const isPortfolioSim = !isDrill && (Boolean(body.isSimulated) || !canBroadcast);
        const drillMode = body.drillMode ?? "simulate";
        const isDrillSim = isDrill && drillMode === "simulate";
        const isAnySim = isDrillSim || isPortfolioSim || !canBroadcast;
        const keyWallet = isDrill
          ? `drill:${auth.wallet}`
          : isPortfolioSim
            ? `sim:${auth.wallet}`
            : auth.wallet;

        const registry = await this.initRegistry();
        const current = await Effect.runPromise(registry.get(keyWallet, body.mint));
        if (current.shield.status !== "Amber" && current.shield.status !== "Red") {
          return jsonRes(
            {
              error: `Cannot begin eject from status ${current.shield.status}`,
              status: current.shield.status,
            },
            409,
          );
        }

        const outputMint = SAFE_HARBOR_MINTS[target];
        const inputMint = isDrillSim ? DRILL_SIM_INPUT_MINT : body.mint;

        if (inputMint === outputMint) {
          return jsonRes({ error: "Input token is already the selected Safe Harbor" }, 400);
        }

        let amountRaw = DRILL_SIM_AMOUNT_RAW;
        if (isPortfolioSim) {
          const row = this.ctx.storage.sql
            .exec<{ balance_raw: string }>(
              "SELECT balance_raw FROM wallet_holdings WHERE wallet = ? AND mint = ?",
              `sim:${auth.wallet}`,
              body.mint,
            )
            .toArray()[0];
          if (!row || !row.balance_raw || row.balance_raw === "0") {
            return jsonRes({ error: "Zero simulated balance for this token" }, 400);
          }
          amountRaw = row.balance_raw;
        } else if (!isDrillSim) {
          const liveBal = await getWalletTokenBalanceRaw(this.rpcUrl, auth.wallet, body.mint);
          if (liveBal <= 0n) {
            return jsonRes({ error: "Zero on-chain balance for this token" }, 400);
          }
          amountRaw = liveBal.toString();
        }

        const defaultSlippage = current.shield.status === "Red" ? 1500 : 500;
        const slippageBps = Math.max(50, Math.min(3000, Math.round(body.slippageBps ?? defaultSlippage)));

        const quote = await getJupiterQuote(
          this.env.JUPITER_API_BASE_URL,
          this.env.JUPITER_API_KEY,
          { inputMint, outputMint, amountRaw, slippageBps },
        );

        let swapTransactionBase64 = "";
        let lastValidBlockHeight = 0;
        let simulation: { ok: boolean; err: unknown; unitsConsumed: number } = {
          ok: true,
          err: null,
          unitsConsumed: 0,
        };

        if (!isAnySim) {
          const swap = await buildJupiterSwapTx(
            this.env.JUPITER_API_BASE_URL,
            this.env.JUPITER_API_KEY,
            quote,
            auth.wallet,
          );
          assertSingleSignerSwapTx(swap.swapTransaction);
          swapTransactionBase64 = swap.swapTransaction;
          lastValidBlockHeight = swap.lastValidBlockHeight;
          simulation = await simulateUnsignedSwap(this.rpcUrl, swap.swapTransaction);
        }

        if (!isAnySim && !simulation.ok) {
          return jsonRes(
            {
              error: "Pre-flight simulateTransaction failed — swap aborted before locking",
              simulation,
            },
            422,
          );
        }

        const nowSec = Math.floor(Date.now() / 1000);
        const quoteExpiresAt = nowSec + QUOTE_LOCK_TTL_SECS;
        const owner = authenticateWalletOwner();
        const locked = await Effect.runPromise(
          registry.send(
            keyWallet,
            body.mint,
            { type: "beginEject", target, quoteExpiresAt, now: nowSec },
            owner,
          ),
        );
        this.persistPosition(locked);

        this.ctx.storage.sql.exec(
          `INSERT INTO eject_inflight
            (wallet, mint, epoch, target, signature, prior_raw_balance, last_valid_block_height, quote_expires_at, is_drill, drill_mode, updated_at)
           VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(wallet, mint) DO UPDATE SET
             epoch = excluded.epoch,
             target = excluded.target,
             signature = NULL,
             prior_raw_balance = excluded.prior_raw_balance,
             last_valid_block_height = excluded.last_valid_block_height,
             quote_expires_at = excluded.quote_expires_at,
             is_drill = excluded.is_drill,
             drill_mode = excluded.drill_mode,
             updated_at = excluded.updated_at`,
          keyWallet,
          body.mint,
          locked.epoch,
          target,
          amountRaw,
          lastValidBlockHeight,
          quoteExpiresAt,
          isAnySim ? 1 : 0,
          isPortfolioSim ? portfolioMode : drillMode,
          nowSec,
        );

        await this.scheduleNextAlarm();
        await this.rebuildWalletSummary(auth.wallet);

        const simBadge = isDrillSim
          ? "[DRILL — SIMULATED]"
          : isPortfolioSim
            ? portfolioMode === "synthetic"
              ? "[SYNTHETIC — SIMULATED]"
              : "[SHADOW — SIMULATED]"
            : undefined;

        return jsonRes({
          mint: body.mint,
          target,
          epoch: locked.epoch,
          status: locked.shield.status,
          quoteExpiresAt,
          swapTransactionBase64,
          lastValidBlockHeight,
          simulation,
          isDrillSim: isAnySim,
          simBadge,
          preview: {
            inAmount: quote.inAmount,
            outAmount: quote.outAmount,
            minOutAmount: quote.otherAmountThreshold,
            priceImpactPct: Number(quote.priceImpactPct || "0"),
            slippageBps,
          },
          attribution: ATTRIBUTION,
        });
      }

      if (method === "POST" && path === "/v1/eject/submit") {
        const auth = await this.requireAuth(request);
        if (auth instanceof Response) return auth;
        const body = (await request.json().catch(() => null)) as {
          mint?: string;
          signature?: string;
          outcome?: "cancelled" | "request-declined" | "session-closed" | "drill-simulated";
          isDrill?: boolean;
          isSimulated?: boolean;
        } | null;

        if (!body?.mint || !isAddress(body.mint)) {
          return jsonRes({ error: "Invalid mint" }, 400);
        }
        const { portfolioMode } = this.getWalletMode(auth.wallet);
        const isDrill = Boolean(body.isDrill);
        const isPortfolioSim = !isDrill && (Boolean(body.isSimulated) || portfolioMode !== "live");
        const keyWallet = isDrill
          ? `drill:${auth.wallet}`
          : isPortfolioSim
            ? `sim:${auth.wallet}`
            : auth.wallet;
        const registry = await this.initRegistry();
        const nowSec = Math.floor(Date.now() / 1000);

        if (body.outcome === "cancelled" || body.outcome === "request-declined") {
          const owner = authenticateWalletOwner();
          const reverted = await Effect.runPromise(
            registry
              .send(keyWallet, body.mint, { type: "abortEject", now: nowSec }, owner)
              .pipe(Effect.option),
          );
          if (reverted._tag === "None") {
            return jsonRes(
              { error: "Position is locked for System reconciliation — cannot owner-abort" },
              409,
            );
          }
          this.persistPosition(reverted.value);
          this.ctx.storage.sql.exec("DELETE FROM eject_inflight WHERE wallet = ? AND mint = ?", keyWallet, body.mint);
          await this.rebuildWalletSummary(auth.wallet);
          return jsonRes({
            status: reverted.value.shield.status,
            reconciling: false,
            attribution: ATTRIBUTION,
          });
        }

        if (body.outcome === "session-closed") {
          const locked = await Effect.runPromise(registry.markSessionUncertain(keyWallet, body.mint));
          this.persistPosition(locked);
          await this.scheduleNextAlarm();
          await this.rebuildWalletSummary(auth.wallet);
          return jsonRes({
            status: locked.shield.status,
            sessionUncertain: true,
            reconciling: true,
            message: "Wallet session closed mid-broadcast; reconciling on-chain before allowing retry",
            attribution: ATTRIBUTION,
          });
        }

        if (body.outcome === "drill-simulated" && (isDrill || isPortfolioSim)) {
          const inflightTargetRow = this.ctx.storage.sql
            .exec<{ target: string }>(
              "SELECT target FROM eject_inflight WHERE wallet = ? AND mint = ?",
              keyWallet,
              body.mint,
            )
            .toArray()[0];
          const system = authenticateSystem();
          const settled = await Effect.runPromise(
            registry.send(keyWallet, body.mint, { type: "confirmEject", now: nowSec }, system),
          );
          this.persistPosition(settled);
          this.ctx.storage.sql.exec("DELETE FROM eject_inflight WHERE wallet = ? AND mint = ?", keyWallet, body.mint);

          if (isPortfolioSim) {
            const simHolding = this.ctx.storage.sql
              .exec<{ value_usd: number }>(
                "SELECT value_usd FROM wallet_holdings WHERE wallet = ? AND mint = ?",
                keyWallet,
                body.mint,
              )
              .toArray()[0];
            const creditUsd = simHolding?.value_usd ?? 0;
            this.ctx.storage.sql.exec(
              "UPDATE wallet_holdings SET balance_raw = '0', balance_ui = 0, value_usd = 0, updated_at = ? WHERE wallet = ? AND mint = ?",
              nowSec,
              keyWallet,
              body.mint,
            );
            const targetKey = parseSafeHarbor(inflightTargetRow?.target ?? "Usdc") ?? "Usdc";
            const targetMint = SAFE_HARBOR_MINTS[targetKey];
            const meta = SAFE_HARBOR_META[targetKey];
            if (creditUsd > 0) {
              const existingHarbor = this.ctx.storage.sql
                .exec<{ balance_ui: number; value_usd: number }>(
                  "SELECT balance_ui, value_usd FROM wallet_holdings WHERE wallet = ? AND mint = ?",
                  keyWallet,
                  targetMint,
                )
                .toArray()[0];
              const deltaUi = targetKey === "Usdc" || targetKey === "Usdy" ? creditUsd : creditUsd / 3000;
              if (existingHarbor) {
                const nextUi = existingHarbor.balance_ui + deltaUi;
                const nextUsd = Number((existingHarbor.value_usd + creditUsd).toFixed(2));
                this.ctx.storage.sql.exec(
                  "UPDATE wallet_holdings SET balance_ui = ?, value_usd = ?, updated_at = ? WHERE wallet = ? AND mint = ?",
                  nextUi,
                  nextUsd,
                  nowSec,
                  keyWallet,
                  targetMint,
                );
              } else {
                this.ctx.storage.sql.exec(
                  `INSERT INTO wallet_holdings (wallet, mint, symbol, name, decimals, balance_raw, balance_ui, value_usd, price_change_24h, is_exempt, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?)`,
                  keyWallet,
                  targetMint,
                  meta.symbol,
                  meta.name,
                  meta.decimals,
                  String(Math.round(deltaUi * Math.pow(10, meta.decimals))),
                  deltaUi,
                  Number(creditUsd.toFixed(2)),
                  nowSec,
                );
              }
            }
          }

          await this.rebuildWalletSummary(auth.wallet);
          const badge = isDrill
            ? "[DRILL — SIMULATED]"
            : portfolioMode === "synthetic"
              ? "[SYNTHETIC — SIMULATED]"
              : "[SHADOW — SIMULATED]";
          return jsonRes({
            status: settled.shield.status,
            simulatedDrill: true,
            badge,
            attribution: ATTRIBUTION,
          });
        }

        if (!body.signature) {
          return jsonRes({ error: "Missing signature or outcome" }, 400);
        }

        const inflight = this.ctx.storage.sql
          .exec<{ last_valid_block_height: number }>(
            "SELECT last_valid_block_height FROM eject_inflight WHERE wallet = ? AND mint = ?",
            keyWallet,
            body.mint,
          )
          .toArray()[0];

        this.ctx.storage.sql.exec(
          "UPDATE eject_inflight SET signature = ?, updated_at = ? WHERE wallet = ? AND mint = ?",
          body.signature,
          nowSec,
          keyWallet,
          body.mint,
        );

        const check = await checkSignatureOnce(
          this.rpcUrl,
          body.signature,
          inflight?.last_valid_block_height ?? 0,
        );
        const system = authenticateSystem();

        if (check.state === "confirmed") {
          const settled = await Effect.runPromise(
            registry.send(keyWallet, body.mint, { type: "confirmEject", now: nowSec }, system),
          );
          this.persistPosition(settled);
          this.ctx.storage.sql.exec("DELETE FROM eject_inflight WHERE wallet = ? AND mint = ?", keyWallet, body.mint);
          await this.rebuildWalletSummary(auth.wallet);
          return jsonRes({
            status: settled.shield.status,
            signature: body.signature,
            confirmed: true,
            attribution: ATTRIBUTION,
          });
        }

        if (check.state === "failed" || check.state === "expired") {
          const reverted = await Effect.runPromise(
            registry.send(keyWallet, body.mint, { type: "abortEject", now: nowSec }, system),
          );
          this.persistPosition(reverted);
          this.ctx.storage.sql.exec("DELETE FROM eject_inflight WHERE wallet = ? AND mint = ?", keyWallet, body.mint);
          await this.rebuildWalletSummary(auth.wallet);
          return jsonRes({
            status: reverted.shield.status,
            signature: body.signature,
            confirmed: false,
            error: check.err ?? "Transaction expired before confirmation",
            attribution: ATTRIBUTION,
          });
        }

        await this.scheduleNextAlarm();
        return jsonRes({
          status: "Ejecting",
          signature: body.signature,
          confirmed: false,
          pending: true,
          attribution: ATTRIBUTION,
        });
      }

      if (method === "POST" && path === "/v1/drill/trigger") {
        const auth = await this.requireAuth(request);
        if (auth instanceof Response) return auth;
        const body = (await request.json().catch(() => ({}))) as {
          mint?: string;
          mode?: "simulate" | "mainnet";
        };
        const mint = body.mint && isAddress(body.mint) ? body.mint : DRILL_DEFAULT_MINT;
        const mode = body.mode ?? "simulate";
        const drillWallet = `drill:${auth.wallet}`;
        const registry = await this.initRegistry();
        const current = await Effect.runPromise(registry.get(drillWallet, mint));
        if (current.shield.status === "Ejected") {
          const fresh = await Effect.runPromise(registry.startNextEpoch(drillWallet, mint));
          this.persistPosition(fresh);
        }
        const nowSec = Math.floor(Date.now() / 1000);
        const monitor = authenticateMonitor();
        const red = await Effect.runPromise(
          registry
            .send(drillWallet, mint, { type: "escalateRed", trigger: "LpDrain", now: nowSec }, monitor)
            .pipe(Effect.catch(() => registry.get(drillWallet, mint))),
        );
        this.persistPosition(red);
        const summary = await this.rebuildWalletSummary(auth.wallet);
        await this.dispatchPushAlert(auth.wallet, {
          mint,
          symbol: "BONK",
          status: red.shield.status,
          alarm: red.shield.alarm,
          reason: "[DRILL] Simulated 48% primary LP drain — tap to Slide-to-Eject",
          isDrill: true,
        });

        return jsonRes({
          ok: true,
          badge: "[DRILL]",
          mode,
          mint,
          epoch: red.epoch,
          status: red.shield.status,
          alarm: red.shield.alarm,
          alertCount: red.shield.alertCount,
          summary,
          attribution: ATTRIBUTION,
          disclaimer: RISK_DISCLAIMER,
        });
      }

      if (method === "POST" && path === "/v1/drill/reset") {
        const auth = await this.requireAuth(request);
        if (auth instanceof Response) return auth;
        const drillWallet = `drill:${auth.wallet}`;
        const registry = await this.initRegistry();
        const drills = await Effect.runPromise(registry.listForWallet(drillWallet));
        const system = authenticateSystem();
        const nowSec = Math.floor(Date.now() / 1000);
        for (const d of drills) {
          if (d.shield.status === "Ejecting") {
            await Effect.runPromise(
              registry.send(drillWallet, d.mint, { type: "abortEject", now: nowSec }, system).pipe(Effect.option),
            );
          }
          const next = await Effect.runPromise(
            registry
              .send(drillWallet, d.mint, { type: "recover", now: nowSec + 1 }, authenticateMonitor())
              .pipe(Effect.option),
          );
          if (next._tag === "Some") this.persistPosition(next.value);
        }
        this.ctx.storage.sql.exec("DELETE FROM shield_positions WHERE wallet = ?", drillWallet);
        this.ctx.storage.sql.exec("DELETE FROM eject_inflight WHERE wallet = ?", drillWallet);
        this.registryService = null;
        await this.initRegistry();
        const summary = await this.rebuildWalletSummary(auth.wallet);
        return jsonRes({ ok: true, summary, attribution: ATTRIBUTION });
      }

      const shieldMatch = path.match(/^\/v1\/shield\/([^/]+)\/([^/]+)$/);
      if (method === "GET" && shieldMatch) {
        const wallet = safeDecodeSegment(shieldMatch[1]!);
        const mint = safeDecodeSegment(shieldMatch[2]!);
        if (!wallet || !mint) {
          return jsonRes({ error: "Invalid URL encoding" }, 400);
        }
        if (!isAddress(wallet) || !isAddress(mint)) {
          return jsonRes({ error: "Invalid Solana base58 address" }, 400);
        }
        const row = this.ctx.storage.sql
          .exec<{ epoch: number; state_json: string; session_uncertain: number }>(
            `SELECT epoch, state_json, session_uncertain
             FROM shield_positions
             WHERE wallet = ? AND mint = ?
             ORDER BY epoch DESC
             LIMIT 1`,
            wallet,
            mint,
          )
          .toArray()[0];
        if (!row) {
          return jsonRes(
            {
              error: "Shield position not found",
              wallet,
              mint,
              attribution: ATTRIBUTION,
              disclaimer: RISK_DISCLAIMER,
            },
            404,
          );
        }
        const shield = await Effect.runPromise(
          decodeState(migrateLegacyShieldRow(JSON.parse(row.state_json))),
        );
        return jsonRes({
          wallet,
          mint,
          epoch: row.epoch,
          status: shield.status,
          alarm: shield.alarm,
          alarmAckAt: shield.alarmAckAt,
          pushCount: shield.pushCount,
          alertCount: shield.alertCount,
          ejectTarget: shield.ejectTarget,
          sessionUncertain: row.session_uncertain === 1,
          attribution: ATTRIBUTION,
          disclaimer: RISK_DISCLAIMER,
        });
      }

      return jsonRes({ error: "Not found", path }, 404);
    } catch (err) {
      return jsonRes(
        {
          error: err instanceof Error ? err.message : String(err),
          attribution: ATTRIBUTION,
        },
        500,
      );
    }
  }
}
