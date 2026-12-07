import { Context, Effect, Layer, Ref } from "effect";
import type { Sender } from "../gen/_machine.ts";
import {
  admits,
  allowsMainnetBroadcast,
  allowsThreatSimulation,
  decodeState,
  initial,
  inv,
  Machine,
  machineOver,
  NotAnEvent,
  NotAState,
  parseState,
  Rejected,
  type Actor,
  type AlarmState,
  type Event,
  type PortfolioMode,
  type SafeHarbor,
  type Shield,
  type Status,
  type Trigger,
} from "../gen/index.effect.ts";
import {
  authenticateActor,
  authenticateMonitor,
  authenticateSystem,
  authenticateWalletOwner,
} from "./actors.auth.ts";

export {
  admits,
  authenticateActor,
  authenticateMonitor,
  authenticateSystem,
  authenticateWalletOwner,
  allowsMainnetBroadcast,
  allowsThreatSimulation,
  decodeState,
  initial,
  inv,
  NotAnEvent,
  NotAState,
  parseState,
  Rejected,
  type Actor,
  type AlarmState,
  type Event,
  type PortfolioMode,
  type SafeHarbor,
  type Sender,
  type Shield,
  type Status,
  type Trigger,
};

export const SAFE_HARBOR_MINTS: Record<Exclude<SafeHarbor, "NoTarget">, string> = {
  Usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  Usdy: "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6",
  Gldx: "Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re",
  Xaut0: "AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P",
};

export const EXEMPT_BLUECHIP_MINTS: ReadonlySet<string> = new Set([
  "11111111111111111111111111111111",
  "So11111111111111111111111111111111111111112",
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA",
  "AvZZF1YaZDziPY2RCK4oJrRVrbN3mTD9NL24hPeaZeUj",
  "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6",
  "Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re",
  "AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P",
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So",
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1",
  "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v",
]);

export interface PositionEpochSnapshot {
  readonly wallet: string;
  readonly mint: string;
  readonly epoch: number;
  readonly shield: Shield;
  readonly sessionUncertain: boolean;
}

interface EpochEntry {
  readonly epoch: number;
  readonly machine: Machine.Shape;
  readonly sessionUncertain: Ref.Ref<boolean>;
}

export interface ShieldRegistryShape {
  readonly get: (wallet: string, mint: string) => Effect.Effect<PositionEpochSnapshot>;
  readonly send: <E extends Event>(
    wallet: string,
    mint: string,
    event: E,
    by: Sender<(typeof admits)[E["type"]][number]>,
  ) => Effect.Effect<PositionEpochSnapshot, Rejected>;
  readonly receive: (
    wallet: string,
    mint: string,
    input: unknown,
    by: Sender<Actor>,
  ) => Effect.Effect<PositionEpochSnapshot, NotAnEvent | Rejected>;
  readonly markSessionUncertain: (
    wallet: string,
    mint: string,
  ) => Effect.Effect<PositionEpochSnapshot>;
  readonly startNextEpoch: (
    wallet: string,
    mint: string,
  ) => Effect.Effect<PositionEpochSnapshot>;
  readonly hydrate: (
    wallet: string,
    mint: string,
    epoch: number,
    rawState: unknown,
    sessionUncertain?: boolean,
  ) => Effect.Effect<PositionEpochSnapshot, NotAState>;
  readonly listForWallet: (
    wallet: string,
  ) => Effect.Effect<ReadonlyArray<PositionEpochSnapshot>>;
}

export class ShieldRegistry extends Context.Service<ShieldRegistry, ShieldRegistryShape>()(
  "@exit0/shield-machine/ShieldRegistry",
) {
  static readonly layer: Layer.Layer<ShieldRegistry> = Layer.effect(
    ShieldRegistry,
    Effect.gen(function* () {
      const activeEpochs = yield* Ref.make(new Map<string, number>());
      const entries = yield* Ref.make(new Map<string, EpochEntry>());

      const pairKey = (wallet: string, mint: string) => `${wallet}:${mint}`;
      const epochKey = (wallet: string, mint: string, epoch: number) =>
        `${wallet}:${mint}:${epoch}`;

      const createEpochEntry = (
        wallet: string,
        mint: string,
        epoch: number,
        start: Shield,
        uncertain: boolean,
      ) =>
        Effect.gen(function* () {
          const stateRef = yield* Ref.make<Shield>(start);
          const sessionUncertain = yield* Ref.make<boolean>(uncertain);
          const created = yield* machineOver(
            () => Ref.get(stateRef),
            (next) => Ref.set(stateRef, next),
          );
          const entry: EpochEntry = { epoch, machine: created, sessionUncertain };
          const ek = epochKey(wallet, mint, epoch);
          yield* Ref.update(entries, (prev) => {
            const next = new Map(prev);
            next.set(ek, entry);
            return next;
          });
          const pk = pairKey(wallet, mint);
          yield* Ref.update(activeEpochs, (prev) => {
            const next = new Map(prev);
            next.set(pk, epoch);
            return next;
          });
          return entry;
        });

      const getOrCreateActive = (wallet: string, mint: string) =>
        Effect.gen(function* () {
          const pk = pairKey(wallet, mint);
          const epochMap = yield* Ref.get(activeEpochs);
          const epoch = epochMap.get(pk) ?? 1;
          const ek = epochKey(wallet, mint, epoch);
          const entryMap = yield* Ref.get(entries);
          const existing = entryMap.get(ek);
          if (existing !== undefined) return existing;
          return yield* createEpochEntry(wallet, mint, epoch, initial, false);
        });

      const snapshotOf = (wallet: string, mint: string, entry: EpochEntry) =>
        Effect.gen(function* () {
          const shield = yield* entry.machine.get();
          const sessionUncertain = yield* Ref.get(entry.sessionUncertain);
          return {
            wallet,
            mint,
            epoch: entry.epoch,
            shield,
            sessionUncertain,
          } satisfies PositionEpochSnapshot;
        });

      return ShieldRegistry.of({
        get: (wallet, mint) =>
          Effect.flatMap(getOrCreateActive(wallet, mint), (entry) =>
            snapshotOf(wallet, mint, entry),
          ),
        send: (wallet, mint, event, by) =>
          Effect.gen(function* () {
            const entry = yield* getOrCreateActive(wallet, mint);
            const uncertain = yield* Ref.get(entry.sessionUncertain);
            if (uncertain && event.type === "abortEject" && by === "WalletOwner") {
              const current = yield* entry.machine.get();
              return yield* Effect.fail(new Rejected({ event, state: current, by }));
            }
            const nextShield = yield* entry.machine.send(event, by);
            if (nextShield.status !== "Ejecting") {
              yield* Ref.set(entry.sessionUncertain, false);
            }
            return yield* snapshotOf(wallet, mint, entry);
          }),
        receive: (wallet, mint, input, by) =>
          Effect.gen(function* () {
            const entry = yield* getOrCreateActive(wallet, mint);
            const uncertain = yield* Ref.get(entry.sessionUncertain);
            const isOwnerAbort =
              uncertain &&
              by === "WalletOwner" &&
              typeof input === "object" &&
              input !== null &&
              "type" in input &&
              input.type === "abortEject";
            if (isOwnerAbort) {
              const current = yield* entry.machine.get();
              const nowValue =
                "now" in input && typeof input.now === "number" ? input.now : current.clock;
              return yield* Effect.fail(
                new Rejected({
                  event: { type: "abortEject", now: nowValue },
                  state: current,
                  by,
                }),
              );
            }
            const nextShield = yield* entry.machine.receive(input, by);
            if (nextShield.status !== "Ejecting") {
              yield* Ref.set(entry.sessionUncertain, false);
            }
            return yield* snapshotOf(wallet, mint, entry);
          }),
        markSessionUncertain: (wallet, mint) =>
          Effect.gen(function* () {
            const entry = yield* getOrCreateActive(wallet, mint);
            const current = yield* entry.machine.get();
            if (current.status === "Ejecting") {
              yield* Ref.set(entry.sessionUncertain, true);
            }
            return yield* snapshotOf(wallet, mint, entry);
          }),
        startNextEpoch: (wallet, mint) =>
          Effect.gen(function* () {
            const entry = yield* getOrCreateActive(wallet, mint);
            const current = yield* entry.machine.get();
            if (current.status !== "Ejected") {
              return yield* snapshotOf(wallet, mint, entry);
            }
            const nextEntry = yield* createEpochEntry(
              wallet,
              mint,
              entry.epoch + 1,
              initial,
              false,
            );
            return yield* snapshotOf(wallet, mint, nextEntry);
          }),
        hydrate: (wallet, mint, epoch, rawState, sessionUncertain = false) =>
          Effect.gen(function* () {
            const decoded = yield* decodeState(rawState);
            const uncertain = decoded.status === "Ejecting" ? sessionUncertain : false;
            const entry = yield* createEpochEntry(wallet, mint, epoch, decoded, uncertain);
            return yield* snapshotOf(wallet, mint, entry);
          }),
        listForWallet: (wallet) =>
          Effect.gen(function* () {
            const prefix = `${wallet}:`;
            const epochMap = yield* Ref.get(activeEpochs);
            const entryMap = yield* Ref.get(entries);
            const results: Array<PositionEpochSnapshot> = [];
            for (const [pk, epoch] of epochMap.entries()) {
              if (!pk.startsWith(prefix)) continue;
              const mint = pk.slice(prefix.length);
              const entry = entryMap.get(epochKey(wallet, mint, epoch));
              if (entry !== undefined) {
                results.push(yield* snapshotOf(wallet, mint, entry));
              }
            }
            return results;
          }),
      });
    }),
  );
}
