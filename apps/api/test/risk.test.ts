import { describe, expect, it } from "vitest";
import {
  analyzeHoldersSeries,
  analyzeTradeTapeBotSignals,
  evaluateThreat,
  updateRollingWindowSamples,
  type MintSecurityAudit,
} from "../src/cf/risk.ts";

const PYUSD_MINT = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
const RANDOM_MEME = "8TiMkgvsrat9tM2esko8zVTt99LZLpefUM4SnZaziXaQ";

const CLEAN_AUDIT: MintSecurityAudit = {
  mint: RANDOM_MEME,
  program: "spl-token",
  decimals: 6,
  mintAuthority: null,
  freezeAuthority: null,
  permanentDelegate: null,
  transferHookProgram: null,
  transferFeeBps: 0,
  transferFeeAuthority: null,
  pausable: false,
  paused: false,
  defaultAccountStateFrozen: false,
  mintCloseAuthority: null,
  flags: [],
  snapshotHash: "clean-v1",
};

// packages/shield-machine/spec/index.md, "Story: Monitor and escalate threats"
describe("Exit0 deterministic risk evaluator (empirical 2-stage MVP)", () => {
  it("exempts blue-chip allowlist assets like PYUSD even with PermanentDelegate", () => {
    const res = evaluateThreat({
      mint: PYUSD_MINT,
      mintAudit: {
        ...CLEAN_AUDIT,
        mint: PYUSD_MINT,
        permanentDelegate: "PyusdDelegate1111111111111111111111111111111",
      },
    });
    expect(res.exempt).toBe(true);
    expect(res.severity).toBe("Green");
    expect(res.trigger).toBe("NoTrigger");
  });

  it("escalates RED on unverified Token-2022 PermanentDelegate or live authority mutation, without false-flagging CoinGecko-listed RWAs (SPCX)", () => {
    const permDel = evaluateThreat({
      mint: RANDOM_MEME,
      mintAudit: {
        ...CLEAN_AUDIT,
        program: "token-2022",
        permanentDelegate: "EvilDelegate111111111111111111111111111111",
      },
    });
    expect(permDel.severity).toBe("Red");
    expect(permDel.trigger).toBe("AuthorityMutation");
    expect(permDel.persistentRed).toBe(true);

    const mutated = evaluateThreat({
      mint: RANDOM_MEME,
      coingeckoCoinId: "spacex-xstock",
      gtScore: 66,
      mintAudit: { ...CLEAN_AUDIT, snapshotHash: "mutated-v2" },
      previousSnapshotHash: "clean-v1",
    });
    expect(mutated.severity).toBe("Red");
    expect(mutated.trigger).toBe("AuthorityMutation");

    // Empirical control: SPCX regulated RWA carries compliance Token-2022 extensions
    const spcx = evaluateThreat({
      mint: RANDOM_MEME,
      coingeckoCoinId: "spacex-xstock",
      gtScore: 66,
      gtScoreCreation: 100,
      mintAudit: {
        ...CLEAN_AUDIT,
        program: "token-2022",
        mintAuthority: "IssuerMint111111111111111111111111111111111",
        freezeAuthority: "IssuerFreeze1111111111111111111111111111111",
        permanentDelegate: "IssuerDel1111111111111111111111111111111111",
        transferHookProgram: "IssuerHook111111111111111111111111111111111",
        defaultAccountStateFrozen: true,
      },
    });
    expect(spcx.severity).toBe("Green");
    expect(spcx.trigger).toBe("NoTrigger");
  });

  it("uses coingeckoCoinId === null / gtScore < 60 for unverified AMBER authority warnings", () => {
    const unverified = evaluateThreat({
      mint: RANDOM_MEME,
      coingeckoCoinId: null,
      gtScore: 45,
      mintAudit: {
        ...CLEAN_AUDIT,
        freezeAuthority: "FreezeAuth11111111111111111111111111111111",
      },
    });
    expect(unverified.severity).toBe("Amber");
    expect(unverified.trigger).toBe("AuthorityMutation");

    const verified = evaluateThreat({
      mint: RANDOM_MEME,
      coingeckoCoinId: "bonk",
      gtScore: 88,
      mintAudit: {
        ...CLEAN_AUDIT,
        freezeAuthority: "FreezeAuth11111111111111111111111111111111",
      },
    });
    expect(verified.severity).toBe("Green");
  });

  it("enforces $5,000 primary pool floor for LpDrain and keeps WS G5 whale-dump trigger (while dropping dead REST count-only rule)", () => {
    const spamPool = evaluateThreat({
      mint: RANDOM_MEME,
      primaryPoolReserveUsd: 400,
      peakPrimaryReserve15mUsd: 1200,
    });
    expect(spamPool.severity).toBe("Green");

    const realRug = evaluateThreat({
      mint: RANDOM_MEME,
      primaryPoolReserveUsd: 18000,
      peakPrimaryReserve15mUsd: 40000,
    });
    expect(realRug.severity).toBe("Red");
    expect(realRug.trigger).toBe("LpDrain");

    // Falsified 0/10 REST tx-count rule must not false-trigger without flow/price evidence
    const countOnly = evaluateThreat({
      mint: RANDOM_MEME,
      m5Buys: 3,
      m5Sells: 14,
      m5VolumeUsd: 8000,
    });
    expect(countOnly.severity).toBe("Green");

    const wsWhaleDump = evaluateThreat({
      mint: RANDOM_MEME,
      primaryPoolReserveUsd: 50000,
      wsM5BuyVolumeUsd: 2000,
      wsM5SellVolumeUsd: 15000,
      maxSingleSellUsd: 7000,
    });
    expect(wsWhaleDump.severity).toBe("Red");
    expect(wsWhaleDump.trigger).toBe("InsiderDump");
  });

  it("Stage 1: catches Sybil wash-farm traps (ACR/USFF/USPR) pre-peak with 0% false positives on healthy organic PumpSwap coins (SANTAHAT)", () => {
    // ACR empirical replay: 4,330 holders frozen within Δ=1 over ~48m on $461k vol + 100% uniform ~$19 bot clips
    const acr = evaluateThreat({
      mint: RANDOM_MEME,
      coingeckoCoinId: null,
      gtScore: 53,
      gtScoreCreation: 0,
      h24VolumeUsd: 461_113,
      holdersSeries: [
        { ts: 1_000, count: 4329 },
        { ts: 1_960, count: 4330 },
        { ts: 2_920, count: 4330 },
        { ts: 3_880, count: 4330 },
      ],
      rawTradeVolumesUsd: Array.from({ length: 60 }, () => 19.2),
    });
    expect(acr.severity).toBe("Red");
    expect(acr.trigger).toBe("InsiderDump");
    expect(acr.reasons.some((r) => r.includes("Sybil wash-farm trap"))).toBe(true);

    // SANTAHAT empirical control: organic churn Δ=67, -13.7% holders, retail micro-trades (p90/p50 = 12x)
    const santahatTrades = [
      ...Array.from({ length: 50 }, () => 5.0),
      ...Array.from({ length: 10 }, () => 65.0),
    ];
    const santahat = evaluateThreat({
      mint: RANDOM_MEME,
      coingeckoCoinId: null,
      gtScore: 72,
      gtScoreCreation: 0,
      h24VolumeUsd: 2_960_000,
      holdersSeries: [
        { ts: 1_000, count: 3621 },
        { ts: 1_960, count: 3058 },
        { ts: 2_920, count: 3125 },
        { ts: 3_880, count: 3114 },
      ],
      rawTradeVolumesUsd: santahatTrades,
    });
    expect(santahat.severity).toBe("Green");
  });

  it("Stage 1: flags pre-crash Holder Exodus (LAURA -41% Amber, GTA 7 VII -98.9% Red)", () => {
    const laura = evaluateThreat({
      mint: RANDOM_MEME,
      coingeckoCoinId: null,
      gtScore: 29,
      gtScoreCreation: 0,
      holdersSeries: [
        { ts: 1_000, count: 5562 },
        { ts: 1_960, count: 4291 },
        { ts: 2_920, count: 3519 },
        { ts: 3_880, count: 3272 },
      ],
    });
    expect(laura.severity).toBe("Amber");
    expect(laura.trigger).toBe("InsiderDump");
    expect(laura.reasons.some((r) => r.includes("Holder exodus"))).toBe(true);

    const gta7 = evaluateThreat({
      mint: RANDOM_MEME,
      coingeckoCoinId: null,
      gtScore: 68,
      gtScoreCreation: 0,
      holdersSeries: [
        { ts: 1_000, count: 2952 },
        { ts: 1_960, count: 2951 },
        { ts: 2_920, count: 31 },
      ],
    });
    expect(gta7.severity).toBe("Red");
    expect(gta7.trigger).toBe("InsiderDump");
    expect(gta7.reasons.some((r) => r.includes("Severe holder exodus"))).toBe(true);
  });

  it("Stage 2: expires rolling 15m peaks properly and triggers Amber on fast 5m velocity drops (>=12%)", () => {
    // 20 minutes ago price was $1.00; now price is stable at $0.60 -> old monotonic bug would fire RED (-40%)!
    const t0 = 1_700_000_000;
    const oldSample = updateRollingWindowSamples([], t0, 1.0, 50_000, 50_000).samples;
    const after20m = updateRollingWindowSamples(oldSample, t0 + 1_200, 0.6, 50_000, 50_000);
    expect(after20m.peakPrice15mUsd).toBe(0.6);
    expect(after20m.peakPrice5mUsd).toBe(0.6);
    expect(
      evaluateThreat({
        mint: RANDOM_MEME,
        priceUsd: 0.6,
        peakPrice5mUsd: after20m.peakPrice5mUsd,
        peakPrice15mUsd: after20m.peakPrice15mUsd,
      }).severity,
    ).toBe("Green");

    // Fast 5m drop: $1.00 -> $0.86 (-14%) within 3 minutes -> Amber velocity warning
    const step1 = updateRollingWindowSamples([], t0, 1.0, 50_000, 50_000);
    const step2 = updateRollingWindowSamples(step1.samples, t0 + 180, 0.86, 48_000, 48_000);
    const velAlert = evaluateThreat({
      mint: RANDOM_MEME,
      priceUsd: 0.86,
      peakPrice5mUsd: step2.peakPrice5mUsd,
      peakPrice15mUsd: step2.peakPrice15mUsd,
    });
    expect(velAlert.severity).toBe("Amber");
    expect(velAlert.trigger).toBe("Drawdown");
    expect(velAlert.reasons.some((r) => r.includes("Fast 5m velocity drop"))).toBe(true);

    // Cold scan using priceChangeM5Pct without ring buffer also triggers Amber velocity
    const coldScanVel = evaluateThreat({
      mint: RANDOM_MEME,
      priceUsd: 0.86,
      priceChangeM5Pct: -13.5,
    });
    expect(coldScanVel.severity).toBe("Amber");
    expect(coldScanVel.trigger).toBe("Drawdown");

    // Helpers sanity
    expect(analyzeHoldersSeries([{ ts: 1, count: 100 }, { ts: 2, count: 70 }]).holderDrawdownPct).toBe(-30);
    expect(analyzeTradeTapeBotSignals(Array.from({ length: 55 }, () => 10)).clipBot).toBe(true);
  });
});
