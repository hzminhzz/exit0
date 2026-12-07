import { describe, expect, it } from "vitest";
import { evaluateThreat, type MintSecurityAudit } from "../src/cf/risk.ts";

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
describe("Exit0 Phase 2 deterministic risk evaluator (Q10)", () => {
  it("exempts blue-chip allowlist assets like PYUSD even with PermanentDelegate", () => {
    const res = evaluateThreat({
      mint: PYUSD_MINT,
      mintAudit: { ...CLEAN_AUDIT, mint: PYUSD_MINT, permanentDelegate: "PyusdDelegate1111111111111111111111111111111" },
    });
    expect(res.exempt).toBe(true);
    expect(res.severity).toBe("Green");
    expect(res.trigger).toBe("NoTrigger");
  });

  it("escalates RED on Token-2022 PermanentDelegate or live authority mutation", () => {
    const permDel = evaluateThreat({
      mint: RANDOM_MEME,
      mintAudit: { ...CLEAN_AUDIT, program: "token-2022", permanentDelegate: "EvilDelegate111111111111111111111111111111" },
    });
    expect(permDel.severity).toBe("Red");
    expect(permDel.trigger).toBe("AuthorityMutation");
    expect(permDel.persistentRed).toBe(true);

    const mutated = evaluateThreat({
      mint: RANDOM_MEME,
      mintAudit: { ...CLEAN_AUDIT, snapshotHash: "mutated-v2" },
      previousSnapshotHash: "clean-v1",
    });
    expect(mutated.severity).toBe("Red");
    expect(mutated.trigger).toBe("AuthorityMutation");
  });

  it("uses coingeckoCoinId === null / gtScore < 60 for unverified AMBER authority warnings", () => {
    const unverified = evaluateThreat({
      mint: RANDOM_MEME,
      coingeckoCoinId: null,
      gtScore: 45,
      mintAudit: { ...CLEAN_AUDIT, freezeAuthority: "FreezeAuth11111111111111111111111111111111" },
    });
    expect(unverified.severity).toBe("Amber");
    expect(unverified.trigger).toBe("AuthorityMutation");

    const verified = evaluateThreat({
      mint: RANDOM_MEME,
      coingeckoCoinId: "bonk",
      gtScore: 88,
      mintAudit: { ...CLEAN_AUDIT, freezeAuthority: "FreezeAuth11111111111111111111111111111111" },
    });
    expect(verified.severity).toBe("Green");
  });

  it("enforces $5,000 primary pool floor for LpDrain and evaluates REST vs G5 InsiderDump", () => {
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

    const restDump = evaluateThreat({
      mint: RANDOM_MEME,
      m5Buys: 3,
      m5Sells: 14,
      m5VolumeUsd: 8000,
    });
    expect(restDump.severity).toBe("Amber");
    expect(restDump.trigger).toBe("InsiderDump");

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
});
