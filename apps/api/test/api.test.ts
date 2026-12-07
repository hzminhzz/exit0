import { NodeServices } from "@effect/platform-node";
import { Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { describe, expect, it } from "vitest";
import { AppConfig } from "../src/config.ts";
import { Exit0RoutesLive } from "../src/server.ts";

const TestConfigLive = Layer.succeed(
  AppConfig,
  AppConfig.of({
    host: "127.0.0.1",
    port: 8787,
    corsOrigin: "*",
    publicApiOrigin: "https://exit0-test.up.railway.app",
    sqlitePath: ":memory:",
    dailyCreditCap: 20000,
    coingeckoApiKey: undefined,
    solanaMainnetRpcUrl: "https://api.mainnet-beta.solana.com",
    jupiterApiBaseUrl: "https://lite-api.jup.ag",
    jupiterApiKey: undefined,
    sgtDevAllowlist: new Set(),
  }),
);

// packages/shield-machine/spec/index.md, "Story: Monitor and escalate threats"
describe("Exit0 API Railway shell HTTP contract", () => {
  it("serves GET /health with SQLite WAL status, GET /favicon.ico with PNG bytes, and GET /v1/shield/:wallet/:mint", async () => {
    const TestRoutes = Exit0RoutesLive.pipe(
      Layer.provide(TestConfigLive),
      Layer.provide(HttpServer.layerServices),
      Layer.provide(NodeServices.layer),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(TestRoutes);
    try {
      const healthRes = await handler(new Request("http://localhost/health"));
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as {
        ok: boolean;
        nodeVersion: string;
        sqliteReady: boolean;
        publicApiOrigin: string;
        attribution: string;
        safeHarborMints: Record<string, string>;
        creditBudget: { used: number; cap: number };
      };
      expect(health.ok).toBe(true);
      expect(health.sqliteReady).toBe(true);
      expect(health.publicApiOrigin).toBe("https://exit0-test.up.railway.app");
      expect(health.attribution).toBe("Data by CoinGecko API");
      expect(health.safeHarborMints.Usdc).toBe(
        "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      );
      expect(health.creditBudget).toEqual({ used: 0, cap: 20000 });

      const iconRes = await handler(new Request("http://localhost/favicon.ico"));
      expect(iconRes.status).toBe(200);
      expect(iconRes.headers.get("content-type")).toContain("image/png");
      const iconBytes = new Uint8Array(await iconRes.arrayBuffer());
      expect(iconBytes.byteLength).toBeGreaterThan(100);

      const posRes = await handler(
        new Request(
          "http://localhost/v1/shield/H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS/8TiMkgvsrat9tM2esko8zVTt99LZLpefUM4SnZaziXaQ",
        ),
      );
      expect(posRes.status).toBe(200);
      const pos = (await posRes.json()) as {
        epoch: number;
        status: string;
        alertCount: number;
        sessionUncertain: boolean;
      };
      expect(pos.epoch).toBe(1);
      expect(pos.status).toBe("Green");
      expect(pos.alertCount).toBe(0);
      expect(pos.sessionUncertain).toBe(false);
    } finally {
      await dispose();
    }
  });
});
