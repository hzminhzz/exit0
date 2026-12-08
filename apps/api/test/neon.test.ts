import { describe, expect, it } from "vitest";
import {
  handleNeonApiRequest,
  runNeonCronTick,
  type NeonWorkerEnv,
} from "../src/cf/neon-engine.ts";
import {
  createNeonSqlClient,
  redactNeonError,
  type NeonQueryResult,
  type NeonSqlClient,
  type SqlStatement,
} from "../src/cf/neon-sql.ts";

function makeFakeEnv(): NeonWorkerEnv {
  return {
    PUBLIC_API_ORIGIN: "https://exit0-api.example.workers.dev",
    JUPITER_API_BASE_URL: "https://lite-api.jup.ag",
    DAILY_CREDIT_CAP: "20000",
    SGT_DEV_ALLOWLIST: "",
    CORS_ORIGIN: "*",
    SESSION_SIGNING_SECRET: "test-secret",
  };
}

function makeStubNeonDb(
  handler: (sql: string, params: ReadonlyArray<unknown>) => NeonQueryResult,
): NeonSqlClient {
  return {
    host: "ep-test-exit0.aws.neon.tech",
    async query<T extends Record<string, unknown>>(
      sql: string,
      params: ReadonlyArray<unknown> = [],
    ): Promise<NeonQueryResult<T>> {
      return handler(sql, params) as NeonQueryResult<T>;
    },
    async transaction(
      statements: ReadonlyArray<SqlStatement>,
    ): Promise<ReadonlyArray<NeonQueryResult>> {
      return statements.map((s) => handler(s.query, s.params ?? []));
    },
  };
}

describe("Exit0 Neon Postgres 18 client & stateless engine", () => {
  it("validates NEON_DATABASE_URL and redacts raw + percent-decoded credentials", () => {
    expect(() => createNeonSqlClient("http://insecure.example/db")).toThrow(
      /must start with postgres/i,
    );
    const client = createNeonSqlClient(
      "postgresql://neondb_owner:p%40ssSecret99@ep-test-exit0.aws.neon.tech/neondb?sslmode=require",
    );
    expect(client.host).toBe("ep-test-exit0.aws.neon.tech");

    const redacted = redactNeonError(
      "failed connecting with p%40ssSecret99 and decoded p@ssSecret99",
      ["p%40ssSecret99", "p@ssSecret99"],
    );
    expect(redacted).not.toContain("Secret99");
    expect(redacted).toContain("[REDACTED]");
  });

  it("serves GET /health, POST /v1/auth/siws/nonce, and GET /v1/shield/:wallet/:mint statelessly", async () => {
    const db = makeStubNeonDb((sql) => {
      if (sql.includes("SELECT 1 AS ok")) return { rows: [{ ok: 1 }], rowCount: 1 };
      if (sql.includes("FROM credit_usage")) return { rows: [{ credits_used: "12.5" }], rowCount: 1 };
      if (sql.includes("FROM sweep_state")) {
        return { rows: [{ last_rest_sweep_at: "1000", last_rpc_sweep_at: "2000", tick_count: 3 }], rowCount: 1 };
      }
      if (sql.includes("COUNT(*) AS cnt")) return { rows: [{ cnt: "0" }], rowCount: 1 };
      if (sql.includes("COUNT(DISTINCT mint)")) return { rows: [{ cnt: "0" }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });

    const env = makeFakeEnv();
    const healthRes = await handleNeonApiRequest(
      new Request("https://exit0-api.example.workers.dev/health"),
      env,
      db,
      null,
    );
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      runtime: string;
      postgresReady: boolean;
      creditBudget: { used: number; cap: number };
      sweepState: { tickCount: number };
      attribution: string;
    };
    expect(health.ok).toBe(true);
    expect(health.runtime).toBe("cloudflare-workers-neon");
    expect(health.postgresReady).toBe(true);
    expect(health.creditBudget).toEqual({ used: 12.5, cap: 20000 });
    expect(health.sweepState.tickCount).toBe(3);
    expect(health.attribution).toBe("Data by CoinGecko API");

    const badJson = await handleNeonApiRequest(
      new Request("https://exit0-api.example.workers.dev/v1/auth/siws/nonce", {
        method: "POST",
        body: "{bad",
      }),
      env,
      db,
      null,
    );
    expect(badJson.status).toBe(400);

    const nonceRes = await handleNeonApiRequest(
      new Request("https://exit0-api.example.workers.dev/v1/auth/siws/nonce", {
        method: "POST",
      }),
      env,
      db,
      null,
    );
    expect(nonceRes.status).toBe(200);
    const nonceJson = (await nonceRes.json()) as { payload: { nonce: string; domain: string } };
    expect(nonceJson.payload.nonce.length).toBe(32);
    expect(nonceJson.payload.domain).toBe("exit0-api.example.workers.dev");

    const missShield = await handleNeonApiRequest(
      new Request(
        "https://exit0-api.example.workers.dev/v1/shield/H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS/8TiMkgvsrat9tM2esko8zVTt99LZLpefUM4SnZaziXaQ",
      ),
      env,
      db,
      null,
    );
    expect(missShield.status).toBe(404);
  });

  it("serializes 15m cron via worker_locks and increments tick_count cleanly when idle", async () => {
    const busyDb = makeStubNeonDb(() => ({ rows: [], rowCount: 0 }));
    const skipped = await runNeonCronTick(busyDb, makeFakeEnv());
    expect(skipped.locked).toBe(false);

    const idleDb = makeStubNeonDb((sql, params) => {
      if (sql.includes("INSERT INTO worker_locks")) {
        return { rows: [{ owner_id: params[0] }], rowCount: 1 };
      }
      if (sql.includes("RETURNING tick_count")) {
        return { rows: [{ tick_count: 1 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    const ran = await runNeonCronTick(idleDb, makeFakeEnv());
    expect(ran.locked).toBe(true);
    expect(ran.sweptMints).toBe(0);
    expect(ran.tickCount).toBe(1);
    expect(ran.creditsSpent).toBe(0);
  });
});
