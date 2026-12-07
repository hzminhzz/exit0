import { Effect, Exit } from "effect";
import { describe, expect, it } from "vitest";
import {
  authenticateMonitor,
  authenticateSystem,
  authenticateWalletOwner,
  allowsMainnetBroadcast,
  allowsThreatSimulation,
  EXEMPT_BLUECHIP_MINTS,
  SAFE_HARBOR_MINTS,
  ShieldRegistry,
} from "../src/index.ts";

const WALLET = "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS";
const DRILL_WALLET = `drill:${WALLET}`;
const MINT = "8TiMkgvsrat9tM2esko8zVTt99LZLpefUM4SnZaziXaQ";
const DEC_2026_UNIX = 1796620000;

// spec/index.md, "Story: Monitor and escalate threats"
describe("Story: Monitor and escalate threats", () => {
  it("accepts real Unix seconds, enforces Monitor sender auth, blocks repeat spam inside cooldown, and overrides on escalation", async () => {
    const program = Effect.gen(function* () {
      const registry = yield* ShieldRegistry;
      const monitor = authenticateMonitor();
      const owner = authenticateWalletOwner();

      expect(EXEMPT_BLUECHIP_MINTS.has("2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo")).toBe(true);
      expect(EXEMPT_BLUECHIP_MINTS.has(SAFE_HARBOR_MINTS.Usdc)).toBe(true);

      const s0 = yield* registry.get(WALLET, MINT);
      expect(s0.epoch).toBe(1);
      expect(s0.shield.status).toBe("Green");
      expect(s0.shield.alertCount).toBe(0);

      const unauthorizedWarn = yield* Effect.exit(
        registry.receive(
          WALLET,
          MINT,
          { type: "warn", trigger: "Drawdown", now: DEC_2026_UNIX },
          owner,
        ),
      );
      expect(Exit.isFailure(unauthorizedWarn)).toBe(true);

      const s1 = yield* registry.send(
        WALLET,
        MINT,
        { type: "warn", trigger: "Drawdown", now: DEC_2026_UNIX },
        monitor,
      );
      expect(s1.shield.status).toBe("Amber");
      expect(s1.shield.alertCount).toBe(1);
      expect(s1.shield.clock).toBe(DEC_2026_UNIX);

      const spam = yield* Effect.exit(
        registry.send(
          WALLET,
          MINT,
          { type: "warn", trigger: "Drawdown", now: DEC_2026_UNIX + 120 },
          monitor,
        ),
      );
      expect(Exit.isFailure(spam)).toBe(true);

      const s2 = yield* registry.send(
        WALLET,
        MINT,
        { type: "escalateRed", trigger: "LpDrain", now: DEC_2026_UNIX + 121 },
        monitor,
      );
      expect(s2.shield.status).toBe("Red");
      expect(s2.shield.alertCount).toBe(2);

      const s3 = yield* registry.send(
        WALLET,
        MINT,
        { type: "escalateRed", trigger: "AuthorityMutation", now: DEC_2026_UNIX + 130 },
        monitor,
      );
      expect(s3.shield.alertCount).toBe(3);

      const s4 = yield* registry.send(
        WALLET,
        MINT,
        { type: "escalateRed", trigger: "AuthorityMutation", now: DEC_2026_UNIX + 430 },
        monitor,
      );
      expect(s4.shield.alertCount).toBe(4);

      const s5 = yield* registry.send(
        WALLET,
        MINT,
        { type: "recover", now: DEC_2026_UNIX + 500 },
        monitor,
      );
      expect(s5.shield.status).toBe("Green");

      const listed = yield* registry.listForWallet(WALLET);
      expect(listed).toHaveLength(1);
      expect(listed[0]?.mint).toBe(MINT);
      expect(listed[0]?.epoch).toBe(1);
    }).pipe(Effect.provide(ShieldRegistry.layer));

    await Effect.runPromise(program);
  });
});

// spec/index.md, "Story: Emergency Slide-to-Eject to Safe Harbor"
describe("Story: Emergency Slide-to-Eject to Safe Harbor", () => {
  it("enforces actor permissions, locks Ejecting on session-closed for System reconciliation, rolls PositionEpoch after Ejected, and isolates drill namespace", async () => {
    const program = Effect.gen(function* () {
      const registry = yield* ShieldRegistry;
      const monitor = authenticateMonitor();
      const owner = authenticateWalletOwner();
      const system = authenticateSystem();

      expect(SAFE_HARBOR_MINTS.Usdc).toBe("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
      expect(SAFE_HARBOR_MINTS.Usdy).toBe("A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6");

      const fromGreen = yield* Effect.exit(
        registry.send(
          WALLET,
          MINT,
          {
            type: "beginEject",
            target: "Usdc",
            quoteExpiresAt: DEC_2026_UNIX + 120,
            now: DEC_2026_UNIX,
          },
          owner,
        ),
      );
      expect(Exit.isFailure(fromGreen)).toBe(true);

      yield* registry.send(
        WALLET,
        MINT,
        { type: "escalateRed", trigger: "LpDrain", now: DEC_2026_UNIX },
        monitor,
      );

      const monitorCannotEject = yield* Effect.exit(
        registry.receive(
          WALLET,
          MINT,
          {
            type: "beginEject",
            target: "Usdc",
            quoteExpiresAt: DEC_2026_UNIX + 120,
            now: DEC_2026_UNIX + 5,
          },
          monitor,
        ),
      );
      expect(Exit.isFailure(monitorCannotEject)).toBe(true);

      const ejecting = yield* registry.send(
        WALLET,
        MINT,
        {
          type: "beginEject",
          target: "Usdy",
          quoteExpiresAt: DEC_2026_UNIX + 120,
          now: DEC_2026_UNIX + 10,
        },
        owner,
      );
      expect(ejecting.shield.status).toBe("Ejecting");
      expect(ejecting.shield.ejectTarget).toBe("Usdy");

      const ownerCannotConfirm = yield* Effect.exit(
        registry.receive(WALLET, MINT, { type: "confirmEject", now: DEC_2026_UNIX + 12 }, owner),
      );
      expect(Exit.isFailure(ownerCannotConfirm)).toBe(true);

      const ownerAbort = yield* registry.send(
        WALLET,
        MINT,
        { type: "abortEject", now: DEC_2026_UNIX + 15 },
        owner,
      );
      expect(ownerAbort.shield.status).toBe("Red");
      expect(ownerAbort.shield.ejectTarget).toBe("NoTarget");

      yield* registry.send(
        WALLET,
        MINT,
        {
          type: "beginEject",
          target: "Gldx",
          quoteExpiresAt: DEC_2026_UNIX + 140,
          now: DEC_2026_UNIX + 20,
        },
        owner,
      );

      const uncertain = yield* registry.markSessionUncertain(WALLET, MINT);
      expect(uncertain.sessionUncertain).toBe(true);

      const blockedOwnerAbort = yield* Effect.exit(
        registry.send(WALLET, MINT, { type: "abortEject", now: DEC_2026_UNIX + 25 }, owner),
      );
      expect(Exit.isFailure(blockedOwnerAbort)).toBe(true);

      const systemAbort = yield* registry.send(
        WALLET,
        MINT,
        { type: "abortEject", now: DEC_2026_UNIX + 30 },
        system,
      );
      expect(systemAbort.shield.status).toBe("Red");
      expect(systemAbort.sessionUncertain).toBe(false);

      yield* registry.send(
        WALLET,
        MINT,
        {
          type: "beginEject",
          target: "Xaut0",
          quoteExpiresAt: DEC_2026_UNIX + 160,
          now: DEC_2026_UNIX + 40,
        },
        owner,
      );
      const settled = yield* registry.send(
        WALLET,
        MINT,
        { type: "confirmEject", now: DEC_2026_UNIX + 55 },
        system,
      );
      expect(settled.shield.status).toBe("Ejected");
      expect(settled.shield.ejectTarget).toBe("NoTarget");

      const postEject = yield* Effect.exit(
        registry.send(
          WALLET,
          MINT,
          { type: "escalateRed", trigger: "InsiderDump", now: DEC_2026_UNIX + 400 },
          monitor,
        ),
      );
      expect(Exit.isFailure(postEject)).toBe(true);

      const epoch2 = yield* registry.startNextEpoch(WALLET, MINT);
      expect(epoch2.epoch).toBe(2);
      expect(epoch2.shield.status).toBe("Green");

      const badHydrate = yield* Effect.exit(
        registry.hydrate(WALLET, MINT, 3, {
          status: "Green",
          lastAlertAt: 100,
          lastTrigger: "NoTrigger",
          alertCount: -1,
          ejectTarget: "NoTarget",
          quoteExpiresAt: 0,
          clock: 50,
        }),
      );
      expect(Exit.isFailure(badHydrate)).toBe(true);

      const drillAlert = yield* registry.send(
        DRILL_WALLET,
        MINT,
        { type: "escalateRed", trigger: "LpDrain", now: DEC_2026_UNIX + 500 },
        monitor,
      );
      expect(drillAlert.shield.status).toBe("Red");
      expect(drillAlert.shield.alarm).toBe("Siren");
      const realStillGreen = yield* registry.get(WALLET, MINT);
      expect(realStillGreen.shield.status).toBe("Green");
      expect(realStillGreen.shield.alarm).toBe("Silent");
      expect(realStillGreen.epoch).toBe(2);
    }).pipe(Effect.provide(ShieldRegistry.layer));

    await Effect.runPromise(program);
  });
});

// spec/index.md, "Story: Aggressive emergency alarm and safe simulation"
describe("Story: Aggressive emergency alarm and safe simulation", () => {
  it("arms Siren on RED, enforces WalletOwner ack without clearing RED, silences on eject, restores Banner on abort, and enforces portfolio execution safety laws", async () => {
    expect(allowsThreatSimulation("Live")).toBe(false);
    expect(allowsThreatSimulation("Synthetic")).toBe(true);
    expect(allowsThreatSimulation("Shadow")).toBe(true);

    expect(allowsMainnetBroadcast("Live", false)).toBe(true);
    expect(allowsMainnetBroadcast("Live", true)).toBe(false);
    expect(allowsMainnetBroadcast("Synthetic", false)).toBe(false);
    expect(allowsMainnetBroadcast("Shadow", false)).toBe(false);

    const program = Effect.gen(function* () {
      const registry = yield* ShieldRegistry;
      const monitor = authenticateMonitor();
      const owner = authenticateWalletOwner();
      const system = authenticateSystem();

      const warned = yield* registry.send(
        WALLET,
        MINT,
        { type: "warn", trigger: "Drawdown", now: DEC_2026_UNIX },
        monitor,
      );
      expect(warned.shield.alarm).toBe("Banner");
      expect(warned.shield.pushCount).toBe(1);

      const red = yield* registry.send(
        WALLET,
        MINT,
        { type: "escalateRed", trigger: "LpDrain", now: DEC_2026_UNIX + 5 },
        monitor,
      );
      expect(red.shield.status).toBe("Red");
      expect(red.shield.alarm).toBe("Siren");
      expect(red.shield.pushCount).toBe(2);

      const unauthorizedAck = yield* Effect.exit(
        registry.receive(
          WALLET,
          MINT,
          { type: "acknowledgeAlarm", now: DEC_2026_UNIX + 6 },
          monitor,
        ),
      );
      expect(Exit.isFailure(unauthorizedAck)).toBe(true);

      const acked = yield* registry.send(
        WALLET,
        MINT,
        { type: "acknowledgeAlarm", now: DEC_2026_UNIX + 7 },
        owner,
      );
      expect(acked.shield.status).toBe("Red");
      expect(acked.shield.alarm).toBe("Silent");
      expect(acked.shield.alarmAckAt).toBe(DEC_2026_UNIX + 7);
      expect(acked.shield.pushCount).toBe(2);

      const doubleAck = yield* Effect.exit(
        registry.send(WALLET, MINT, { type: "acknowledgeAlarm", now: DEC_2026_UNIX + 8 }, owner),
      );
      expect(Exit.isFailure(doubleAck)).toBe(true);

      const reSiren = yield* registry.send(
        WALLET,
        MINT,
        { type: "escalateRed", trigger: "AuthorityMutation", now: DEC_2026_UNIX + 9 },
        monitor,
      );
      expect(reSiren.shield.alarm).toBe("Siren");
      expect(reSiren.shield.pushCount).toBe(3);

      const ejecting = yield* registry.send(
        WALLET,
        MINT,
        {
          type: "beginEject",
          target: "Usdc",
          quoteExpiresAt: DEC_2026_UNIX + 130,
          now: DEC_2026_UNIX + 10,
        },
        owner,
      );
      expect(ejecting.shield.alarm).toBe("Silent");

      const aborted = yield* registry.send(
        WALLET,
        MINT,
        { type: "abortEject", now: DEC_2026_UNIX + 20 },
        system,
      );
      expect(aborted.shield.status).toBe("Red");
      expect(aborted.shield.alarm).toBe("Banner");
    }).pipe(Effect.provide(ShieldRegistry.layer));

    await Effect.runPromise(program);
  });
});
