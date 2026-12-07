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

export interface ThreatEvalInput {
  readonly mint: string;
  readonly mintAudit?: MintSecurityAudit | null;
  readonly previousSnapshotHash?: string | null;
  readonly coingeckoCoinId?: string | null;
  readonly gtScore?: number | null;
  readonly primaryPoolReserveUsd?: number;
  readonly peakPrimaryReserve15mUsd?: number;
  readonly totalReserveUsd?: number;
  readonly peakTotalReserve15mUsd?: number;
  readonly priceUsd?: number;
  readonly peakPrice15mUsd?: number;
  readonly priceChange24hPct?: number;
  readonly m5Buys?: number;
  readonly m5Sells?: number;
  readonly m5VolumeUsd?: number;
  readonly wsM5BuyVolumeUsd?: number | null;
  readonly wsM5SellVolumeUsd?: number | null;
  readonly maxSingleSellUsd?: number;
  readonly top10HolderPct?: number | null;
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
    if (audit.permanentDelegate) {
      persistentRed = true;
      promote("Red", "AuthorityMutation", 55, "Token-2022 PermanentDelegate can drain holder balances");
    }
    if (audit.transferHookProgram) {
      persistentRed = true;
      promote("Red", "AuthorityMutation", 50, "Token-2022 TransferHook program can block sells");
    }
    if (audit.paused) {
      persistentRed = true;
      promote("Red", "AuthorityMutation", 60, "Token-2022 mint is currently paused");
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
    if (
      input.previousSnapshotHash &&
      audit.snapshotHash &&
      input.previousSnapshotHash !== audit.snapshotHash
    ) {
      promote("Red", "AuthorityMutation", 55, "Live on-chain mint authority or extension mutated");
    }
    if (isUnverified) {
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
  } else {
    const buys = input.m5Buys ?? 0;
    const sells = input.m5Sells ?? 0;
    const m5Vol = input.m5VolumeUsd ?? 0;
    if (sells >= 10 && sells >= 3 * Math.max(buys, 1) && m5Vol >= 5000) {
      promote("Amber", "InsiderDump", 25, `5m sell surge (${sells} sells vs ${buys} buys)`);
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

  const price = input.priceUsd ?? 0;
  const peakPrice = Math.max(input.peakPrice15mUsd ?? 0, price);
  if (peakPrice > 0 && price > 0) {
    const priceDrop15m = ((peakPrice - price) / peakPrice) * 100;
    if (priceDrop15m >= 30) {
      promote("Red", "Drawdown", 45, `Price plunged ${priceDrop15m.toFixed(1)}% in 15m`);
    } else if (priceDrop15m >= 15) {
      promote("Amber", "Drawdown", 25, `Price dropped ${priceDrop15m.toFixed(1)}% in 15m`);
    }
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
