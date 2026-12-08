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
  authenticateRequestNeon,
  buildFallbackAuthMessage,
  consumeSiwsNonceNeon,
  createSessionNeon,
  issueSiwsNonceNeon,
  peekSiwsNonceNeon,
  verifyWalletAuth,
  type SessionRecord,
} from "./auth.ts";
import {
  fetchSimpleTokenPrices,
  fetchTokenHoldersChart,
  fetchTokensMulti,
  fetchTokenTrades,
  fetchWalletBalances,
  fetchWalletPnl,
  todayUtc,
  type SqlLike,
  type SqlScalar,
} from "./coingecko.ts";
import { buildJupiterSwapTx, getJupiterQuote } from "./jupiter.ts";
import {
  asInt,
  asNullableNum,
  asNum,
  type NeonSqlClient,
  type SqlStatement,
} from "./neon-sql.ts";
import {
  analyzeHoldersSeries,
  analyzeTradeTapeBotSignals,
  ATTRIBUTION,
  evaluateThreat,
  parseRollingSamples,
  RISK_DISCLAIMER,
  updateRollingWindowSamples,
  type MintSecurityAudit,
} from "./risk.ts";
import {
  assertSingleSignerSwapTx,
  checkSignatureOnce,
  fetchWalletSgtMints,
  getWalletTokenBalanceRaw,
  inspectMintsBatch,
  normalizeSkrDomainInput,
  reconcileUncertainEject,
  resolveSkrAddressReverse,
  resolveSkrDomainForward,
  simulateUnsignedSwap,
} from "./solana.ts";
export type PortfolioMode = "live" | "synthetic" | "shadow";

export interface NeonWorkerEnv {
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

export interface WaitUntilContext {
  waitUntil(promise: Promise<unknown>): void;
}

const DRILL_DEFAULT_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const DRILL_SIM_INPUT_MINT = DRILL_DEFAULT_MINT;
const DRILL_SIM_AMOUNT_RAW = "100000000000";
const DRILL_SIM_DECIMALS = 5;
const DRILL_SIM_UI = 1_000_000;
const MIN_WATCH_USD = 0.1;
const FOREGROUND_IDLE_MS = 120_000;
const FOREGROUND_SWEEP_INTERVAL_MS = 30_000;
const QUOTE_LOCK_TTL_SECS = 120;
const CRON_LOCK_TTL_MS = 120_000;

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
    balanceUi: 35,
    balanceRaw: "35000000000",
    fallbackPriceUsd: 0.05,
    isExempt: false,
    initialStatus: "Red",
    initialReason: "[SYNTHETIC] Simulated 48% primary LP drain — test 15% Red Slide-to-Eject",
  },
];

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
  if (raw && typeof raw === "object") {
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

/**
 * In-memory credit buffer implementing SqlLike so coingecko.ts needs zero extra DB round-trips
 * per API call and flushes the total delta in a single Postgres UPSERT at request/cron end.
 */
class NeonCreditBuffer {
  private used: number;
  private delta = 0;

  constructor(initialUsed: number) {
    this.used = initialUsed;
  }

  get sqlLike(): SqlLike {
    const self = this;
    return {
      exec<T extends Record<string, SqlScalar>>(query: string, ...bindings: unknown[]) {
        if (query.includes("INSERT INTO credit_usage")) {
          const d = typeof bindings[1] === "number" ? bindings[1] : 0;
          self.used += d;
          self.delta += d;
        }
        return {
          one: () => ({ credits_used: self.used } as unknown as T),
          toArray: () => [{ credits_used: self.used } as unknown as T],
        };
      },
    };
  }

  get spentDelta(): number {
    return Math.round(this.delta * 100) / 100;
  }

  flushStatement(): SqlStatement | null {
    if (this.delta <= 0) return null;
    return {
      query: `INSERT INTO credit_usage (day_utc, credits_used) VALUES ($1, $2)
              ON CONFLICT (day_utc) DO UPDATE SET credits_used = credit_usage.credits_used + EXCLUDED.credits_used`,
      params: [todayUtc(), this.spentDelta],
    };
  }
}

// Per-isolate nonce IP rate limiter (best-effort burst guard)
const isolateNonceHits = new Map<string, { windowStart: number; count: number }>();
const isolateSkrHits = new Map<string, { windowStart: number; count: number }>();
const skrReverseCache = new Map<
  string,
  { readonly expiresAt: number; readonly value: { readonly domain: string; readonly isPrimary: boolean } | null }
>();
// Forward cache stores negative misses only (never caches resolved addresses per seeker-domains contract)
const skrForwardMissCache = new Map<string, number>();

function checkNonceRateLimit(request: Request): boolean {
  const ip = request.headers.get("cf-connecting-ip") || "local";
  const now = Date.now();
  const cur = isolateNonceHits.get(ip);
  if (!cur || now - cur.windowStart > 60_000) {
    isolateNonceHits.set(ip, { windowStart: now, count: 1 });
    return true;
  }
  if (cur.count >= 20) return false;
  cur.count += 1;
  return true;
}

function checkSkrRateLimit(request: Request): boolean {
  const ip = request.headers.get("cf-connecting-ip") || "local";
  const now = Date.now();
  const cur = isolateSkrHits.get(ip);
  if (!cur || now - cur.windowStart > 60_000) {
    isolateSkrHits.set(ip, { windowStart: now, count: 1 });
    return true;
  }
  if (cur.count >= 30) return false;
  cur.count += 1;
  return true;
}

function getCreditCap(env: NeonWorkerEnv): number {
  return Number.parseInt(env.DAILY_CREDIT_CAP || "20000", 10) || 20000;
}

function getRpcUrl(env: NeonWorkerEnv): string {
  return env.SOLANA_MAINNET_RPC_URL || "https://api.mainnet-beta.solana.com";
}

function getSigningSecret(env: NeonWorkerEnv): string {
  return env.SESSION_SIGNING_SECRET || "exit0-local-dev-secret";
}

function getDevAllowlist(env: NeonWorkerEnv): Set<string> {
  return new Set(
    (env.SGT_DEV_ALLOWLIST || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

async function loadTodayCredits(db: NeonSqlClient): Promise<number> {
  const res = await db.query<{ credits_used: number | string }>(
    "SELECT credits_used FROM credit_usage WHERE day_utc = $1",
    [todayUtc()],
  );
  return Math.round(asNum(res.rows[0]?.credits_used, 0) * 100) / 100;
}

async function flushCreditBuffer(db: NeonSqlClient, buf: NeonCreditBuffer): Promise<void> {
  const stmt = buf.flushStatement();
  if (stmt) {
    await db.query(stmt.query, stmt.params);
  }
}

async function hydrateRegistryForWallets(
  db: NeonSqlClient,
  wallets: ReadonlyArray<string>,
): Promise<ShieldRegistry["Service"]> {
  const registry = await Effect.runPromise(
    Effect.gen(function* () {
      return yield* ShieldRegistry;
    }).pipe(Effect.provide(ShieldRegistry.layer)),
  );
  if (wallets.length === 0) return registry;

  const placeholders = wallets.map((_, idx) => `$${idx + 1}`).join(", ");
  const res = await db.query<{
    wallet: string;
    mint: string;
    epoch: number | string;
    state_json: string;
    session_uncertain: number | string;
  }>(
    `SELECT DISTINCT ON (wallet, mint) wallet, mint, epoch, state_json, session_uncertain
     FROM shield_positions
     WHERE wallet IN (${placeholders})
     ORDER BY wallet, mint, epoch DESC`,
    wallets,
  );

  for (const row of res.rows) {
    const parsed: unknown = migrateLegacyShieldRow(JSON.parse(row.state_json));
    const validShield: Shield = await Effect.runPromise(decodeState(parsed));
    await Effect.runPromise(
      registry.hydrate(
        row.wallet,
        row.mint,
        asInt(row.epoch, 1),
        validShield,
        asInt(row.session_uncertain, 0) === 1,
      ),
    );
  }
  return registry;
}

function persistPositionStatement(snapshot: PositionEpochSnapshot): SqlStatement {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    query: `INSERT INTO shield_positions (wallet, mint, epoch, state_json, session_uncertain, quote_expires_at, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (wallet, mint, epoch) DO UPDATE SET
              state_json = EXCLUDED.state_json,
              session_uncertain = EXCLUDED.session_uncertain,
              quote_expires_at = EXCLUDED.quote_expires_at,
              updated_at = EXCLUDED.updated_at`,
    params: [
      snapshot.wallet,
      snapshot.mint,
      snapshot.epoch,
      JSON.stringify(snapshot.shield),
      snapshot.sessionUncertain ? 1 : 0,
      snapshot.shield.quoteExpiresAt,
      nowSec,
    ],
  };
}

async function dispatchPushAlertNeon(
  db: NeonSqlClient,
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
  const res = await db.query<{ push_token: string | null }>(
    "SELECT push_token FROM watched_wallets WHERE wallet = $1",
    [baseWallet],
  );
  const token = res.rows[0]?.push_token?.trim();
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
    // Best-effort push delivery
  }
}

async function getWalletModeNeon(
  db: NeonSqlClient,
  wallet: string,
): Promise<{ readonly portfolioMode: PortfolioMode; readonly shadowWallet: string | null }> {
  const res = await db.query<{ portfolio_mode: string | null; shadow_wallet: string | null }>(
    "SELECT portfolio_mode, shadow_wallet FROM watched_wallets WHERE wallet = $1",
    [wallet],
  );
  const raw = res.rows[0]?.portfolio_mode;
  const portfolioMode: PortfolioMode =
    raw === "synthetic" || raw === "shadow" ? raw : "live";
  return { portfolioMode, shadowWallet: res.rows[0]?.shadow_wallet ?? null };
}

async function rebuildWalletSummaryNeon(
  db: NeonSqlClient,
  wallet: string,
  preloadedRegistry?: ShieldRegistry["Service"],
): Promise<{
  readonly status: "GREEN" | "AMBER" | "RED" | "EJECTING" | "EJECTED";
  readonly alarm: AlarmState;
  readonly pnl24hUsd: string;
  readonly totalValueUsd: number;
  readonly riskiestSymbol: string;
  readonly riskiestRawSymbol: string | null;
  readonly riskiestMint: string | null;
  readonly riskiestStatus: Shield["status"];
  readonly riskiestIsDrill: boolean;
  readonly riskiestIsSimulated: boolean;
  readonly riskiestSimMode: "synthetic" | "shadow" | null;
  readonly riskiestDetail: string;
  readonly updatedLabel: string;
  readonly updatedAt: number;
  readonly attribution: string;
  readonly disclaimer: string;
}> {
  const { portfolioMode } = await getWalletModeNeon(db, wallet);
  const isSim = portfolioMode !== "live";
  const activeKey = isSim ? `sim:${wallet}` : wallet;
  const simTag = portfolioMode === "synthetic" ? "[SYNTH]" : portfolioMode === "shadow" ? "[SHADOW]" : "";

  const registry =
    preloadedRegistry ??
    (await hydrateRegistryForWallets(db, isSim ? [activeKey] : [activeKey, `drill:${wallet}`]));
  const realPositions = await Effect.runPromise(registry.listForWallet(activeKey));
  const drillPositions = isSim ? [] : await Effect.runPromise(registry.listForWallet(`drill:${wallet}`));
  const activeDrill = drillPositions.find((p) => p.shield.status !== "Ejected");
  const combined = activeDrill ? [...realPositions, activeDrill] : realPositions;

  const holdingsRes = await db.query<{
    mint: string;
    symbol: string;
    value_usd: number | string;
    price_change_24h: number | string;
    tel_symbol: string | null;
    reasons_json: string | null;
  }>(
    `SELECT h.mint, h.symbol, h.value_usd, h.price_change_24h,
            t.symbol AS tel_symbol, t.reasons_json
     FROM wallet_holdings h
     LEFT JOIN token_telemetry t ON t.mint = h.mint
     WHERE h.wallet = $1`,
    [activeKey],
  );

  const holdingMap = new Map(holdingsRes.rows.map((h) => [h.mint, h]));
  let totalValueUsd = 0;
  let delta24hUsd = 0;
  for (const h of holdingsRes.rows) {
    const val = asNum(h.value_usd, 0);
    const pct = asNum(h.price_change_24h, 0) / 100;
    totalValueUsd += val;
    if (pct > -0.99) {
      delta24hUsd += val - val / (1 + pct);
    }
  }

  let worstStatus: Shield["status"] = "Green";
  let worstAlarm: AlarmState = "Silent";
  let worstRank = 0;
  let riskiestSymbol = isSim ? `${simTag} Portfolio` : "SOL";
  let riskiestRawSymbol: string | null = null;
  let riskiestMint: string | null = null;
  let riskiestIsDrill = false;
  let riskiestIsSimulated = isSim;
  let riskiestSimMode: "synthetic" | "shadow" | null = isSim ? portfolioMode : null;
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
      const baseSym = h?.symbol ?? h?.tel_symbol ?? pos.mint.slice(0, 6);
      riskiestRawSymbol = isDrillPos ? (h?.tel_symbol ?? h?.symbol ?? "BONK") : baseSym;
      riskiestSymbol = isDrillPos
        ? `[DRILL] ${riskiestRawSymbol}`
        : isSim
          ? `${simTag} ${baseSym}`
          : baseSym;
      riskiestMint = pos.mint;
      riskiestIsDrill = isDrillPos;
      riskiestIsSimulated = isDrillPos || isSim;
      riskiestSimMode = isDrillPos ? null : isSim ? portfolioMode : null;
      const reasons = h?.reasons_json ? (JSON.parse(h.reasons_json) as string[]) : [];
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
    riskiestRawSymbol,
    riskiestMint,
    riskiestStatus: worstStatus,
    riskiestIsDrill,
    riskiestIsSimulated,
    riskiestSimMode,
    riskiestDetail,
    updatedLabel: ATTRIBUTION,
    updatedAt: nowSec,
    attribution: ATTRIBUTION,
    disclaimer: RISK_DISCLAIMER,
  };

  await db.query(
    `INSERT INTO watched_wallets (wallet, summary_json, updated_at)
     VALUES ($1, $2, $3)
     ON CONFLICT (wallet) DO UPDATE SET
       summary_json = EXCLUDED.summary_json,
       updated_at = EXCLUDED.updated_at`,
    [wallet, JSON.stringify(summary), nowSec],
  );
  return summary;
}

async function buildPositionsPayloadNeon(
  db: NeonSqlClient,
  env: NeonWorkerEnv,
  ctx: WaitUntilContext | null,
  auth: SessionRecord,
  wallet: string,
  opts?: { readonly touchForeground?: boolean; readonly forceSummary?: boolean },
) {
  const nowMs = Date.now();
  const [walletRes, sweepRes] = await db.transaction([
    {
      query:
        "SELECT portfolio_mode, shadow_wallet, active_foreground_until, summary_json FROM watched_wallets WHERE wallet = $1",
      params: [wallet],
    },
    {
      query: "SELECT last_rest_sweep_at FROM sweep_state WHERE id = 1",
      params: [],
    },
  ]);

  const walletRow = walletRes?.rows[0] as
    | {
        portfolio_mode: string | null;
        shadow_wallet: string | null;
        active_foreground_until: number | string;
        summary_json: string | null;
      }
    | undefined;
  const lastRestSweepAt = asInt(sweepRes?.rows[0]?.last_rest_sweep_at, 0);

  const rawMode = walletRow?.portfolio_mode;
  const portfolioMode: PortfolioMode =
    rawMode === "synthetic" || rawMode === "shadow" ? rawMode : "live";
  const shadowWallet = walletRow?.shadow_wallet ?? null;

  if (opts?.touchForeground) {
    if (asInt(walletRow?.active_foreground_until, 0) < nowMs + 75_000) {
      await db.query("UPDATE watched_wallets SET active_foreground_until = $1 WHERE wallet = $2", [
        nowMs + FOREGROUND_IDLE_MS,
        wallet,
      ]);
    }
    // Foreground-driven 30s live sweep (zero 1-min cron needed, preserves Neon Free CU-hrs!)
    if (ctx && env.COINGECKO_API_KEY && nowMs - lastRestSweepAt >= FOREGROUND_SWEEP_INTERVAL_MS) {
      ctx.waitUntil(runNeonRestSweep(db, env, nowMs).catch(() => undefined));
    }
  }

  const isSimMode = portfolioMode !== "live";
  const activeKey = isSimMode ? `sim:${wallet}` : wallet;

  const [holdingsRes, registry] = await Promise.all([
    db.query<{
      mint: string;
      symbol: string;
      name: string;
      decimals: number | string;
      balance_raw: string;
      balance_ui: number | string;
      value_usd: number | string;
      price_change_24h: number | string;
      is_exempt: number | string;
      image_url: string | null;
      pool_address: string | null;
      reserve_usd: number | string | null;
      reasons_json: string | null;
      mint_audit_json: string | null;
    }>(
      `SELECT h.mint, h.symbol, h.name, h.decimals, h.balance_raw, h.balance_ui,
              h.value_usd, h.price_change_24h, h.is_exempt,
              t.image_url, t.pool_address, t.reserve_usd, t.reasons_json, t.mint_audit_json
       FROM wallet_holdings h
       LEFT JOIN token_telemetry t ON t.mint = h.mint
       WHERE h.wallet = $1
       ORDER BY h.value_usd DESC`,
      [activeKey],
    ),
    hydrateRegistryForWallets(db, isSimMode ? [activeKey] : [activeKey, `drill:${wallet}`]),
  ]);

  const nonExemptHoldings = holdingsRes.rows.filter((h) => asInt(h.is_exempt) === 0);
  const safeHarbors = holdingsRes.rows
    .filter((h) => asInt(h.is_exempt) === 1)
    .map((h) => ({
      mint: h.mint,
      symbol: h.symbol,
      name: h.name,
      balance_ui: asNum(h.balance_ui),
      value_usd: asNum(h.value_usd),
      image_url: h.image_url,
    }));

  const positions = [];
  for (const h of nonExemptHoldings) {
    const snap = await Effect.runPromise(registry.get(activeKey, h.mint));
    positions.push({
      wallet: activeKey,
      mint: h.mint,
      symbol: h.symbol,
      name: h.name,
      imageUrl: h.image_url ?? null,
      decimals: asInt(h.decimals, 6),
      balanceRaw: h.balance_raw,
      balanceUi: asNum(h.balance_ui),
      valueUsd: asNum(h.value_usd),
      priceChange24h: asNum(h.price_change_24h),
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
      reserveUsd: asNum(h.reserve_usd, 0),
      reasons: h.reasons_json ? (JSON.parse(h.reasons_json) as string[]) : [],
      token2022Flags: h.mint_audit_json
        ? (JSON.parse(h.mint_audit_json) as MintSecurityAudit).flags
        : [],
      isDrill: false,
      isSimulated: isSimMode,
      simMode: isSimMode ? portfolioMode : undefined,
    });
  }

  const drillList = isSimMode
    ? []
    : await Effect.runPromise(registry.listForWallet(`drill:${wallet}`));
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
      : await rebuildWalletSummaryNeon(db, wallet, registry);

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

async function getMonitorableMintsNeon(db: NeonSqlClient, nowMs: number): Promise<string[]> {
  const res = await db.query<{ mint: string }>(
    `SELECT DISTINCT mint FROM wallet_holdings
     WHERE is_exempt = 0
       AND balance_ui > 0
       AND (
         wallet IN (SELECT wallet FROM watched_wallets WHERE COALESCE(portfolio_mode, 'live') = 'live')
         OR wallet IN (SELECT 'sim:' || wallet FROM watched_wallets WHERE COALESCE(portfolio_mode, 'live') != 'live' AND active_foreground_until > $1)
       )`,
    [nowMs],
  );
  return res.rows.map((r) => r.mint);
}

/**
 * Lightweight 30s REST price/velocity sweep (called by foreground /positions or 15m Cron).
 * Uses an atomic lock lease so concurrent foreground polls never double-spend CoinGecko credits.
 */
export async function runNeonRestSweep(
  db: NeonSqlClient,
  env: NeonWorkerEnv,
  nowMs = Date.now(),
): Promise<{ readonly sweptMints: number; readonly creditsSpent: number }> {
  const apiKey = env.COINGECKO_API_KEY;
  if (!apiKey) return { sweptMints: 0, creditsSpent: 0 };

  const ownerId = `rest-${nowMs}-${Math.random().toString(36).slice(2, 8)}`;
  const lockRes = await db.query<{ owner_id: string }>(
    `INSERT INTO worker_locks (lock_name, owner_id, expires_at, updated_at)
     VALUES ('rest_sweep', $1, $2, $3)
     ON CONFLICT (lock_name) DO UPDATE SET
       owner_id = EXCLUDED.owner_id,
       expires_at = EXCLUDED.expires_at,
       updated_at = EXCLUDED.updated_at
     WHERE worker_locks.expires_at <= $3
     RETURNING owner_id`,
    [ownerId, nowMs + 25_000, nowMs],
  );
  if (lockRes.rows[0]?.owner_id !== ownerId) {
    return { sweptMints: 0, creditsSpent: 0 };
  }

  const mints = await getMonitorableMintsNeon(db, nowMs);
  const nowSec = Math.floor(nowMs / 1000);
  if (mints.length === 0) {
    await db.query("UPDATE sweep_state SET last_rest_sweep_at = $1, updated_at = $2 WHERE id = 1", [
      nowMs,
      nowSec,
    ]);
    return { sweptMints: 0, creditsSpent: 0 };
  }

  const cap = getCreditCap(env);
  const creditBuf = new NeonCreditBuffer(await loadTodayCredits(db));
  const prices = await fetchSimpleTokenPrices(apiKey, creditBuf.sqlLike, cap, mints);

  const placeholders = mints.map((_, i) => `$${i + 1}`).join(", ");
  const [telRes, holdersRes] = await db.transaction([
    {
      query: `SELECT mint, symbol, pool_address, coingecko_coin_id, gt_score, gt_score_creation,
                     reserve_usd, price_samples_json, holder_dd_pct, holder_peak_count,
                     frozen_sybil, mint_audit_json, clean_ticks
              FROM token_telemetry
              WHERE mint IN (${placeholders})`,
      params: mints,
    },
    {
      query: `SELECT wallet, mint FROM wallet_holdings
              WHERE mint IN (${placeholders})
                AND balance_ui > 0
                AND (
                  wallet IN (SELECT wallet FROM watched_wallets WHERE COALESCE(portfolio_mode, 'live') = 'live')
                  OR wallet IN (SELECT 'sim:' || wallet FROM watched_wallets WHERE COALESCE(portfolio_mode, 'live') != 'live' AND active_foreground_until > $${mints.length + 1})
                )`,
      params: [...mints, nowMs],
    },
  ]);

  const telMap = new Map(
    (telRes?.rows ?? []).map((r) => [String(r.mint), r as Record<string, unknown>]),
  );
  const walletsByMint = new Map<string, string[]>();
  const touchedWallets = new Set<string>();
  for (const row of holdersRes?.rows ?? []) {
    const w = String(row.wallet);
    const m = String(row.mint);
    const arr = walletsByMint.get(m) ?? [];
    arr.push(w);
    walletsByMint.set(m, arr);
    touchedWallets.add(w);
  }

  const registry = await hydrateRegistryForWallets(db, Array.from(touchedWallets));
  const monitor = authenticateMonitor();
  const batchStmts: SqlStatement[] = [];
  const pushes: Array<() => Promise<void>> = [];

  for (const mint of mints) {
    const p = prices.get(mint);
    if (!p) continue;
    const ex = telMap.get(mint);
    const primaryResNow = asNum(ex?.reserve_usd, 0) || p.totalReserveUsd;
    const rolling = updateRollingWindowSamples(
      parseRollingSamples(typeof ex?.price_samples_json === "string" ? ex.price_samples_json : null),
      nowSec,
      p.priceUsd,
      primaryResNow,
      p.totalReserveUsd,
    );
    const audit =
      typeof ex?.mint_audit_json === "string"
        ? (JSON.parse(ex.mint_audit_json) as MintSecurityAudit)
        : null;

    const evalRes = evaluateThreat({
      mint,
      mintAudit: audit,
      coingeckoCoinId: typeof ex?.coingecko_coin_id === "string" ? ex.coingecko_coin_id : null,
      gtScore: asNullableNum(ex?.gt_score),
      gtScoreCreation: asNullableNum(ex?.gt_score_creation),
      primaryPoolReserveUsd: primaryResNow,
      peakPrimaryReserve15mUsd: rolling.peakPrimaryReserve15mUsd,
      totalReserveUsd: p.totalReserveUsd,
      peakTotalReserve15mUsd: rolling.peakTotalReserve15mUsd,
      priceUsd: p.priceUsd,
      peakPrice5mUsd: rolling.peakPrice5mUsd,
      peakPrice15mUsd: rolling.peakPrice15mUsd,
      priceChange24hPct: p.h24PriceChangePct,
      h24VolumeUsd: p.h24VolumeUsd,
      holderDrawdownPct: asNullableNum(ex?.holder_dd_pct),
      holderPeakCount: asNullableNum(ex?.holder_peak_count),
      frozenSybilHolders: asInt(ex?.frozen_sybil, 0) === 1,
    });

    const nextCleanTicks = evalRes.severity === "Green" ? asInt(ex?.clean_ticks, 0) + 1 : 0;
    batchStmts.push({
      query: `UPDATE token_telemetry
              SET price_usd = $1, peak_price_15m = $2, peak_reserve_15m = $3,
                  total_reserve_usd = $4, peak_total_reserve_15m = $5, price_samples_json = $6,
                  price_change_24h = $7, h24_volume_usd = $8, clean_ticks = $9,
                  reasons_json = $10, updated_at = $11
              WHERE mint = $12`,
      params: [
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
      ],
    });

    const symbol = typeof ex?.symbol === "string" ? ex.symbol : mint.slice(0, 6);
    for (const wallet of walletsByMint.get(mint) ?? []) {
      if (evalRes.severity === "Red" && evalRes.trigger !== "NoTrigger") {
        const next = await Effect.runPromise(
          registry
            .send(wallet, mint, { type: "escalateRed", trigger: evalRes.trigger, now: nowSec }, monitor)
            .pipe(Effect.option),
        );
        if (next._tag === "Some") {
          batchStmts.push(persistPositionStatement(next.value));
          pushes.push(() =>
            dispatchPushAlertNeon(db, wallet, {
              mint,
              symbol,
              status: next.value.shield.status,
              alarm: next.value.shield.alarm,
              reason: evalRes.reasons[0] ?? `Critical ${evalRes.trigger} detected — tap to Slide-to-Eject`,
            }),
          );
        }
      } else if (evalRes.severity === "Amber" && evalRes.trigger !== "NoTrigger") {
        const next = await Effect.runPromise(
          registry
            .send(wallet, mint, { type: "warn", trigger: evalRes.trigger, now: nowSec }, monitor)
            .pipe(Effect.option),
        );
        if (next._tag === "Some") {
          batchStmts.push(persistPositionStatement(next.value));
          pushes.push(() =>
            dispatchPushAlertNeon(db, wallet, {
              mint,
              symbol,
              status: next.value.shield.status,
              alarm: next.value.shield.alarm,
              reason: evalRes.reasons[0] ?? `Warning ${evalRes.trigger} detected`,
            }),
          );
        }
      } else if (nextCleanTicks >= 3 && !evalRes.persistentRed && !wallet.startsWith("sim:")) {
        const next = await Effect.runPromise(
          registry.send(wallet, mint, { type: "recover", now: nowSec }, monitor).pipe(Effect.option),
        );
        if (next._tag === "Some") {
          batchStmts.push(persistPositionStatement(next.value));
        }
      }
    }
  }

  batchStmts.push({
    query: "UPDATE sweep_state SET last_rest_sweep_at = $1, updated_at = $2 WHERE id = 1",
    params: [nowMs, nowSec],
  });
  const creditStmt = creditBuf.flushStatement();
  if (creditStmt) batchStmts.push(creditStmt);

  await db.transaction(batchStmts);
  await Promise.all(pushes.map((fn) => fn()));

  const baseWallets = new Set(Array.from(touchedWallets).map((w) => w.replace(/^sim:/, "")));
  for (const w of baseWallets) {
    await rebuildWalletSummaryNeon(db, w, registry);
  }

  return { sweptMints: mints.length, creditsSpent: creditBuf.spentDelta };
}

/**
 * 15-minute Cloudflare Cron handler:
 *  - Serialized via atomic `worker_locks` lease
 *  - Runs REST price/velocity sweep + RPC Token-2022 audit + Stage 1 15m holders_chart check
 *  - Reconciles inflight ejects and expires stale quotes
 *  - Fits cleanly under Neon Free 100 CU-hrs/mo (~60 CU-hrs/mo baseline)
 */
export async function runNeonCronTick(
  db: NeonSqlClient,
  env: NeonWorkerEnv,
): Promise<{
  readonly locked: boolean;
  readonly sweptMints: number;
  readonly tickCount: number;
  readonly creditsSpent: number;
}> {
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const ownerId = `cron-${nowMs}-${Math.random().toString(36).slice(2, 8)}`;

  const lockRes = await db.query<{ owner_id: string }>(
    `INSERT INTO worker_locks (lock_name, owner_id, expires_at, updated_at)
     VALUES ('cron_15m', $1, $2, $3)
     ON CONFLICT (lock_name) DO UPDATE SET
       owner_id = EXCLUDED.owner_id,
       expires_at = EXCLUDED.expires_at,
       updated_at = EXCLUDED.updated_at
     WHERE worker_locks.expires_at <= $3
     RETURNING owner_id`,
    [ownerId, nowMs + CRON_LOCK_TTL_MS, nowMs],
  );
  if (lockRes.rows[0]?.owner_id !== ownerId) {
    return { locked: false, sweptMints: 0, tickCount: 0, creditsSpent: 0 };
  }

  let totalCredits = 0;
  let sweptMints = 0;
  try {
    // 1. Run REST price/velocity sweep
    const rest = await runNeonRestSweep(db, env, nowMs);
    sweptMints = rest.sweptMints;
    totalCredits += rest.creditsSpent;

    // 2. Run RPC mint audit + multi-pool + Stage 1 holders_chart check on monitored mints
    const mints = await getMonitorableMintsNeon(db, nowMs);
    const apiKey = env.COINGECKO_API_KEY;
    const rpcUrl = getRpcUrl(env);
    const cap = getCreditCap(env);

    if (mints.length > 0) {
      const creditBuf = new NeonCreditBuffer(await loadTodayCredits(db));
      const [audits, multi] = await Promise.all([
        inspectMintsBatch(rpcUrl, mints).catch(() => new Map()),
        apiKey
          ? fetchTokensMulti(apiKey, creditBuf.sqlLike, cap, mints).catch(() => new Map())
          : Promise.resolve(new Map()),
      ]);

      const placeholders = mints.map((_, i) => `$${i + 1}`).join(", ");
      const telRes = await db.query<{
        mint: string;
        snapshot_hash: string | null;
        coingecko_coin_id: string | null;
        gt_score: number | string | null;
        gt_score_creation: number | string | null;
        price_samples_json: string | null;
        holders_checked_at: number | string;
      }>(
        `SELECT mint, snapshot_hash, coingecko_coin_id, gt_score, gt_score_creation,
                price_samples_json, holders_checked_at
         FROM token_telemetry WHERE mint IN (${placeholders})`,
        mints,
      );
      const telMap = new Map(telRes.rows.map((r) => [r.mint, r]));
      const stmts: SqlStatement[] = [];
      const holdersOrderedMints = [...mints].sort(
        (a, b) => asInt(telMap.get(a)?.holders_checked_at, 0) - asInt(telMap.get(b)?.holders_checked_at, 0),
      );
      const holdersBudgetMints = new Set(holdersOrderedMints.slice(0, 5));
      const escalatedMints: Array<{
        readonly mint: string;
        readonly severity: "Amber" | "Red";
        readonly trigger: ReturnType<typeof evaluateThreat>["trigger"];
        readonly reason: string;
      }> = [];

      for (const mint of mints) {
        const prev = telMap.get(mint);
        const audit = audits.get(mint);
        const m = multi.get(mint);
        const prevSnapshotHash = prev?.snapshot_hash ?? null;

        if (audit) {
          stmts.push({
            query: `UPDATE token_telemetry
                    SET mint_audit_json = $1, snapshot_hash = $2, updated_at = $3
                    WHERE mint = $4`,
            params: [JSON.stringify(audit), audit.snapshotHash, nowSec, mint],
          });
        }

        let holderDdPct: number | null = null;
        let holderPeakCount: number | null = null;
        let confirmedSybil = false;
        let rollingPeakPrimary = m?.primaryPoolReserveUsd ?? 0;
        let rollingPeakTotal = m?.totalReserveUsd ?? 0;
        let rollingPeak5m = m?.priceUsd ?? 0;
        let rollingPeak15m = m?.priceUsd ?? 0;

        if (m) {
          const rolling = updateRollingWindowSamples(
            parseRollingSamples(prev?.price_samples_json),
            nowSec,
            m.priceUsd,
            m.primaryPoolReserveUsd,
            m.totalReserveUsd,
          );
          rollingPeakPrimary = rolling.peakPrimaryReserve15mUsd;
          rollingPeakTotal = rolling.peakTotalReserve15mUsd;
          rollingPeak5m = rolling.peakPrice5mUsd;
          rollingPeak15m = rolling.peakPrice15mUsd;
          stmts.push({
            query: `UPDATE token_telemetry
                    SET pool_address = COALESCE($1, pool_address),
                        reserve_usd = $2,
                        peak_reserve_15m = $3,
                        total_reserve_usd = $4,
                        peak_total_reserve_15m = $5,
                        price_samples_json = $6,
                        h24_volume_usd = $7,
                        coingecko_coin_id = COALESCE($8, coingecko_coin_id),
                        updated_at = $9
                    WHERE mint = $10`,
            params: [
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
            ],
          });

          // Stage 1 holders_chart check (oldest-first, max 5 mints per cron tick)
          const staleHolders = nowSec - asInt(prev?.holders_checked_at, 0) >= 900;
          if (apiKey && staleHolders && holdersBudgetMints.has(mint)) {
            const series = await fetchTokenHoldersChart(
              apiKey,
              creditBuf.sqlLike,
              cap,
              mint,
              "7",
            ).catch(() => []);
            const hStats = analyzeHoldersSeries(series);
            holderDdPct = hStats.holderDrawdownPct;
            holderPeakCount = hStats.peakHolders;
            const cre = asNullableNum(prev?.gt_score_creation);
            const isFresh = cre === null || cre < 50;
            const looksFrozen =
              isFresh &&
              hStats.frozenDelta4 !== null &&
              hStats.frozenDelta4 <= 2 &&
              (hStats.currentHolders ?? 0) >= 500 &&
              m.h24VolumeUsd >= 100_000;
            if (looksFrozen) {
              const trades = await fetchTokenTrades(
                apiKey,
                creditBuf.sqlLike,
                cap,
                mint,
                1500,
              ).catch(() => []);
              const tape = analyzeTradeTapeBotSignals(trades.map((t) => t.volumeInUsd));
              confirmedSybil = tape.tradeCount >= 50 && (tape.dustPct >= 85 || tape.clipBot);
            }
            stmts.push({
              query: `UPDATE token_telemetry
                      SET holder_dd_pct = $1, holder_peak_count = $2, frozen_sybil = $3, holders_checked_at = $4
                      WHERE mint = $5`,
              params: [
                hStats.holderDrawdownPct,
                hStats.peakHolders,
                confirmedSybil ? 1 : 0,
                nowSec,
                mint,
              ],
            });
          }
        }

        // Immediately evaluate live Token-2022 mutations or Stage 1 findings without waiting 15m
        const auditMutated = Boolean(prevSnapshotHash && audit && prevSnapshotHash !== audit.snapshotHash);
        if (auditMutated || confirmedSybil || (holderDdPct !== null && holderDdPct <= -20)) {
          const step2Eval = evaluateThreat({
            mint,
            mintAudit: audit ?? null,
            previousSnapshotHash: prevSnapshotHash,
            coingeckoCoinId: m?.coingeckoCoinId ?? prev?.coingecko_coin_id ?? null,
            gtScore: asNullableNum(prev?.gt_score),
            gtScoreCreation: asNullableNum(prev?.gt_score_creation),
            primaryPoolReserveUsd: m?.primaryPoolReserveUsd ?? 0,
            peakPrimaryReserve15mUsd: rollingPeakPrimary,
            totalReserveUsd: m?.totalReserveUsd ?? 0,
            peakTotalReserve15mUsd: rollingPeakTotal,
            priceUsd: m?.priceUsd ?? 0,
            peakPrice5mUsd: rollingPeak5m,
            peakPrice15mUsd: rollingPeak15m,
            priceChangeM5Pct: m?.priceChangeM5 ?? 0,
            priceChangeM15Pct: m?.priceChangeM15 ?? 0,
            priceChange24hPct: m?.priceChangeH24 ?? 0,
            h24VolumeUsd: m?.h24VolumeUsd ?? 0,
            holderDrawdownPct: holderDdPct,
            holderPeakCount,
            frozenSybilHolders: confirmedSybil,
          });
          if (
            (step2Eval.severity === "Red" || step2Eval.severity === "Amber") &&
            step2Eval.trigger !== "NoTrigger"
          ) {
            stmts.push({
              query: "UPDATE token_telemetry SET reasons_json = $1, clean_ticks = 0, updated_at = $2 WHERE mint = $3",
              params: [JSON.stringify(step2Eval.reasons), nowSec, mint],
            });
            escalatedMints.push({
              mint,
              severity: step2Eval.severity,
              trigger: step2Eval.trigger,
              reason: step2Eval.reasons[0] ?? `Critical ${step2Eval.trigger} detected`,
            });
          }
        }
      }

      const creditStmt = creditBuf.flushStatement();
      if (creditStmt) stmts.push(creditStmt);
      if (stmts.length > 0) await db.transaction(stmts);
      totalCredits += creditBuf.spentDelta;

      if (escalatedMints.length > 0) {
        const escPlaceholders = escalatedMints.map((_, i) => `$${i + 1}`).join(", ");
        const holdersRes = await db.query<{ wallet: string; mint: string; symbol: string }>(
          `SELECT wallet, mint, symbol FROM wallet_holdings
           WHERE is_exempt = 0 AND balance_ui > 0 AND mint IN (${escPlaceholders})`,
          escalatedMints.map((e) => e.mint),
        );
        const escWallets = Array.from(new Set(holdersRes.rows.map((r) => r.wallet)));
        if (escWallets.length > 0) {
          const escRegistry = await hydrateRegistryForWallets(db, escWallets);
          const monitor = authenticateMonitor();
          const escByMint = new Map(escalatedMints.map((e) => [e.mint, e]));
          const escStmts: SqlStatement[] = [];
          const escPushes: Array<() => Promise<void>> = [];
          for (const row of holdersRes.rows) {
            const ev = escByMint.get(row.mint);
            if (!ev) continue;
            const action =
              ev.severity === "Red"
                ? ({ type: "escalateRed", trigger: ev.trigger, now: nowSec } as const)
                : ({ type: "warn", trigger: ev.trigger, now: nowSec } as const);
            const next = await Effect.runPromise(
              escRegistry.send(row.wallet, row.mint, action, monitor).pipe(Effect.option),
            );
            if (next._tag === "Some") {
              escStmts.push(persistPositionStatement(next.value));
              escPushes.push(() =>
                dispatchPushAlertNeon(db, row.wallet, {
                  mint: row.mint,
                  symbol: row.symbol || row.mint.slice(0, 6),
                  status: next.value.shield.status,
                  alarm: next.value.shield.alarm,
                  reason: ev.reason,
                }),
              );
            }
          }
          if (escStmts.length > 0) await db.transaction(escStmts);
          await Promise.all(escPushes.map((fn) => fn()));
          for (const w of new Set(escWallets.map((x) => x.replace(/^sim:/, "")))) {
            await rebuildWalletSummaryNeon(db, w, escRegistry);
          }
        }
      }
    }

    // 3. Reconcile inflight mainnet ejects + expire stale quotes
    const [inflightRes, staleQuotesRes] = await db.transaction([
      {
        query: `SELECT wallet, mint, epoch, signature, prior_raw_balance, last_valid_block_height, quote_expires_at
                FROM eject_inflight WHERE is_drill = 0`,
        params: [],
      },
      {
        query: `SELECT DISTINCT wallet, mint FROM shield_positions
                WHERE quote_expires_at > 0 AND quote_expires_at <= $1
                  AND state_json LIKE '%"status":"Ejecting"%'`,
        params: [nowSec],
      },
    ]);

    const reconcileWallets = new Set<string>();
    for (const r of inflightRes?.rows ?? []) reconcileWallets.add(String(r.wallet));
    for (const r of staleQuotesRes?.rows ?? []) reconcileWallets.add(String(r.wallet));

    if (reconcileWallets.size > 0) {
      const registry = await hydrateRegistryForWallets(db, Array.from(reconcileWallets));
      const system = authenticateSystem();
      const recStmts: SqlStatement[] = [];

      for (const row of inflightRes?.rows ?? []) {
        const w = String(row.wallet);
        const m = String(row.mint);
        const sig = typeof row.signature === "string" ? row.signature : null;
        const lvbh = asInt(row.last_valid_block_height, 0);
        const qExp = asInt(row.quote_expires_at, 0);
        let outcome: "confirmed" | "aborted" | "pending" = "pending";
        try {
          if (sig) {
            const check = await checkSignatureOnce(rpcUrl, sig, lvbh);
            if (check.state === "confirmed") outcome = "confirmed";
            else if (check.state === "failed" || check.state === "expired") outcome = "aborted";
          } else {
            const snap = await Effect.runPromise(registry.get(w, m));
            if (snap.sessionUncertain) {
              outcome = await reconcileUncertainEject(
                rpcUrl,
                w,
                m,
                BigInt(String(row.prior_raw_balance || "0")),
                lvbh,
              );
            } else if (qExp > 0 && nowSec >= qExp) {
              outcome = "aborted";
            }
          }
        } catch {
          if (qExp > 0 && nowSec >= qExp + 30) outcome = "aborted";
        }
        if (outcome === "confirmed" || outcome === "aborted") {
          const ev =
            outcome === "confirmed"
              ? ({ type: "confirmEject", now: nowSec } as const)
              : ({ type: "abortEject", now: nowSec } as const);
          const next = await Effect.runPromise(
            registry.send(w, m, ev, system).pipe(Effect.option),
          );
          if (next._tag === "Some") recStmts.push(persistPositionStatement(next.value));
          recStmts.push({
            query: "DELETE FROM eject_inflight WHERE wallet = $1 AND mint = $2",
            params: [w, m],
          });
        }
      }

      for (const row of staleQuotesRes?.rows ?? []) {
        const w = String(row.wallet);
        const m = String(row.mint);
        const next = await Effect.runPromise(
          registry.send(w, m, { type: "abortEject", now: nowSec }, system).pipe(Effect.option),
        );
        if (next._tag === "Some") recStmts.push(persistPositionStatement(next.value));
        recStmts.push({
          query:
            "UPDATE shield_positions SET quote_expires_at = 0 WHERE wallet = $1 AND mint = $2 AND quote_expires_at <= $3",
          params: [w, m, nowSec],
        });
      }

      if (recStmts.length > 0) await db.transaction(recStmts);
    }

    // 4. Bump sweep_state tick_count & release lock
    const tickRes = await db.transaction([
      {
        query: `UPDATE sweep_state
                SET last_rpc_sweep_at = $1, tick_count = tick_count + 1, updated_at = $2
                WHERE id = 1
                RETURNING tick_count`,
        params: [nowMs, nowSec],
      },
      {
        query: "DELETE FROM worker_locks WHERE lock_name = 'cron_15m' AND owner_id = $1",
        params: [ownerId],
      },
    ]);
    const tickCount = asInt(tickRes[0]?.rows[0]?.tick_count, 0);
    return { locked: true, sweptMints, tickCount, creditsSpent: totalCredits };
  } catch (err) {
    await db
      .query("DELETE FROM worker_locks WHERE lock_name = 'cron_15m' AND owner_id = $1", [ownerId])
      .catch(() => undefined);
    throw err;
  }
}

/**
 * Main stateless HTTP router backed by Neon Postgres 18.
 */
export async function handleNeonApiRequest(
  request: Request,
  env: NeonWorkerEnv,
  db: NeonSqlClient,
  ctx: WaitUntilContext | null,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method;
  const creditCap = getCreditCap(env);
  const rpcUrl = getRpcUrl(env);
  const signingSecret = getSigningSecret(env);

  const requireAuth = async (): Promise<SessionRecord | Response> => {
    const session = await authenticateRequestNeon(db, signingSecret, request);
    if (!session) {
      return jsonRes({ error: "Unauthorized — valid SIWS bearer token required" }, 401);
    }
    return session;
  };

  try {
    if (method === "GET" && path === "/health") {
      const nowMs = Date.now();
      const [pingRes, creditRes, sweepRes, fgRes, mintsRes] = await db.transaction([
        { query: "SELECT 1 AS ok", params: [] },
        { query: "SELECT credits_used FROM credit_usage WHERE day_utc = $1", params: [todayUtc()] },
        {
          query: "SELECT last_rest_sweep_at, last_rpc_sweep_at, tick_count FROM sweep_state WHERE id = 1",
          params: [],
        },
        {
          query: "SELECT COUNT(*) AS cnt FROM watched_wallets WHERE active_foreground_until > $1",
          params: [nowMs],
        },
        {
          query: `SELECT COUNT(DISTINCT mint) AS cnt FROM wallet_holdings
                  WHERE is_exempt = 0 AND balance_ui > 0
                    AND (
                      wallet IN (SELECT wallet FROM watched_wallets WHERE COALESCE(portfolio_mode, 'live') = 'live')
                      OR wallet IN (SELECT 'sim:' || wallet FROM watched_wallets WHERE COALESCE(portfolio_mode, 'live') != 'live' AND active_foreground_until > $1)
                    )`,
          params: [nowMs],
        },
      ]);
      const postgresReady = asInt(pingRes?.rows[0]?.ok, 0) === 1;
      const used = Math.round(asNum(creditRes?.rows[0]?.credits_used, 0) * 100) / 100;
      const sweepRow = sweepRes?.rows[0] as
        | {
            last_rest_sweep_at: number | string;
            last_rpc_sweep_at: number | string;
            tick_count: number | string;
          }
        | undefined;
      const usdcKeyBytes = getBase58Encoder().encode(SAFE_HARBOR_MINTS.Usdc);
      return jsonRes({
        ok: postgresReady,
        service: "exit0-api",
        runtime: "cloudflare-workers-neon",
        postgresReady,
        sqliteReady: postgresReady,
        publicApiOrigin: env.PUBLIC_API_ORIGIN,
        attribution: ATTRIBUTION,
        disclaimer: RISK_DISCLAIMER,
        safeHarborMints: SAFE_HARBOR_MINTS,
        exemptBluechipCount: EXEMPT_BLUECHIP_MINTS.size,
        creditBudget: { used, cap: creditCap },
        wsActive: false,
        activeForeground: asInt(fgRes?.rows[0]?.cnt, 0) > 0,
        monitorableMintCount: asInt(mintsRes?.rows[0]?.cnt, 0),
        cronSchedule: "*/15 * * * *",
        sweepState: {
          lastRestSweepAt: asInt(sweepRow?.last_rest_sweep_at, 0),
          lastRpcSweepAt: asInt(sweepRow?.last_rpc_sweep_at, 0),
          tickCount: asInt(sweepRow?.tick_count, 0),
        },
        modules: {
          shieldMachine: EXEMPT_BLUECHIP_MINTS.has(SAFE_HARBOR_MINTS.Usdc),
          effect: true,
          solanaKit: isAddress(SAFE_HARBOR_MINTS.Usdc) && usdcKeyBytes.length === 32,
          skrGenesisToken: typeof fetchWalletSgtMints === "function",
          skrDomain: typeof resolveSkrDomainForward === "function",
          walletStandardUtil: typeof verifyWalletAuth === "function",
        },
      });
    }

    if (method === "POST" && path === "/v1/auth/siws/nonce") {
      if (!checkNonceRateLimit(request)) {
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
      const payload = await issueSiwsNonceNeon(db, env.PUBLIC_API_ORIGIN);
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
      const peeked = await peekSiwsNonceNeon(db, body.nonce);
      if (!peeked) {
        return jsonRes({ error: "Invalid, expired, or already-used nonce" }, 401);
      }
      const valid = await verifyWalletAuth(peeked, {
        address: body.address,
        mode: body.mode,
        signature: body.signature,
        signedMessage: body.signedMessage,
      });
      if (!valid) {
        return jsonRes({ error: "Invalid wallet signature" }, 401);
      }
      // Atomically consume nonce only after signature verification succeeds (prevents replay & avoids premature burn)
      const consumed = await consumeSiwsNonceNeon(db, body.nonce);
      if (!consumed) {
        return jsonRes({ error: "Invalid, expired, or already-used nonce" }, 401);
      }

      let sgtMints: ReadonlyArray<string> = [];
      let sgtCheckDegraded = false;
      try {
        sgtMints = await fetchWalletSgtMints(rpcUrl, body.address);
      } catch (err) {
        // Degrade gracefully on transient RPC 429/outage instead of blocking wallet login
        sgtCheckDegraded = true;
        console.warn("SGT RPC check degraded:", err instanceof Error ? err.message : String(err));
      }

      const allowlisted = getDevAllowlist(env).has(body.address);
      const seekerVerified = sgtMints.length > 0 || allowlisted;
      const watchCap = seekerVerified ? 20 : 5;
      const { token, expiresAt } = await createSessionNeon(
        db,
        signingSecret,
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
        sgtCheckDegraded,
        watchCap,
        attribution: ATTRIBUTION,
      });
    }

    if (method === "POST" && path === "/v1/skr/resolve-domain") {
      if (!checkSkrRateLimit(request)) {
        return jsonRes({ error: "Rate limit exceeded (30 .skr lookups/min)" }, 429);
      }
      const body = (await request.json().catch(() => null)) as { domain?: string } | null;
      if (!body?.domain || typeof body.domain !== "string") {
        return jsonRes({ error: "Missing domain" }, 400);
      }
      let normalized: string;
      try {
        normalized = normalizeSkrDomainInput(body.domain);
      } catch (err) {
        return jsonRes({ error: err instanceof Error ? err.message : "Invalid .skr domain" }, 400);
      }

      const nowMs = Date.now();
      const missUntil = skrForwardMissCache.get(normalized);
      if (missUntil && missUntil > nowMs) {
        return jsonRes({ error: `${normalized} is not registered or expired` }, 404);
      }

      try {
        const resolved = await resolveSkrDomainForward(rpcUrl, normalized);
        if (!resolved) {
          skrForwardMissCache.set(normalized, nowMs + 60_000);
          return jsonRes({ error: `${normalized} is not registered or expired` }, 404);
        }
        return jsonRes({
          domain: resolved.domain,
          address: resolved.address,
          expiresAt: resolved.expiresAt,
        });
      } catch (err) {
        return jsonRes(
          {
            error: "Solana Mainnet RPC unavailable during .skr resolution",
            detail: err instanceof Error ? err.message : String(err),
          },
          503,
        );
      }
    }

    if (method === "POST" && path === "/v1/skr/resolve-address") {
      if (!checkSkrRateLimit(request)) {
        return jsonRes({ error: "Rate limit exceeded (30 .skr lookups/min)" }, 429);
      }
      const body = (await request.json().catch(() => null)) as { address?: string } | null;
      if (!body?.address || typeof body.address !== "string" || !isAddress(body.address)) {
        return jsonRes({ error: "Invalid Solana base58 address" }, 400);
      }
      const nowMs = Date.now();
      const cached = skrReverseCache.get(body.address);
      if (cached && cached.expiresAt > nowMs) {
        if (!cached.value) {
          return jsonRes({ error: "No .skr domain found for address" }, 404);
        }
        return jsonRes({
          address: body.address,
          domain: cached.value.domain,
          isPrimary: cached.value.isPrimary,
        });
      }

      try {
        const resolved = await resolveSkrAddressReverse(rpcUrl, body.address);
        skrReverseCache.set(body.address, { expiresAt: nowMs + 10 * 60_000, value: resolved });
        if (!resolved) {
          return jsonRes({ error: "No .skr domain found for address" }, 404);
        }
        return jsonRes({
          address: body.address,
          domain: resolved.domain,
          isPrimary: resolved.isPrimary,
        });
      } catch (err) {
        return jsonRes(
          {
            error: "Solana Mainnet RPC unavailable during .skr reverse lookup",
            detail: err instanceof Error ? err.message : String(err),
          },
          503,
        );
      }
    }

    if (method === "POST" && path === "/v1/watch") {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const body = (await request.json().catch(() => ({}))) as {
        pushToken?: string;
        resetToLive?: boolean;
      };
      const apiKey = env.COINGECKO_API_KEY;
      if (!apiKey) return jsonRes({ error: "Server missing COINGECKO_API_KEY" }, 503);

      const nowSec = Math.floor(Date.now() / 1000);
      const nowMs = Date.now();
      const creditBuf = new NeonCreditBuffer(await loadTodayCredits(db));

      if (body.resetToLive) {
        const simKey = `sim:${auth.wallet}`;
        await db.transaction([
          { query: "DELETE FROM wallet_holdings WHERE wallet = $1", params: [simKey] },
          { query: "DELETE FROM shield_positions WHERE wallet = $1", params: [simKey] },
          { query: "DELETE FROM eject_inflight WHERE wallet = $1", params: [simKey] },
        ]);
      }

      const [balances, pnl] = await Promise.all([
        fetchWalletBalances(apiKey, creditBuf.sqlLike, creditCap, auth.wallet, MIN_WATCH_USD),
        fetchWalletPnl(apiKey, creditBuf.sqlLike, creditCap, auth.wallet).catch(() => ({
          totalRealizedPnlUsd: 0,
          totalUnrealizedPnlUsd: 0,
        })),
      ]);

      const nonExempt = balances.holdings
        .filter((h) => !EXEMPT_BLUECHIP_MINTS.has(h.mint) && h.valueUsd >= MIN_WATCH_USD)
        .sort((a, b) => b.valueUsd - a.valueUsd)
        .slice(0, auth.watchCap);

      const keptHoldings = [
        ...balances.holdings.filter((h) => EXEMPT_BLUECHIP_MINTS.has(h.mint)),
        ...nonExempt,
      ];

      const watchMints = nonExempt.map((h) => h.mint);
      const [multiMap, auditMap, registry, existingTelRes] = await Promise.all([
        watchMints.length > 0
          ? fetchTokensMulti(apiKey, creditBuf.sqlLike, creditCap, watchMints).catch(() => new Map())
          : Promise.resolve(new Map()),
        watchMints.length > 0
          ? inspectMintsBatch(rpcUrl, watchMints).catch(() => new Map())
          : Promise.resolve(new Map()),
        hydrateRegistryForWallets(db, [auth.wallet, `drill:${auth.wallet}`]),
        watchMints.length > 0
          ? db
              .query<{ mint: string; price_samples_json: string | null }>(
                `SELECT mint, price_samples_json FROM token_telemetry WHERE mint IN (${watchMints.map((_, i) => `$${i + 1}`).join(", ")})`,
                watchMints,
              )
              .catch(() => ({ rows: [], rowCount: 0 }))
          : Promise.resolve({ rows: [] as Array<{ mint: string; price_samples_json: string | null }>, rowCount: 0 }),
      ]);
      const existingSamplesByMint = new Map(existingTelRes.rows.map((r) => [r.mint, r.price_samples_json]));

      const stmts: SqlStatement[] = [
        { query: "DELETE FROM wallet_holdings WHERE wallet = $1", params: [auth.wallet] },
      ];
      for (const h of keptHoldings) {
        stmts.push({
          query: `INSERT INTO wallet_holdings
                  (wallet, mint, symbol, name, decimals, balance_raw, balance_ui, value_usd, price_change_24h, is_exempt, updated_at)
                  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          params: [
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
          ],
        });
      }

      const monitor = authenticateMonitor();
      for (const h of nonExempt) {
        const multi = multiMap.get(h.mint);
        const audit = auditMap.get(h.mint) ?? null;
        const watchPrice = multi?.priceUsd ?? h.priceUsd;
        const watchPrimaryRes = multi?.primaryPoolReserveUsd ?? h.reserveInUsd;
        const watchTotalRes = multi?.totalReserveUsd ?? h.reserveInUsd;
        const watchRolling = updateRollingWindowSamples(
          parseRollingSamples(existingSamplesByMint.get(h.mint) ?? null),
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
        });

        stmts.push({
          query: `INSERT INTO token_telemetry
                  (mint, symbol, name, decimals, image_url, coingecko_coin_id, pool_address,
                   price_usd, peak_price_15m, reserve_usd, peak_reserve_15m, total_reserve_usd,
                   peak_total_reserve_15m, price_samples_json, price_change_24h, h24_volume_usd,
                   mint_audit_json, snapshot_hash, clean_ticks, reasons_json, updated_at)
                  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, 0, $19, $20)
                  ON CONFLICT (mint) DO UPDATE SET
                    symbol = EXCLUDED.symbol,
                    name = EXCLUDED.name,
                    image_url = COALESCE(EXCLUDED.image_url, token_telemetry.image_url),
                    coingecko_coin_id = COALESCE(EXCLUDED.coingecko_coin_id, token_telemetry.coingecko_coin_id),
                    pool_address = COALESCE(EXCLUDED.pool_address, token_telemetry.pool_address),
                    price_usd = EXCLUDED.price_usd,
                    peak_price_15m = EXCLUDED.peak_price_15m,
                    reserve_usd = EXCLUDED.reserve_usd,
                    peak_reserve_15m = EXCLUDED.peak_reserve_15m,
                    total_reserve_usd = EXCLUDED.total_reserve_usd,
                    peak_total_reserve_15m = EXCLUDED.peak_total_reserve_15m,
                    price_samples_json = EXCLUDED.price_samples_json,
                    price_change_24h = EXCLUDED.price_change_24h,
                    h24_volume_usd = EXCLUDED.h24_volume_usd,
                    mint_audit_json = EXCLUDED.mint_audit_json,
                    snapshot_hash = EXCLUDED.snapshot_hash,
                    reasons_json = EXCLUDED.reasons_json,
                    updated_at = EXCLUDED.updated_at`,
          params: [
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
          ],
        });

        let snap = await Effect.runPromise(registry.get(auth.wallet, h.mint));
        if (evalRes.severity === "Red" && evalRes.trigger !== "NoTrigger") {
          const res = await Effect.runPromise(
            registry
              .send(auth.wallet, h.mint, { type: "escalateRed", trigger: evalRes.trigger, now: nowSec }, monitor)
              .pipe(Effect.option),
          );
          if (res._tag === "Some") snap = res.value;
        } else if (evalRes.severity === "Amber" && evalRes.trigger !== "NoTrigger") {
          const res = await Effect.runPromise(
            registry
              .send(auth.wallet, h.mint, { type: "warn", trigger: evalRes.trigger, now: nowSec }, monitor)
              .pipe(Effect.option),
          );
          if (res._tag === "Some") snap = res.value;
        }
        stmts.push(persistPositionStatement(snap));
      }

      stmts.push({
        query: `INSERT INTO watched_wallets (wallet, push_token, active_foreground_until, portfolio_mode, shadow_wallet, updated_at)
                VALUES ($1, $2, $3, 'live', NULL, $4)
                ON CONFLICT (wallet) DO UPDATE SET
                  push_token = COALESCE(EXCLUDED.push_token, watched_wallets.push_token),
                  active_foreground_until = EXCLUDED.active_foreground_until,
                  portfolio_mode = CASE WHEN $5 = 1 THEN 'live' ELSE watched_wallets.portfolio_mode END,
                  shadow_wallet = CASE WHEN $5 = 1 THEN NULL ELSE watched_wallets.shadow_wallet END,
                  updated_at = EXCLUDED.updated_at`,
        params: [
          auth.wallet,
          body.pushToken ?? null,
          nowMs + FOREGROUND_IDLE_MS,
          nowSec,
          body.resetToLive ? 1 : 0,
        ],
      });
      const creditStmt = creditBuf.flushStatement();
      if (creditStmt) stmts.push(creditStmt);

      await db.transaction(stmts);
      const summary = await rebuildWalletSummaryNeon(db, auth.wallet, registry);
      const positionsData = await buildPositionsPayloadNeon(db, env, ctx, auth, auth.wallet);
      return jsonRes({
        ok: true,
        wallet: auth.wallet,
        watchedCount: nonExempt.length,
        watchCap: auth.watchCap,
        seekerVerified: auth.seekerVerified,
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
      if (!wallet) return jsonRes({ error: "Invalid URL encoding" }, 400);
      if (!isAddress(wallet)) return jsonRes({ error: "Invalid Solana base58 address" }, 400);
      const res = await db.query<{ summary_json: string | null }>(
        "SELECT summary_json FROM watched_wallets WHERE wallet = $1",
        [wallet],
      );
      const raw = res.rows[0]?.summary_json;
      if (!raw) return jsonRes({ error: "Wallet not watched" }, 404);
      return jsonRes(JSON.parse(raw));
    }

    const positionsMatch = path.match(/^\/v1\/wallet\/([^/]+)\/positions$/);
    if (method === "GET" && positionsMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const wallet = safeDecodeSegment(positionsMatch[1]!);
      if (!wallet) return jsonRes({ error: "Invalid URL encoding" }, 400);
      if (wallet !== auth.wallet) {
        return jsonRes({ error: "Forbidden — token wallet mismatch" }, 403);
      }
      const payload = await buildPositionsPayloadNeon(db, env, ctx, auth, wallet, {
        touchForeground: true,
      });
      return jsonRes(payload);
    }

    if (method === "POST" && path === "/v1/portfolio/mode") {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const body = (await request.json().catch(() => null)) as {
        mode?: PortfolioMode;
        shadowWallet?: string;
      } | null;
      const mode = body?.mode;
      if (mode !== "live" && mode !== "synthetic" && mode !== "shadow") {
        return jsonRes({ error: "Invalid mode (expected live, synthetic, or shadow)" }, 400);
      }
      const apiKey = env.COINGECKO_API_KEY;
      if (!apiKey) return jsonRes({ error: "Server missing COINGECKO_API_KEY" }, 503);

      const nowSec = Math.floor(Date.now() / 1000);
      const nowMs = Date.now();
      const simKey = `sim:${auth.wallet}`;
      const creditBuf = new NeonCreditBuffer(await loadTodayCredits(db));

      if (mode === "live") {
        const balances = await fetchWalletBalances(
          apiKey,
          creditBuf.sqlLike,
          creditCap,
          auth.wallet,
          MIN_WATCH_USD,
        );
        const nonExempt = balances.holdings
          .filter((h) => !EXEMPT_BLUECHIP_MINTS.has(h.mint) && h.valueUsd >= MIN_WATCH_USD)
          .sort((a, b) => b.valueUsd - a.valueUsd)
          .slice(0, auth.watchCap);

        const stmts: SqlStatement[] = [
          { query: "DELETE FROM wallet_holdings WHERE wallet = $1", params: [simKey] },
          { query: "DELETE FROM shield_positions WHERE wallet = $1", params: [simKey] },
          { query: "DELETE FROM eject_inflight WHERE wallet = $1", params: [simKey] },
          {
            query: `INSERT INTO watched_wallets (wallet, portfolio_mode, shadow_wallet, active_foreground_until, updated_at)
                    VALUES ($1, 'live', NULL, $2, $3)
                    ON CONFLICT (wallet) DO UPDATE SET
                      portfolio_mode = 'live',
                      shadow_wallet = NULL,
                      active_foreground_until = EXCLUDED.active_foreground_until,
                      updated_at = EXCLUDED.updated_at`,
            params: [auth.wallet, nowMs + FOREGROUND_IDLE_MS, nowSec],
          },
          { query: "DELETE FROM wallet_holdings WHERE wallet = $1", params: [auth.wallet] },
        ];
        for (const h of [
          ...balances.holdings.filter((b) => EXEMPT_BLUECHIP_MINTS.has(b.mint)),
          ...nonExempt,
        ]) {
          stmts.push({
            query: `INSERT INTO wallet_holdings
                    (wallet, mint, symbol, name, decimals, balance_raw, balance_ui, value_usd, price_change_24h, is_exempt, updated_at)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            params: [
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
            ],
          });
        }
        const creditStmt = creditBuf.flushStatement();
        if (creditStmt) stmts.push(creditStmt);
        await db.transaction(stmts);
        const summary = await rebuildWalletSummaryNeon(db, auth.wallet);
        const positionsData = await buildPositionsPayloadNeon(db, env, ctx, auth, auth.wallet);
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
        const lookupMints = SYNTHETIC_BASKET.map((b) => b.priceLookupMint);
        const nonExemptMints = SYNTHETIC_BASKET.filter((b) => !b.isExempt).map((b) => b.mint);
        const [priceMap, multiMap, auditMap] = await Promise.all([
          fetchSimpleTokenPrices(apiKey, creditBuf.sqlLike, creditCap, lookupMints).catch(() => new Map()),
          fetchTokensMulti(apiKey, creditBuf.sqlLike, creditCap, nonExemptMints).catch(() => new Map()),
          inspectMintsBatch(rpcUrl, nonExemptMints).catch(() => new Map()),
        ]);

        const registry = await hydrateRegistryForWallets(db, []);
        const monitor = authenticateMonitor();
        const stmts: SqlStatement[] = [
          { query: "DELETE FROM wallet_holdings WHERE wallet = $1", params: [simKey] },
          { query: "DELETE FROM shield_positions WHERE wallet = $1", params: [simKey] },
          { query: "DELETE FROM eject_inflight WHERE wallet = $1", params: [simKey] },
        ];

        for (const item of SYNTHETIC_BASKET) {
          const p = priceMap.get(item.priceLookupMint);
          const m = multiMap.get(item.mint);
          const livePrice = m?.priceUsd || p?.priceUsd || item.fallbackPriceUsd;
          const valueUsd = Number((item.balanceUi * livePrice).toFixed(2));
          const change24h = m?.priceChangeH24 ?? p?.h24PriceChangePct ?? 0;

          stmts.push({
            query: `INSERT INTO wallet_holdings
                    (wallet, mint, symbol, name, decimals, balance_raw, balance_ui, value_usd, price_change_24h, is_exempt, updated_at)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            params: [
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
            ],
          });

          if (!item.isExempt) {
            const audit = auditMap.get(item.mint) ?? null;
            const reasons = item.initialReason ? [item.initialReason] : [];
            const resUsd = m?.primaryPoolReserveUsd ?? p?.totalReserveUsd ?? 100_000;
            const totUsd = m?.totalReserveUsd ?? p?.totalReserveUsd ?? 100_000;
            const rolling = updateRollingWindowSamples([], nowSec, livePrice, resUsd, totUsd);

            stmts.push({
              query: `INSERT INTO token_telemetry
                      (mint, symbol, name, decimals, image_url, coingecko_coin_id, pool_address,
                       price_usd, peak_price_15m, reserve_usd, peak_reserve_15m, total_reserve_usd,
                       peak_total_reserve_15m, price_samples_json, price_change_24h, h24_volume_usd,
                       mint_audit_json, snapshot_hash, clean_ticks, reasons_json, updated_at)
                      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, 0, $19, $20)
                      ON CONFLICT (mint) DO UPDATE SET
                        symbol = EXCLUDED.symbol,
                        name = EXCLUDED.name,
                        image_url = COALESCE(EXCLUDED.image_url, token_telemetry.image_url),
                        pool_address = COALESCE(EXCLUDED.pool_address, token_telemetry.pool_address),
                        price_usd = EXCLUDED.price_usd,
                        reserve_usd = EXCLUDED.reserve_usd,
                        total_reserve_usd = EXCLUDED.total_reserve_usd,
                        price_change_24h = EXCLUDED.price_change_24h,
                        mint_audit_json = COALESCE(EXCLUDED.mint_audit_json, token_telemetry.mint_audit_json),
                        reasons_json = EXCLUDED.reasons_json,
                        updated_at = EXCLUDED.updated_at`,
              params: [
                item.mint,
                m?.symbol ?? item.symbol,
                m?.name ?? item.name,
                item.decimals,
                m?.imageUrl ?? null,
                m?.coingeckoCoinId ?? null,
                m?.topPoolAddress ?? null,
                livePrice,
                rolling.peakPrice15mUsd,
                resUsd,
                rolling.peakPrimaryReserve15mUsd,
                totUsd,
                rolling.peakTotalReserve15mUsd,
                JSON.stringify(rolling.samples),
                change24h,
                m?.h24VolumeUsd ?? 0,
                audit ? JSON.stringify(audit) : null,
                audit?.snapshotHash ?? null,
                JSON.stringify(reasons),
                nowSec,
              ],
            });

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
            stmts.push(persistPositionStatement(snap));
          }
        }

        stmts.push({
          query: `INSERT INTO watched_wallets (wallet, portfolio_mode, shadow_wallet, active_foreground_until, updated_at)
                  VALUES ($1, 'synthetic', NULL, $2, $3)
                  ON CONFLICT (wallet) DO UPDATE SET
                    portfolio_mode = 'synthetic',
                    shadow_wallet = NULL,
                    active_foreground_until = EXCLUDED.active_foreground_until,
                    updated_at = EXCLUDED.updated_at`,
          params: [auth.wallet, nowMs + FOREGROUND_IDLE_MS, nowSec],
        });
        const creditStmt = creditBuf.flushStatement();
        if (creditStmt) stmts.push(creditStmt);

        await db.transaction(stmts);
        const summary = await rebuildWalletSummaryNeon(db, auth.wallet, registry);
        const positionsData = await buildPositionsPayloadNeon(db, env, ctx, auth, auth.wallet);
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
      const balances = await fetchWalletBalances(
        apiKey,
        creditBuf.sqlLike,
        creditCap,
        shadowWallet,
        MIN_WATCH_USD,
      );
      const nonExempt = balances.holdings
        .filter((h) => !EXEMPT_BLUECHIP_MINTS.has(h.mint) && h.valueUsd >= MIN_WATCH_USD)
        .sort((a, b) => b.valueUsd - a.valueUsd)
        .slice(0, auth.watchCap);
      const keptHoldings = [
        ...balances.holdings.filter((h) => EXEMPT_BLUECHIP_MINTS.has(h.mint)),
        ...nonExempt,
      ];
      const watchMints = nonExempt.map((h) => h.mint);
      const [multiMap, auditMap] = await Promise.all([
        watchMints.length > 0
          ? fetchTokensMulti(apiKey, creditBuf.sqlLike, creditCap, watchMints).catch(() => new Map())
          : Promise.resolve(new Map()),
        watchMints.length > 0
          ? inspectMintsBatch(rpcUrl, watchMints).catch(() => new Map())
          : Promise.resolve(new Map()),
      ]);

      const registry = await hydrateRegistryForWallets(db, []);
      const monitor = authenticateMonitor();
      const stmts: SqlStatement[] = [
        { query: "DELETE FROM wallet_holdings WHERE wallet = $1", params: [simKey] },
        { query: "DELETE FROM shield_positions WHERE wallet = $1", params: [simKey] },
        { query: "DELETE FROM eject_inflight WHERE wallet = $1", params: [simKey] },
      ];
      for (const h of keptHoldings) {
        stmts.push({
          query: `INSERT INTO wallet_holdings
                  (wallet, mint, symbol, name, decimals, balance_raw, balance_ui, value_usd, price_change_24h, is_exempt, updated_at)
                  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          params: [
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
          ],
        });
      }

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
        });
        const px = multi?.priceUsd ?? h.priceUsd;
        const pRes = multi?.primaryPoolReserveUsd ?? h.reserveInUsd;
        const tRes = multi?.totalReserveUsd ?? h.reserveInUsd;
        const rolling = updateRollingWindowSamples([], nowSec, px, pRes, tRes);

        stmts.push({
          query: `INSERT INTO token_telemetry
                  (mint, symbol, name, decimals, image_url, coingecko_coin_id, pool_address,
                   price_usd, peak_price_15m, reserve_usd, peak_reserve_15m, total_reserve_usd,
                   peak_total_reserve_15m, price_samples_json, price_change_24h, h24_volume_usd,
                   mint_audit_json, snapshot_hash, clean_ticks, reasons_json, updated_at)
                  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, 0, $19, $20)
                  ON CONFLICT (mint) DO UPDATE SET
                    symbol = EXCLUDED.symbol,
                    name = EXCLUDED.name,
                    image_url = COALESCE(EXCLUDED.image_url, token_telemetry.image_url),
                    pool_address = COALESCE(EXCLUDED.pool_address, token_telemetry.pool_address),
                    price_usd = EXCLUDED.price_usd,
                    reserve_usd = EXCLUDED.reserve_usd,
                    total_reserve_usd = EXCLUDED.total_reserve_usd,
                    price_change_24h = EXCLUDED.price_change_24h,
                    mint_audit_json = COALESCE(EXCLUDED.mint_audit_json, token_telemetry.mint_audit_json),
                    reasons_json = EXCLUDED.reasons_json,
                    updated_at = EXCLUDED.updated_at`,
          params: [
            h.mint,
            multi?.symbol ?? h.symbol,
            multi?.name ?? h.name,
            h.decimals,
            multi?.imageUrl ?? null,
            multi?.coingeckoCoinId ?? null,
            multi?.topPoolAddress ?? null,
            px,
            rolling.peakPrice15mUsd,
            pRes,
            rolling.peakPrimaryReserve15mUsd,
            tRes,
            rolling.peakTotalReserve15mUsd,
            JSON.stringify(rolling.samples),
            multi?.priceChangeH24 ?? h.priceChange24h,
            multi?.h24VolumeUsd ?? 0,
            audit ? JSON.stringify(audit) : null,
            audit?.snapshotHash ?? null,
            JSON.stringify(evalRes.reasons),
            nowSec,
          ],
        });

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
        stmts.push(persistPositionStatement(snap));
      }

      stmts.push({
        query: `INSERT INTO watched_wallets (wallet, portfolio_mode, shadow_wallet, active_foreground_until, updated_at)
                VALUES ($1, 'shadow', $2, $3, $4)
                ON CONFLICT (wallet) DO UPDATE SET
                  portfolio_mode = 'shadow',
                  shadow_wallet = EXCLUDED.shadow_wallet,
                  active_foreground_until = EXCLUDED.active_foreground_until,
                  updated_at = EXCLUDED.updated_at`,
        params: [auth.wallet, shadowWallet, nowMs + FOREGROUND_IDLE_MS, nowSec],
      });
      const creditStmt = creditBuf.flushStatement();
      if (creditStmt) stmts.push(creditStmt);

      await db.transaction(stmts);
      const summary = await rebuildWalletSummaryNeon(db, auth.wallet, registry);
      const positionsData = await buildPositionsPayloadNeon(db, env, ctx, auth, auth.wallet);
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
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const { portfolioMode } = await getWalletModeNeon(db, auth.wallet);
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
      const registry = await hydrateRegistryForWallets(db, [simKey]);
      const stmts: SqlStatement[] = [];
      const current = await Effect.runPromise(registry.get(simKey, targetMint));
      if (current.shield.status === "Ejected") {
        const fresh = await Effect.runPromise(registry.startNextEpoch(simKey, targetMint));
        stmts.push(persistPositionStatement(fresh));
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
      stmts.push(persistPositionStatement(next));
      const tag = portfolioMode === "synthetic" ? "[SYNTHETIC]" : "[SHADOW]";
      const reason = `${tag} Simulated ${severity === "Red" ? "48% primary LP drain" : "-24% 15m drawdown"} — tap Slide-to-Eject`;
      stmts.push({
        query: "UPDATE token_telemetry SET reasons_json = $1, updated_at = $2 WHERE mint = $3",
        params: [JSON.stringify([reason]), nowSec, targetMint],
      });
      await db.transaction(stmts);
      const summary = await rebuildWalletSummaryNeon(db, auth.wallet, registry);
      await dispatchPushAlertNeon(db, auth.wallet, {
        mint: targetMint,
        symbol: targetMint.slice(0, 6),
        status: next.shield.status,
        alarm: next.shield.alarm,
        reason,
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
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const body = (await request.json().catch(() => null)) as {
        mint?: string;
        isDrill?: boolean;
        isSimulated?: boolean;
      } | null;
      if (!body?.mint || !isAddress(body.mint)) {
        return jsonRes({ error: "Invalid mint address" }, 400);
      }
      const { portfolioMode } = await getWalletModeNeon(db, auth.wallet);
      const isDrill = Boolean(body.isDrill);
      const isPortfolioSim = !isDrill && (Boolean(body.isSimulated) || portfolioMode !== "live");
      const keyWallet = isDrill
        ? `drill:${auth.wallet}`
        : isPortfolioSim
          ? `sim:${auth.wallet}`
          : auth.wallet;

      const ackMint = body.mint;
      const registry = await hydrateRegistryForWallets(db, [keyWallet]);
      const nowSec = Math.floor(Date.now() / 1000);
      const owner = authenticateWalletOwner();
      const acked = await Effect.runPromise(
        registry
          .send(keyWallet, ackMint, { type: "acknowledgeAlarm", now: nowSec }, owner)
          .pipe(Effect.catch(() => registry.get(keyWallet, ackMint))),
      );
      const stmt = persistPositionStatement(acked);
      await db.query(stmt.query, stmt.params);
      const summary = await rebuildWalletSummaryNeon(db, auth.wallet, registry);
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
      const auth = await requireAuth();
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
      const { portfolioMode } = await getWalletModeNeon(db, auth.wallet);
      const isDrill = Boolean(body.isDrill);
      const canBroadcast = allowsMainnetBroadcast(toSpecPortfolioMode(portfolioMode), isDrill);
      const isPortfolioSim = !isDrill && (Boolean(body.isSimulated) || !canBroadcast);
      const isDrillSim = isDrill && (body.drillMode ?? "simulate") === "simulate";

      const outputMint = SAFE_HARBOR_MINTS[target];
      const inputMint = isDrillSim ? DRILL_SIM_INPUT_MINT : body.mint;
      const outputMeta = SAFE_HARBOR_META[target];
      if (inputMint === outputMint) {
        return jsonRes({ error: "Input token is already the selected Safe Harbor" }, 400);
      }

      let amountRaw = DRILL_SIM_AMOUNT_RAW;
      let inputDecimals = isDrillSim ? DRILL_SIM_DECIMALS : 6;
      let inputSymbol = isDrillSim ? "BONK" : body.mint.slice(0, 6);
      if (isPortfolioSim) {
        const res = await db.query<{ balance_raw: string; decimals: number | string; symbol: string }>(
          "SELECT balance_raw, decimals, symbol FROM wallet_holdings WHERE wallet = $1 AND mint = $2",
          [`sim:${auth.wallet}`, body.mint],
        );
        const row = res.rows[0];
        if (!row || !row.balance_raw || row.balance_raw === "0") {
          return jsonRes({ error: "Zero simulated balance for this token" }, 400);
        }
        amountRaw = row.balance_raw;
        inputDecimals = asInt(row.decimals, 6);
        inputSymbol = row.symbol;
      } else if (!isDrillSim) {
        const [liveBal, hRes] = await Promise.all([
          getWalletTokenBalanceRaw(rpcUrl, auth.wallet, body.mint),
          db.query<{ decimals: number | string; symbol: string }>(
            "SELECT decimals, symbol FROM wallet_holdings WHERE wallet = $1 AND mint = $2",
            [auth.wallet, body.mint],
          ),
        ]);
        if (liveBal <= 0n) {
          return jsonRes({ error: "Zero on-chain balance for this token" }, 400);
        }
        amountRaw = liveBal.toString();
        if (hRes.rows[0]) {
          inputDecimals = asInt(hRes.rows[0].decimals, 6);
          inputSymbol = hRes.rows[0].symbol;
        }
      }

      const slippageBps = Math.max(50, Math.min(3000, Math.round(body.slippageBps ?? 1500)));
      const quote = await getJupiterQuote(env.JUPITER_API_BASE_URL, env.JUPITER_API_KEY, {
        inputMint,
        outputMint,
        amountRaw,
        slippageBps,
      });

      return jsonRes({
        mint: body.mint,
        inputMint,
        outputMint,
        inputSymbol,
        outputSymbol: outputMeta.symbol,
        inputDecimals,
        outputDecimals: outputMeta.decimals,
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
      const auth = await requireAuth();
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
      const { portfolioMode } = await getWalletModeNeon(db, auth.wallet);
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

      const registry = await hydrateRegistryForWallets(db, [keyWallet]);
      const current = await Effect.runPromise(registry.get(keyWallet, body.mint));
      if (current.shield.status !== "Amber" && current.shield.status !== "Red") {
        return jsonRes(
          { error: `Cannot begin eject from status ${current.shield.status}`, status: current.shield.status },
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
        const res = await db.query<{ balance_raw: string }>(
          "SELECT balance_raw FROM wallet_holdings WHERE wallet = $1 AND mint = $2",
          [`sim:${auth.wallet}`, body.mint],
        );
        const row = res.rows[0];
        if (!row || !row.balance_raw || row.balance_raw === "0") {
          return jsonRes({ error: "Zero simulated balance for this token" }, 400);
        }
        amountRaw = row.balance_raw;
      } else if (!isDrillSim) {
        const liveBal = await getWalletTokenBalanceRaw(rpcUrl, auth.wallet, body.mint);
        if (liveBal <= 0n) {
          return jsonRes({ error: "Zero on-chain balance for this token" }, 400);
        }
        amountRaw = liveBal.toString();
      }

      const defaultSlippage = current.shield.status === "Red" ? 1500 : 500;
      const slippageBps = Math.max(50, Math.min(3000, Math.round(body.slippageBps ?? defaultSlippage)));
      const quote = await getJupiterQuote(env.JUPITER_API_BASE_URL, env.JUPITER_API_KEY, {
        inputMint,
        outputMint,
        amountRaw,
        slippageBps,
      });

      let swapTransactionBase64 = "";
      let lastValidBlockHeight = 0;
      let simulation: { ok: boolean; err: unknown; unitsConsumed: number } = {
        ok: true,
        err: null,
        unitsConsumed: 0,
      };
      if (!isAnySim) {
        const swap = await buildJupiterSwapTx(
          env.JUPITER_API_BASE_URL,
          env.JUPITER_API_KEY,
          quote,
          auth.wallet,
        );
        assertSingleSignerSwapTx(swap.swapTransaction);
        swapTransactionBase64 = swap.swapTransaction;
        lastValidBlockHeight = swap.lastValidBlockHeight;
        simulation = await simulateUnsignedSwap(rpcUrl, swap.swapTransaction);
      }
      if (!isAnySim && !simulation.ok) {
        return jsonRes(
          { error: "Pre-flight simulateTransaction failed — swap aborted before locking", simulation },
          422,
        );
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const quoteExpiresAt = nowSec + QUOTE_LOCK_TTL_SECS;
      const owner = authenticateWalletOwner();
      const locked = await Effect.runPromise(
        registry.send(keyWallet, body.mint, { type: "beginEject", target, quoteExpiresAt, now: nowSec }, owner),
      );

      await db.transaction([
        persistPositionStatement(locked),
        {
          query: `INSERT INTO eject_inflight
                  (wallet, mint, epoch, target, signature, prior_raw_balance, last_valid_block_height, quote_expires_at, is_drill, drill_mode, updated_at)
                  VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, $8, $9, $10)
                  ON CONFLICT (wallet, mint) DO UPDATE SET
                    epoch = EXCLUDED.epoch,
                    target = EXCLUDED.target,
                    signature = NULL,
                    prior_raw_balance = EXCLUDED.prior_raw_balance,
                    last_valid_block_height = EXCLUDED.last_valid_block_height,
                    quote_expires_at = EXCLUDED.quote_expires_at,
                    is_drill = EXCLUDED.is_drill,
                    drill_mode = EXCLUDED.drill_mode,
                    updated_at = EXCLUDED.updated_at`,
          params: [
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
          ],
        },
      ]);

      await rebuildWalletSummaryNeon(db, auth.wallet, registry);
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
      const auth = await requireAuth();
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
      const { portfolioMode } = await getWalletModeNeon(db, auth.wallet);
      const isDrill = Boolean(body.isDrill);
      const isPortfolioSim = !isDrill && (Boolean(body.isSimulated) || portfolioMode !== "live");
      const keyWallet = isDrill
        ? `drill:${auth.wallet}`
        : isPortfolioSim
          ? `sim:${auth.wallet}`
          : auth.wallet;

      const registry = await hydrateRegistryForWallets(db, [keyWallet]);
      const nowSec = Math.floor(Date.now() / 1000);

      if (body.outcome === "cancelled" || body.outcome === "request-declined") {
        const owner = authenticateWalletOwner();
        const reverted = await Effect.runPromise(
          registry.send(keyWallet, body.mint, { type: "abortEject", now: nowSec }, owner).pipe(Effect.option),
        );
        if (reverted._tag === "None") {
          return jsonRes(
            { error: "Position is locked for System reconciliation — cannot owner-abort" },
            409,
          );
        }
        await db.transaction([
          persistPositionStatement(reverted.value),
          {
            query: "DELETE FROM eject_inflight WHERE wallet = $1 AND mint = $2",
            params: [keyWallet, body.mint],
          },
        ]);
        await rebuildWalletSummaryNeon(db, auth.wallet, registry);
        return jsonRes({
          status: reverted.value.shield.status,
          reconciling: false,
          attribution: ATTRIBUTION,
        });
      }

      if (body.outcome === "session-closed") {
        const locked = await Effect.runPromise(registry.markSessionUncertain(keyWallet, body.mint));
        const stmt = persistPositionStatement(locked);
        await db.query(stmt.query, stmt.params);
        await rebuildWalletSummaryNeon(db, auth.wallet, registry);
        return jsonRes({
          status: locked.shield.status,
          sessionUncertain: true,
          reconciling: true,
          message: "Wallet session closed mid-broadcast; reconciling on-chain before allowing retry",
          attribution: ATTRIBUTION,
        });
      }

      if (body.outcome === "drill-simulated" && (isDrill || isPortfolioSim)) {
        const [infRes, simHoldRes] = await db.transaction([
          {
            query: "SELECT target FROM eject_inflight WHERE wallet = $1 AND mint = $2",
            params: [keyWallet, body.mint],
          },
          {
            query: "SELECT value_usd FROM wallet_holdings WHERE wallet = $1 AND mint = $2",
            params: [keyWallet, body.mint],
          },
        ]);
        const targetKey = parseSafeHarbor(infRes?.rows[0]?.target ?? "Usdc") ?? "Usdc";
        const system = authenticateSystem();
        const settled = await Effect.runPromise(
          registry.send(keyWallet, body.mint, { type: "confirmEject", now: nowSec }, system),
        );
        const stmts: SqlStatement[] = [
          persistPositionStatement(settled),
          {
            query: "DELETE FROM eject_inflight WHERE wallet = $1 AND mint = $2",
            params: [keyWallet, body.mint],
          },
        ];

        if (isPortfolioSim) {
          const creditUsd = asNum(simHoldRes?.rows[0]?.value_usd, 0);
          stmts.push({
            query:
              "UPDATE wallet_holdings SET balance_raw = '0', balance_ui = 0, value_usd = 0, updated_at = $1 WHERE wallet = $2 AND mint = $3",
            params: [nowSec, keyWallet, body.mint],
          });
          if (creditUsd > 0) {
            const targetMint = SAFE_HARBOR_MINTS[targetKey];
            const meta = SAFE_HARBOR_META[targetKey];
            const deltaUi =
              targetKey === "Usdc" || targetKey === "Usdy"
                ? creditUsd
                : targetKey === "Gldx"
                  ? creditUsd / 350
                  : creditUsd / 3000;
            stmts.push({
              query: `INSERT INTO wallet_holdings
                      (wallet, mint, symbol, name, decimals, balance_raw, balance_ui, value_usd, price_change_24h, is_exempt, updated_at)
                      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 1, $9)
                      ON CONFLICT (wallet, mint) DO UPDATE SET
                        balance_ui = wallet_holdings.balance_ui + EXCLUDED.balance_ui,
                        value_usd = ROUND((wallet_holdings.value_usd + EXCLUDED.value_usd)::numeric, 2)::double precision,
                        updated_at = EXCLUDED.updated_at`,
              params: [
                keyWallet,
                targetMint,
                meta.symbol,
                meta.name,
                meta.decimals,
                String(Math.round(deltaUi * Math.pow(10, meta.decimals))),
                deltaUi,
                Number(creditUsd.toFixed(2)),
                nowSec,
              ],
            });
          }
        }
        await db.transaction(stmts);
        await rebuildWalletSummaryNeon(db, auth.wallet, registry);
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
      const infRes = await db.query<{ last_valid_block_height: number | string }>(
        "SELECT last_valid_block_height FROM eject_inflight WHERE wallet = $1 AND mint = $2",
        [keyWallet, body.mint],
      );
      await db.query(
        "UPDATE eject_inflight SET signature = $1, updated_at = $2 WHERE wallet = $3 AND mint = $4",
        [body.signature, nowSec, keyWallet, body.mint],
      );
      const check = await checkSignatureOnce(
        rpcUrl,
        body.signature,
        asInt(infRes.rows[0]?.last_valid_block_height, 0),
      );
      const system = authenticateSystem();

      if (check.state === "confirmed") {
        const settled = await Effect.runPromise(
          registry.send(keyWallet, body.mint, { type: "confirmEject", now: nowSec }, system),
        );
        await db.transaction([
          persistPositionStatement(settled),
          {
            query: "DELETE FROM eject_inflight WHERE wallet = $1 AND mint = $2",
            params: [keyWallet, body.mint],
          },
        ]);
        await rebuildWalletSummaryNeon(db, auth.wallet, registry);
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
        await db.transaction([
          persistPositionStatement(reverted),
          {
            query: "DELETE FROM eject_inflight WHERE wallet = $1 AND mint = $2",
            params: [keyWallet, body.mint],
          },
        ]);
        await rebuildWalletSummaryNeon(db, auth.wallet, registry);
        return jsonRes({
          status: reverted.shield.status,
          signature: body.signature,
          confirmed: false,
          error: check.err ?? "Transaction expired before confirmation",
          attribution: ATTRIBUTION,
        });
      }
      return jsonRes({
        status: "Ejecting",
        signature: body.signature,
        confirmed: false,
        pending: true,
        attribution: ATTRIBUTION,
      });
    }

    if (method === "POST" && path === "/v1/drill/trigger") {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const body = (await request.json().catch(() => ({}))) as {
        mint?: string;
        mode?: "simulate" | "mainnet";
      };
      const mint = body.mint && isAddress(body.mint) ? body.mint : DRILL_DEFAULT_MINT;
      const mode = body.mode ?? "simulate";
      const drillWallet = `drill:${auth.wallet}`;
      const registry = await hydrateRegistryForWallets(db, [drillWallet]);
      const stmts: SqlStatement[] = [];
      const current = await Effect.runPromise(registry.get(drillWallet, mint));
      if (current.shield.status === "Ejected") {
        const fresh = await Effect.runPromise(registry.startNextEpoch(drillWallet, mint));
        stmts.push(persistPositionStatement(fresh));
      }
      const nowSec = Math.floor(Date.now() / 1000);
      const monitor = authenticateMonitor();
      const red = await Effect.runPromise(
        registry
          .send(drillWallet, mint, { type: "escalateRed", trigger: "LpDrain", now: nowSec }, monitor)
          .pipe(Effect.catch(() => registry.get(drillWallet, mint))),
      );
      stmts.push(persistPositionStatement(red));
      await db.transaction(stmts);
      const summary = await rebuildWalletSummaryNeon(db, auth.wallet);
      await dispatchPushAlertNeon(db, auth.wallet, {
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
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const drillWallet = `drill:${auth.wallet}`;
      await db.transaction([
        { query: "DELETE FROM shield_positions WHERE wallet = $1", params: [drillWallet] },
        { query: "DELETE FROM eject_inflight WHERE wallet = $1", params: [drillWallet] },
      ]);
      const summary = await rebuildWalletSummaryNeon(db, auth.wallet);
      return jsonRes({ ok: true, summary, attribution: ATTRIBUTION });
    }

    const shieldMatch = path.match(/^\/v1\/shield\/([^/]+)\/([^/]+)$/);
    if (method === "GET" && shieldMatch) {
      const wallet = safeDecodeSegment(shieldMatch[1]!);
      const mint = safeDecodeSegment(shieldMatch[2]!);
      if (!wallet || !mint) return jsonRes({ error: "Invalid URL encoding" }, 400);
      if (!isAddress(wallet) || !isAddress(mint)) {
        return jsonRes({ error: "Invalid Solana base58 address" }, 400);
      }
      const res = await db.query<{
        epoch: number | string;
        state_json: string;
        session_uncertain: number | string;
      }>(
        `SELECT epoch, state_json, session_uncertain
         FROM shield_positions
         WHERE wallet = $1 AND mint = $2
         ORDER BY epoch DESC
         LIMIT 1`,
        [wallet, mint],
      );
      const row = res.rows[0];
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
        epoch: asInt(row.epoch, 1),
        status: shield.status,
        alarm: shield.alarm,
        alarmAckAt: shield.alarmAckAt,
        pushCount: shield.pushCount,
        alertCount: shield.alertCount,
        ejectTarget: shield.ejectTarget,
        sessionUncertain: asInt(row.session_uncertain, 0) === 1,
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

export { flushCreditBuffer };
