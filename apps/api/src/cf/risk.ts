import { EXEMPT_BLUECHIP_MINTS, type Trigger } from "@exit0/shield-machine";

export interface MintSecurityAudit {
  readonly mint: string;
  readonly program: "spl-token" | "token-2022" | "unknown";
  readonly decimals: number;
  readonly mintAuthority: string | null;
  readonly freezeAuthority: string | null;
  readonly permanentDelegate: string | null;
  readonly transferHookProgram: string | null;
  readonly transferFeeBps: number;
  readonly transferFeeAuthority: string | null;
  readonly pausable: boolean;
  readonly paused: boolean;
  readonly defaultAccountStateFrozen: boolean;
  readonly mintCloseAuthority: string | null;
  readonly flags: ReadonlyArray<string>;
  readonly snapshotHash: string;
}

export interface RollingPriceSample {
  readonly ts: number;
  readonly priceUsd: number;
  readonly primaryReserveUsd: number;
  readonly totalReserveUsd: number;
}

export interface RollingWindowPeaks {
  readonly samples: ReadonlyArray<RollingPriceSample>;
  readonly peakPrice5mUsd: number;
  readonly peakPrice15mUsd: number;
  readonly peakPrimaryReserve15mUsd: number;
  readonly peakTotalReserve15mUsd: number;
}

const ROLLING_WINDOW_15M_SECS = 900;
const ROLLING_WINDOW_5M_SECS = 300;
const MAX_ROLLING_SAMPLES = 60;

export function parseRollingSamples(rawJson: string | null | undefined): ReadonlyArray<RollingPriceSample> {
  if (!rawJson) return [];
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    const out: RollingPriceSample[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as RollingPriceSample).ts === "number" &&
        typeof (item as RollingPriceSample).priceUsd === "number"
      ) {
        const s = item as RollingPriceSample;
        out.push({
          ts: s.ts,
          priceUsd: s.priceUsd,
          primaryReserveUsd: typeof s.primaryReserveUsd === "number" ? s.primaryReserveUsd : 0,
          totalReserveUsd: typeof s.totalReserveUsd === "number" ? s.totalReserveUsd : 0,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function updateRollingWindowSamples(
  existing: ReadonlyArray<RollingPriceSample>,
  nowSec: number,
  priceUsd: number,
  primaryReserveUsd: number,
  totalReserveUsd: number,
): RollingWindowPeaks {
  const cutoff15m = nowSec - ROLLING_WINDOW_15M_SECS;
  const cutoff5m = nowSec - ROLLING_WINDOW_5M_SECS;
  const kept = existing.filter((s) => s.ts >= cutoff15m && s.ts <= nowSec);
  if (priceUsd > 0 || primaryReserveUsd > 0 || totalReserveUsd > 0) {
    kept.push({ ts: nowSec, priceUsd, primaryReserveUsd, totalReserveUsd });
  }
  const bounded = kept.length > MAX_ROLLING_SAMPLES ? kept.slice(-MAX_ROLLING_SAMPLES) : kept;

  let peakPrice5mUsd = priceUsd;
  let peakPrice15mUsd = priceUsd;
  let peakPrimaryReserve15mUsd = primaryReserveUsd;
  let peakTotalReserve15mUsd = totalReserveUsd;

  for (const s of bounded) {
    if (s.priceUsd > peakPrice15mUsd) peakPrice15mUsd = s.priceUsd;
    if (s.ts >= cutoff5m && s.priceUsd > peakPrice5mUsd) peakPrice5mUsd = s.priceUsd;
    if (s.primaryReserveUsd > peakPrimaryReserve15mUsd) peakPrimaryReserve15mUsd = s.primaryReserveUsd;
    if (s.totalReserveUsd > peakTotalReserve15mUsd) peakTotalReserve15mUsd = s.totalReserveUsd;
  }

  return {
    samples: bounded,
    peakPrice5mUsd,
    peakPrice15mUsd,
    peakPrimaryReserve15mUsd,
    peakTotalReserve15mUsd,
  };
}

export interface HolderSeriesAnalysis {
  readonly currentHolders: number | null;
  readonly peakHolders: number | null;
  readonly holderDrawdownPct: number | null;
  readonly frozenDelta4: number | null;
  readonly sampleCount: number;
}

export function analyzeHoldersSeries(
  series: ReadonlyArray<{ readonly ts: number; readonly count: number }> | null | undefined,
): HolderSeriesAnalysis {
  if (!series || series.length === 0) {
    return {
      currentHolders: null,
      peakHolders: null,
      holderDrawdownPct: null,
      frozenDelta4: null,
      sampleCount: 0,
    };
  }
  const sorted = [...series].sort((a, b) => a.ts - b.ts);
  let peak = 0;
  for (const pt of sorted) {
    if (pt.count > peak) peak = pt.count;
  }
  const current = sorted[sorted.length - 1]!.count;
  const holderDrawdownPct = peak > 0 ? ((current - peak) / peak) * 100 : 0;

  let frozenDelta4: number | null = null;
  if (sorted.length >= 4) {
    const last4 = sorted.slice(-4).map((p) => p.count);
    frozenDelta4 = Math.max(...last4) - Math.min(...last4);
  }

  return {
    currentHolders: current,
    peakHolders: peak,
    holderDrawdownPct,
    frozenDelta4,
    sampleCount: sorted.length,
  };
}

export interface TradeTapeBotAnalysis {
  readonly tradeCount: number;
  readonly dustPct: number;
  readonly medianUsd: number;
  readonly p90ToP50Ratio: number;
  readonly clipBot: boolean;
}

export function analyzeTradeTapeBotSignals(
  tradeVolumesUsd: ReadonlyArray<number> | null | undefined,
): TradeTapeBotAnalysis {
  if (!tradeVolumesUsd || tradeVolumesUsd.length === 0) {
    return {
      tradeCount: 0,
      dustPct: 0,
      medianUsd: 0,
      p90ToP50Ratio: 0,
      clipBot: false,
    };
  }
  const sorted = tradeVolumesUsd
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (sorted.length === 0) {
    return { tradeCount: 0, dustPct: 0, medianUsd: 0, p90ToP50Ratio: 0, clipBot: false };
  }
  const dustCount = sorted.filter((v) => v < 25).length;
  const dustPct = (dustCount / sorted.length) * 100;
  const medianUsd = sorted[Math.floor(sorted.length / 2)]!;
  const p90Usd = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))]!;
  const p90ToP50Ratio = medianUsd > 0.01 ? p90Usd / medianUsd : 999;
  const clipBot = sorted.length >= 50 && (medianUsd < 0.05 || p90ToP50Ratio <= 1.5);
  return {
    tradeCount: sorted.length,
    dustPct,
    medianUsd,
    p90ToP50Ratio,
    clipBot,
  };
}

export interface ThreatEvalInput {
  readonly mint: string;
  readonly mintAudit?: MintSecurityAudit | null;
  readonly previousSnapshotHash?: string | null;
  readonly coingeckoCoinId?: string | null;
  readonly gtScore?: number | null;
  readonly gtScoreCreation?: number | null;
  readonly primaryPoolReserveUsd?: number;
  readonly peakPrimaryReserve15mUsd?: number;
  readonly totalReserveUsd?: number;
  readonly peakTotalReserve15mUsd?: number;
  readonly priceUsd?: number;
  readonly peakPrice5mUsd?: number;
  readonly peakPrice15mUsd?: number;
  readonly priceChangeM5Pct?: number;
  readonly priceChangeM15Pct?: number;
  readonly priceChange24hPct?: number;
  readonly h24VolumeUsd?: number;
  readonly m5Buys?: number;
  readonly m5Sells?: number;
  readonly m5VolumeUsd?: number;
  readonly wsM5BuyVolumeUsd?: number | null;
  readonly wsM5SellVolumeUsd?: number | null;
  readonly maxSingleSellUsd?: number;
  readonly top10HolderPct?: number | null;
  readonly holdersSeries?: ReadonlyArray<{ readonly ts: number; readonly count: number }>;
  readonly rawTradeVolumesUsd?: ReadonlyArray<number>;
  readonly holderDrawdownPct?: number | null;
  readonly holderPeakCount?: number | null;
  readonly frozenSybilHolders?: boolean;
}

export interface ThreatEvalResult {
  readonly severity: "Green" | "Amber" | "Red";
  readonly trigger: Trigger;
  readonly score: number;
  readonly reasons: ReadonlyArray<string>;
  readonly persistentRed: boolean;
  readonly exempt: boolean;
}

export const ATTRIBUTION = "Data by CoinGecko API";
export const RISK_DISCLAIMER = "Exit0 computed risk signal — not a CoinGecko field";

export function evaluateThreat(input: ThreatEvalInput): ThreatEvalResult {
  if (EXEMPT_BLUECHIP_MINTS.has(input.mint)) {
    return {
      severity: "Green",
      trigger: "NoTrigger",
      score: 0,
      reasons: ["Blue-chip / Safe Harbor allowlisted asset"],
      persistentRed: false,
      exempt: true,
    };
  }

  let severity: "Green" | "Amber" | "Red" = "Green";
  let trigger: Trigger = "NoTrigger";
  let score = 0;
  let persistentRed = false;
  const reasons: string[] = [];

  const promote = (
    nextSev: "Amber" | "Red",
    nextTrigger: Trigger,
    points: number,
    reason: string,
  ) => {
    reasons.push(reason);
    score = Math.min(100, score + points);
    if (nextSev === "Red") {
      if (severity !== "Red") {
        severity = "Red";
        trigger = nextTrigger;
      }
    } else if (severity === "Green") {
      severity = "Amber";
      trigger = nextTrigger;
    }
  };

  const isUnverified =
    (input.coingeckoCoinId === null || input.coingeckoCoinId === undefined) ||
    (typeof input.gtScore === "number" && input.gtScore < 60);

  const audit = input.mintAudit;
  if (audit) {
    if (audit.paused) {
      persistentRed = true;
      promote("Red", "AuthorityMutation", 60, "Token-2022 mint is currently paused");
    }
    if (
      input.previousSnapshotHash &&
      audit.snapshotHash &&
      input.previousSnapshotHash !== audit.snapshotHash
    ) {
      promote("Red", "AuthorityMutation", 55, "Live on-chain mint authority or extension mutated");
    }
    // Empirically gated on unverified assets: regulated CoinGecko-listed RWAs (e.g. SPCX) legitimately carry compliance extensions
    if (isUnverified) {
      if (audit.permanentDelegate) {
        persistentRed = true;
        promote("Red", "AuthorityMutation", 55, "Token-2022 PermanentDelegate can drain holder balances");
      }
      if (audit.transferHookProgram) {
        persistentRed = true;
        promote("Red", "AuthorityMutation", 50, "Token-2022 TransferHook program can block sells");
      }
      if (audit.defaultAccountStateFrozen) {
        persistentRed = true;
        promote("Red", "AuthorityMutation", 45, "Token-2022 DefaultAccountState is Frozen");
      }
      if (audit.transferFeeBps >= 500) {
        persistentRed = true;
        promote(
          "Red",
          "AuthorityMutation",
          45,
          `High Token-2022 transfer fee (${(audit.transferFeeBps / 100).toFixed(1)}%)`,
        );
      }
      if (audit.freezeAuthority) {
        promote("Amber", "AuthorityMutation", 25, "Unverified token retains active freeze authority");
      }
      if (audit.mintAuthority) {
        promote("Amber", "AuthorityMutation", 20, "Unverified token retains active mint authority");
      }
      if (audit.transferFeeAuthority) {
        promote("Amber", "AuthorityMutation", 20, "Mutable Token-2022 transfer fee authority");
      }
      if (audit.mintCloseAuthority) {
        promote("Amber", "AuthorityMutation", 15, "Token-2022 MintCloseAuthority is enabled");
      }
    }
  }

  const primaryReserve = input.primaryPoolReserveUsd ?? 0;
  const peakPrimary = Math.max(input.peakPrimaryReserve15mUsd ?? 0, primaryReserve);
  if (peakPrimary >= 5000) {
    const dropPct = ((peakPrimary - primaryReserve) / peakPrimary) * 100;
    if (dropPct >= 40 || primaryReserve < 2500) {
      promote(
        "Red",
        "LpDrain",
        55,
        `Primary pool liquidity dropped ${dropPct.toFixed(1)}% ($${Math.round(peakPrimary)} -> $${Math.round(primaryReserve)})`,
      );
    } else if (dropPct >= 20) {
      promote(
        "Amber",
        "LpDrain",
        30,
        `Primary pool liquidity dropped ${dropPct.toFixed(1)}% in 15m`,
      );
    }
  }
  const totalReserve = input.totalReserveUsd ?? 0;
  const peakTotal = Math.max(input.peakTotalReserve15mUsd ?? 0, totalReserve);
  if (peakTotal >= 5000) {
    const totalDropPct = ((peakTotal - totalReserve) / peakTotal) * 100;
    if (totalDropPct >= 25) {
      promote(
        "Amber",
        "LpDrain",
        25,
        `Total token reserve dropped ${totalDropPct.toFixed(1)}% in 15m`,
      );
    }
  }

  // Stage 1: Empirical Pre-Entry / Pre-Peak Trap Signals (Sybil wash-farm & holder exodus)
  const holderStats = analyzeHoldersSeries(input.holdersSeries);
  const tapeStats = analyzeTradeTapeBotSignals(input.rawTradeVolumesUsd);
  const isFreshPool =
    input.gtScoreCreation === null ||
    input.gtScoreCreation === undefined ||
    input.gtScoreCreation < 50;
  const h24Vol = input.h24VolumeUsd ?? 0;
  const effectiveHolderDd =
    typeof input.holderDrawdownPct === "number"
      ? input.holderDrawdownPct
      : holderStats.holderDrawdownPct;
  const effectivePeakHolders =
    typeof input.holderPeakCount === "number"
      ? input.holderPeakCount
      : holderStats.peakHolders;
  const derivedFrozenSybil =
    isFreshPool &&
    holderStats.frozenDelta4 !== null &&
    holderStats.frozenDelta4 <= 2 &&
    (holderStats.currentHolders ?? 0) >= 500 &&
    h24Vol >= 100_000;
  const frozenSybil = Boolean(input.frozenSybilHolders) || derivedFrozenSybil;
  const botTapeConfirmed =
    tapeStats.tradeCount >= 50 && (tapeStats.dustPct >= 85 || tapeStats.clipBot);

  if (frozenSybil && (botTapeConfirmed || Boolean(input.frozenSybilHolders))) {
    promote(
      "Red",
      "InsiderDump",
      55,
      `Sybil wash-farm trap: holder count frozen on high volume with ${tapeStats.tradeCount >= 50 ? `${Math.round(tapeStats.dustPct)}% micro/bot trades` : "bot-like tape"}`,
    );
  }
  if (
    typeof effectiveHolderDd === "number" &&
    (effectivePeakHolders === null || effectivePeakHolders >= 200)
  ) {
    if (effectiveHolderDd <= -50) {
      promote(
        "Red",
        "InsiderDump",
        55,
        `Severe holder exodus: holder count collapsed ${Math.abs(effectiveHolderDd).toFixed(1)}% from peak`,
      );
    } else if (effectiveHolderDd <= -25) {
      promote(
        "Amber",
        "InsiderDump",
        30,
        `Holder exodus: holder count fell ${Math.abs(effectiveHolderDd).toFixed(1)}% from peak`,
      );
    }
  }
  if (tapeStats.clipBot && isUnverified && isFreshPool && !frozenSybil) {
    promote(
      "Amber",
      "InsiderDump",
      25,
      "Uniform-size wash bot detected on recent trade tape",
    );
  }

  const wsBvo = input.wsM5BuyVolumeUsd;
  const wsSvo = input.wsM5SellVolumeUsd;
  if (typeof wsSvo === "number" && typeof wsBvo === "number" && wsSvo >= 5000) {
    if (
      wsSvo >= 5 * Math.max(wsBvo, 1) &&
      primaryReserve > 0 &&
      (input.maxSingleSellUsd ?? 0) >= 0.1 * primaryReserve
    ) {
      promote("Red", "InsiderDump", 50, "5x sell imbalance with >=10% pool-reserve whale dump");
    } else if (wsSvo >= 3 * Math.max(wsBvo, 1)) {
      promote("Amber", "InsiderDump", 25, "Live 5m sell volume >= 3x buy volume");
    }
  }

  if (
    isUnverified &&
    typeof input.top10HolderPct === "number" &&
    input.top10HolderPct >= 50 &&
    (input.priceChange24hPct ?? 0) <= -10
  ) {
    promote(
      "Amber",
      "InsiderDump",
      20,
      `Top-10 holders control ${input.top10HolderPct.toFixed(1)}% during selloff`,
    );
  }

  // Stage 2: Rolling 5m Velocity & Rolling 15m Drawdown
  const price = input.priceUsd ?? 0;
  const peakPrice5m = Math.max(input.peakPrice5mUsd ?? 0, price);
  const ringDrop5m =
    typeof input.peakPrice5mUsd === "number" && peakPrice5m > 0 && price > 0
      ? ((peakPrice5m - price) / peakPrice5m) * 100
      : 0;
  const pctDrop5m =
    typeof input.priceChangeM5Pct === "number" && input.priceChangeM5Pct < 0
      ? -input.priceChangeM5Pct
      : 0;
  const priceDrop5m = Math.max(ringDrop5m, pctDrop5m);
  if (priceDrop5m >= 12) {
    promote("Amber", "Drawdown", 28, `Fast 5m velocity drop (-${priceDrop5m.toFixed(1)}%)`);
  }

  const peakPrice15m = Math.max(input.peakPrice15mUsd ?? 0, price);
  const ringDrop15m =
    typeof input.peakPrice15mUsd === "number" && peakPrice15m > 0 && price > 0
      ? ((peakPrice15m - price) / peakPrice15m) * 100
      : 0;
  const pctDrop15m =
    typeof input.priceChangeM15Pct === "number" && input.priceChangeM15Pct < 0
      ? -input.priceChangeM15Pct
      : 0;
  const priceDrop15m = Math.max(ringDrop15m, pctDrop15m);
  if (priceDrop15m >= 30) {
    promote("Red", "Drawdown", 45, `Price plunged ${priceDrop15m.toFixed(1)}% in 15m`);
  } else if (priceDrop15m >= 15) {
    promote("Amber", "Drawdown", 25, `Price dropped ${priceDrop15m.toFixed(1)}% in 15m`);
  }
  const change24h = input.priceChange24hPct ?? 0;
  if (change24h <= -50) {
    promote("Red", "Drawdown", 40, `24h drawdown ${change24h.toFixed(1)}%`);
  } else if (change24h <= -30) {
    promote("Amber", "Drawdown", 20, `24h drawdown ${change24h.toFixed(1)}%`);
  }

  return {
    severity,
    trigger,
    score: Math.min(100, score),
    reasons,
    persistentRed,
    exempt: false,
  };
}
