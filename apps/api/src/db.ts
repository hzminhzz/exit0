import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { decodeState, type NotAState, type Shield } from "@exit0/shield-machine";
import { Context, Effect, Layer } from "effect";
import { AppConfig } from "./config.ts";

export interface PersistedPositionRow {
  readonly wallet: string;
  readonly mint: string;
  readonly epoch: number;
  readonly shield: Shield;
  readonly sessionUncertain: boolean;
  readonly updatedAt: number;
}

export interface Exit0DbShape {
  readonly ping: () => Effect.Effect<boolean>;
  readonly getTodayCredits: () => Effect.Effect<number>;
  readonly savePosition: (row: PersistedPositionRow) => Effect.Effect<void>;
  readonly loadActivePositions: () => Effect.Effect<
    ReadonlyArray<PersistedPositionRow>,
    NotAState
  >;
}

const SCHEMA_SQL = `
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
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (wallet, mint, epoch)
);

CREATE TABLE IF NOT EXISTS credit_usage (
  day_utc TEXT PRIMARY KEY,
  credits_used REAL NOT NULL DEFAULT 0
);
`;

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export class Exit0Db extends Context.Service<Exit0Db, Exit0DbShape>()("@exit0/api/Exit0Db") {
  static readonly layer: Layer.Layer<Exit0Db, never, AppConfig> = Layer.effect(
    Exit0Db,
    Effect.gen(function* () {
      const cfg = yield* AppConfig;
      const db = yield* Effect.acquireRelease(
        Effect.sync(() => {
          if (cfg.sqlitePath !== ":memory:") {
            mkdirSync(dirname(cfg.sqlitePath), { recursive: true });
          }
          const instance = new DatabaseSync(cfg.sqlitePath);
          instance.exec("PRAGMA journal_mode = WAL;");
          instance.exec("PRAGMA busy_timeout = 5000;");
          instance.exec("PRAGMA foreign_keys = ON;");
          instance.exec(SCHEMA_SQL);
          return instance;
        }),
        (instance) =>
          Effect.sync(() => {
            instance.close();
          }),
      );

      const pingStmt = db.prepare("SELECT 1 AS ok");
      const getCreditsStmt = db.prepare("SELECT credits_used FROM credit_usage WHERE day_utc = ?");
      const upsertPosStmt = db.prepare(`
        INSERT INTO shield_positions (wallet, mint, epoch, state_json, session_uncertain, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(wallet, mint, epoch) DO UPDATE SET
          state_json = excluded.state_json,
          session_uncertain = excluded.session_uncertain,
          updated_at = excluded.updated_at
      `);
      const loadActiveStmt = db.prepare(`
        SELECT p.wallet, p.mint, p.epoch, p.state_json, p.session_uncertain, p.updated_at
        FROM shield_positions p
        INNER JOIN (
          SELECT wallet, mint, MAX(epoch) AS max_epoch
          FROM shield_positions
          GROUP BY wallet, mint
        ) latest
          ON p.wallet = latest.wallet
         AND p.mint = latest.mint
         AND p.epoch = latest.max_epoch
      `);

      return Exit0Db.of({
        ping: () =>
          Effect.sync(() => {
            const row = pingStmt.get() as { ok?: number } | undefined;
            return row?.ok === 1;
          }),
        getTodayCredits: () =>
          Effect.sync(() => {
            const row = getCreditsStmt.get(todayUtc()) as { credits_used?: number } | undefined;
            return row?.credits_used ?? 0;
          }),
        savePosition: (row) =>
          Effect.sync(() => {
            upsertPosStmt.run(
              row.wallet,
              row.mint,
              row.epoch,
              JSON.stringify(row.shield),
              row.sessionUncertain ? 1 : 0,
              row.updatedAt,
            );
          }),
        loadActivePositions: () =>
          Effect.gen(function* () {
            const rawRows = loadActiveStmt.all() as Array<{
              wallet: string;
              mint: string;
              epoch: number;
              state_json: string;
              session_uncertain: number;
              updated_at: number;
            }>;
            const decodedRows: Array<PersistedPositionRow> = [];
            for (const raw of rawRows) {
              const parsedJson: unknown = yield* Effect.try({
                try: () => JSON.parse(raw.state_json) as unknown,
                catch: () => raw.state_json,
              }).pipe(
                Effect.catch(() => Effect.succeed<unknown>(raw.state_json)),
              );
              const shield = yield* decodeState(parsedJson);
              decodedRows.push({
                wallet: raw.wallet,
                mint: raw.mint,
                epoch: raw.epoch,
                shield,
                sessionUncertain: raw.session_uncertain === 1,
                updatedAt: raw.updated_at,
              });
            }
            return decodedRows;
          }),
      });
    }),
  );
}
