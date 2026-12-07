import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { SAFE_HARBOR_MINTS, ShieldRegistry } from "@exit0/shield-machine";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { AppConfig } from "./config.ts";
import { Exit0Db } from "./db.ts";

const FAVICON_BYTES = new Uint8Array(
  readFileSync(resolve(import.meta.dirname, "../assets/favicon.png")),
);

const HealthResponse = Schema.Struct({
  ok: Schema.Boolean,
  service: Schema.String,
  nodeVersion: Schema.String,
  sqliteReady: Schema.Boolean,
  publicApiOrigin: Schema.String,
  attribution: Schema.String,
  safeHarborMints: Schema.Record(Schema.String, Schema.String),
  creditBudget: Schema.Struct({
    used: Schema.Number,
    cap: Schema.Number,
  }),
});

const ShieldStateResponse = Schema.Struct({
  wallet: Schema.String,
  mint: Schema.String,
  epoch: Schema.Number,
  status: Schema.String,
  alertCount: Schema.Number,
  ejectTarget: Schema.String,
  sessionUncertain: Schema.Boolean,
  attribution: Schema.String,
});

export class SystemGroup extends HttpApiGroup.make("system").add(
  HttpApiEndpoint.get("health", "/health", {
    success: HealthResponse,
  }),
) {}

export class ShieldGroup extends HttpApiGroup.make("shield").add(
  HttpApiEndpoint.get("getPosition", "/v1/shield/:wallet/:mint", {
    params: {
      wallet: Schema.String,
      mint: Schema.String,
    },
    success: ShieldStateResponse,
  }),
) {}

export class Exit0Api extends HttpApi.make("exit0").add(SystemGroup).add(ShieldGroup) {}

export const SystemGroupLive = HttpApiBuilder.group(Exit0Api, "system", (handlers) =>
  Effect.gen(function* () {
    const cfg = yield* AppConfig;
    const db = yield* Exit0Db;
    return handlers.handle("health", () =>
      Effect.gen(function* () {
        const sqliteReady = yield* db.ping();
        const used = yield* db.getTodayCredits();
        return {
          ok: sqliteReady,
          service: "exit0-api",
          nodeVersion: process.version,
          sqliteReady,
          publicApiOrigin: cfg.publicApiOrigin,
          attribution: "Data by CoinGecko API",
          safeHarborMints: SAFE_HARBOR_MINTS,
          creditBudget: {
            used,
            cap: cfg.dailyCreditCap,
          },
        };
      }),
    );
  }),
);

export const ShieldGroupLive = HttpApiBuilder.group(Exit0Api, "shield", (handlers) =>
  Effect.gen(function* () {
    const registry = yield* ShieldRegistry;
    return handlers.handle("getPosition", ({ params }) =>
      Effect.map(registry.get(params.wallet, params.mint), (snap) => ({
        wallet: snap.wallet,
        mint: snap.mint,
        epoch: snap.epoch,
        status: snap.shield.status,
        alertCount: snap.shield.alertCount,
        ejectTarget: snap.shield.ejectTarget,
        sessionUncertain: snap.sessionUncertain,
        attribution: "Data by CoinGecko API",
      })),
    );
  }),
);

export const FaviconRouteLive = HttpRouter.add(
  "GET",
  "/favicon.ico",
  HttpServerResponse.uint8Array(FAVICON_BYTES, {
    contentType: "image/png",
    headers: {
      "cache-control": "public, max-age=86400",
    },
  }),
);

export const Exit0HandlersLive = Layer.mergeAll(SystemGroupLive, ShieldGroupLive).pipe(
  Layer.provide(ShieldRegistry.layer),
  Layer.provide(Exit0Db.layer),
);

export const Exit0RoutesLive = Layer.mergeAll(
  HttpApiBuilder.layer(Exit0Api).pipe(Layer.provide(Exit0HandlersLive)),
  FaviconRouteLive,
);

const ServerLive = Layer.unwrap(
  Effect.gen(function* () {
    const cfg = yield* AppConfig;
    return HttpRouter.serve(Exit0RoutesLive).pipe(
      Layer.provide(NodeHttpServer.layer(createServer, { host: cfg.host, port: cfg.port })),
    );
  }),
).pipe(Layer.provide(AppConfig.layer));

if (import.meta.main) {
  NodeRuntime.runMain(Layer.launch(ServerLive));
}
