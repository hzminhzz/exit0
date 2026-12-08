import { isAddress } from "@solana/kit";
import {
  fetchTokenHoldersChart,
  fetchTokenInfo,
  fetchTokensMulti,
  fetchTokenTrades,
  resolvePoolToBaseMint,
  type SqlLike,
  type SqlScalar,
} from "./cf/coingecko.ts";
import {
  analyzeHoldersSeries,
  analyzeTradeTapeBotSignals,
  ATTRIBUTION,
  evaluateThreat,
  RISK_DISCLAIMER,
} from "./cf/risk.ts";
import { inspectMintsBatch } from "./cf/solana.ts";
import { handleNeonApiRequest, runNeonCronTick } from "./cf/neon-engine.ts";
import { createNeonSqlClient } from "./cf/neon-sql.ts";
import { Exit0CoordinatorDO, type WorkerEnv } from "./coordinator-do.ts";
import { decodeFaviconBytes } from "./favicon-data.ts";

export { Exit0CoordinatorDO };

const NOOP_SQL: SqlLike = {
  exec<T extends Record<string, SqlScalar>>() {
    return {
      one: () => ({ credits_used: 0 } as unknown as T),
      toArray: () => [] as T[],
    };
  },
};

function safeDecodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

const NATIVE_SOL_SENTINEL = "11111111111111111111111111111111";
const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

const PRIVACY_POLICY_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Exit0 Privacy Policy</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #090d16; color: #e2e8f0; max-width: 740px; margin: 0 auto; padding: 32px 20px; line-height: 1.6; }
    h1, h2 { color: #f8fafc; }
    a { color: #acf47d; }
    .meta { color: #94a3b8; font-size: 0.9rem; }
  </style>
</head>
<body>
  <h1>Exit0 Privacy Policy</h1>
  <p class="meta">Effective Date: December 8, 2026 &bull; Package: com.exit0.app</p>
  <h2>1. Non-Custodial Architecture</h2>
  <p>Exit0 is a non-custodial Solana Mobile wallet shield. Exit0 never requests, accesses, transmits, or stores seed phrases, private keys, or signing secrets. All wallet authentication (Sign-In With Solana) and emergency swap transactions are signed locally in your Solana Mobile wallet app.</p>
  <h2>2. Data Processed to Operate the Shield</h2>
  <ul>
    <li><strong>Public Solana wallet address:</strong> Used to read public on-chain balances, verify Seeker Genesis Token (SGT) tier, resolve public <code>.skr</code> domains, and monitor token liquidity risks.</li>
    <li><strong>Push notification token (optional):</strong> Stored solely to deliver critical threat alerts to your Android device when you grant notification permission.</li>
    <li><strong>Camera access (optional):</strong> Used strictly on-device when you open the QR scanner to read Solana token or wallet QR codes; camera frames are never uploaded or recorded.</li>
  </ul>
  <h2>3. Third-Party Infrastructure</h2>
  <p>Market data and token telemetry are retrieved server-side from the CoinGecko API (<em>Data by CoinGecko API</em>). Swap routing is quoted via Jupiter API and verified against Solana Mainnet RPC. Backend state is stored on Cloudflare Workers and Neon Postgres. Push delivery uses Expo / Firebase Cloud Messaging (FCM).</p>
  <h2>4. Data Retention &amp; Deletion</h2>
  <p>Session tokens expire automatically after 7 days. You may disconnect your wallet at any time inside the app to clear local session state. To request removal of stored push tokens or watch entries for a public wallet address, open an issue on the Exit0 GitHub repository.</p>
  <h2>5. Contact</h2>
  <p>Exit0 Security &amp; Support: <a href="https://exit0-8ceb0.web.app">https://exit0-8ceb0.web.app</a></p>
</body>
</html>`;

async function handleStatelessScan(
  request: Request,
  url: URL,
  env: WorkerEnv,
): Promise<Response> {
  try {
    const rawSegment = url.pathname.slice("/v1/scan/".length);
    const rawAddr = safeDecodeSegment(rawSegment);
    if (!rawAddr) {
      return new Response(JSON.stringify({ error: "Invalid URL encoding" }), {
        status: 400,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }
    if (!isAddress(rawAddr)) {
      return new Response(JSON.stringify({ error: "Invalid Solana base58 address" }), {
        status: 400,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }
    const apiKey = env.COINGECKO_API_KEY;
    if (!apiKey) {
      return new Response(JSON.stringify({ error: "Server missing COINGECKO_API_KEY" }), {
        status: 503,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    const rpcUrl = env.SOLANA_MAINNET_RPC_URL || "https://api.mainnet-beta.solana.com";
    const cap = Number.parseInt(env.DAILY_CREDIT_CAP || "20000", 10) || 20000;
    const typeHint = url.searchParams.get("type");
    const isNativeSol = rawAddr === NATIVE_SOL_SENTINEL;
    const queryAddr = isNativeSol ? WRAPPED_SOL_MINT : rawAddr;

    let resolvedMint = rawAddr;
    let resolvedFromPool: string | null = null;
    let info: Awaited<ReturnType<typeof fetchTokenInfo>> = null;
    let multiMap: Awaited<ReturnType<typeof fetchTokensMulti>>;
    let auditMap: Awaited<ReturnType<typeof inspectMintsBatch>>;
    let holdersSeries: Awaited<ReturnType<typeof fetchTokenHoldersChart>> = [];

    if (typeHint === "pool" && !isNativeSol) {
      const baseMint = await resolvePoolToBaseMint(apiKey, NOOP_SQL, cap, rawAddr).catch(() => null);
      if (baseMint && isAddress(baseMint)) {
        resolvedFromPool = rawAddr;
        resolvedMint = baseMint;
      }
      [info, multiMap, auditMap, holdersSeries] = await Promise.all([
        fetchTokenInfo(apiKey, NOOP_SQL, cap, resolvedMint).catch(() => null),
        fetchTokensMulti(apiKey, NOOP_SQL, cap, [resolvedMint]).catch(() => new Map()),
        inspectMintsBatch(rpcUrl, [resolvedMint]).catch(() => new Map()),
        fetchTokenHoldersChart(apiKey, NOOP_SQL, cap, resolvedMint, "7").catch(() => []),
      ]);
    } else {
      [info, multiMap, auditMap, holdersSeries] = await Promise.all([
        fetchTokenInfo(apiKey, NOOP_SQL, cap, queryAddr).catch(() => null),
        fetchTokensMulti(apiKey, NOOP_SQL, cap, [queryAddr]).catch(() => new Map()),
        isNativeSol ? Promise.resolve(new Map()) : inspectMintsBatch(rpcUrl, [rawAddr]).catch(() => new Map()),
        fetchTokenHoldersChart(apiKey, NOOP_SQL, cap, queryAddr, "7").catch(() => []),
      ]);
      if (!isNativeSol && !info && !multiMap.get(rawAddr)) {
        const baseMint = await resolvePoolToBaseMint(apiKey, NOOP_SQL, cap, rawAddr).catch(() => null);
        if (baseMint && isAddress(baseMint)) {
          resolvedFromPool = rawAddr;
          resolvedMint = baseMint;
          [info, multiMap, auditMap, holdersSeries] = await Promise.all([
            fetchTokenInfo(apiKey, NOOP_SQL, cap, resolvedMint).catch(() => null),
            fetchTokensMulti(apiKey, NOOP_SQL, cap, [resolvedMint]).catch(() => new Map()),
            inspectMintsBatch(rpcUrl, [resolvedMint]).catch(() => new Map()),
            fetchTokenHoldersChart(apiKey, NOOP_SQL, cap, resolvedMint, "7").catch(() => []),
          ]);
        }
      }
    }

    const multi = multiMap.get(isNativeSol ? WRAPPED_SOL_MINT : resolvedMint);
    const audit = auditMap.get(resolvedMint) ?? null;
    const holderStats = analyzeHoldersSeries(holdersSeries);
    const isFreshOrUnverified =
      (info?.coingeckoCoinId ?? multi?.coingeckoCoinId ?? null) === null ||
      (info?.gtScoreCreation !== null && info?.gtScoreCreation !== undefined && info.gtScoreCreation < 50);
    const shouldInspectTape =
      !isNativeSol &&
      isFreshOrUnverified &&
      ((holderStats.frozenDelta4 !== null && holderStats.frozenDelta4 <= 2) ||
        (holderStats.holderDrawdownPct !== null && holderStats.holderDrawdownPct <= -20) ||
        info?.gtScoreCreation === 0);

    let rawTradeVolumesUsd: number[] = [];
    if (shouldInspectTape) {
      const trades = await fetchTokenTrades(apiKey, NOOP_SQL, cap, resolvedMint, 1500).catch(() => []);
      rawTradeVolumesUsd = trades.map((t) => t.volumeInUsd);
    }
    const tapeStats = analyzeTradeTapeBotSignals(rawTradeVolumesUsd);

    const evalRes = evaluateThreat({
      mint: resolvedMint,
      mintAudit: audit,
      coingeckoCoinId: info?.coingeckoCoinId ?? multi?.coingeckoCoinId ?? (isNativeSol ? "solana" : null),
      gtScore: info?.gtScore ?? null,
      gtScoreCreation: info?.gtScoreCreation ?? null,
      primaryPoolReserveUsd: multi?.primaryPoolReserveUsd ?? 0,
      peakPrimaryReserve15mUsd: multi?.primaryPoolReserveUsd ?? 0,
      totalReserveUsd: multi?.totalReserveUsd ?? 0,
      peakTotalReserve15mUsd: multi?.totalReserveUsd ?? 0,
      priceUsd: multi?.priceUsd ?? 0,
      priceChangeM5Pct: multi?.priceChangeM5 ?? 0,
      priceChangeM15Pct: multi?.priceChangeM15 ?? 0,
      priceChange24hPct: multi?.priceChangeH24 ?? 0,
      h24VolumeUsd: multi?.h24VolumeUsd ?? 0,
      m5Buys: multi?.m5Buys ?? 0,
      m5Sells: multi?.m5Sells ?? 0,
      m5VolumeUsd: multi?.m5VolumeUsd ?? 0,
      top10HolderPct: info?.top10Pct ?? null,
      holdersSeries,
      rawTradeVolumesUsd,
    });

    const compactHoldersSeries =
      holdersSeries.length > 28
        ? holdersSeries.filter(
            (_, idx) => idx === 0 || idx === holdersSeries.length - 1 || idx % Math.ceil(holdersSeries.length / 26) === 0,
          )
        : holdersSeries;

    const scanPayload = {
      mint: resolvedMint,
      resolvedFromPool,
      name: isNativeSol ? "Solana" : (info?.name ?? multi?.name ?? "Unknown Token"),
      symbol: isNativeSol ? "SOL" : (info?.symbol ?? multi?.symbol ?? resolvedMint.slice(0, 6)),
      imageUrl: info?.imageUrl ?? multi?.imageUrl ?? null,
      verdict: evalRes.severity,
      trigger: evalRes.trigger,
      score: evalRes.score,
      exempt: evalRes.exempt,
      reasons: evalRes.reasons,
      coingecko: {
        coingeckoCoinId: info?.coingeckoCoinId ?? multi?.coingeckoCoinId ?? (isNativeSol ? "solana" : null),
        gtScore: info?.gtScore ?? null,
        gtScoreCreation: info?.gtScoreCreation ?? null,
        holdersCount: info?.holdersCount ?? holderStats.currentHolders ?? null,
        holderDrawdownPct:
          holderStats.holderDrawdownPct !== null
            ? Math.round(holderStats.holderDrawdownPct * 10) / 10
            : null,
        frozenSybilHolders:
          !isNativeSol &&
          isFreshOrUnverified &&
          holderStats.frozenDelta4 !== null &&
          holderStats.frozenDelta4 <= 2 &&
          (holderStats.currentHolders ?? 0) >= 500 &&
          (multi?.h24VolumeUsd ?? 0) >= 100_000,
        tradeDustPct: tapeStats.tradeCount > 0 ? Math.round(tapeStats.dustPct * 10) / 10 : null,
        clipBotDetected: tapeStats.clipBot,
        top10HolderPct: info?.top10Pct ?? null,
        priceUsd: multi?.priceUsd ?? 0,
        priceChangeM5Pct: multi?.priceChangeM5 ?? 0,
        priceChangeM15Pct: multi?.priceChangeM15 ?? 0,
        priceChange24hPct: multi?.priceChangeH24 ?? 0,
        h24VolumeUsd: multi?.h24VolumeUsd ?? 0,
        m5Buys: multi?.m5Buys ?? 0,
        m5Sells: multi?.m5Sells ?? 0,
        h1Buys: multi?.h1Buys ?? 0,
        h1Sells: multi?.h1Sells ?? 0,
        h24Buys: multi?.h24Buys ?? 0,
        h24Sells: multi?.h24Sells ?? 0,
        m5VolumeUsd: multi?.m5VolumeUsd ?? 0,
        holdersSeries: compactHoldersSeries,
        primaryPoolAddress: multi?.topPoolAddress ?? null,
        primaryPoolReserveUsd: multi?.primaryPoolReserveUsd ?? 0,
        totalReserveUsd: multi?.totalReserveUsd ?? 0,
      },
      token2022Audit: audit,
      attribution: ATTRIBUTION,
      disclaimer: RISK_DISCLAIMER,
    };

    void request;
    return new Response(JSON.stringify(scanPayload), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  } catch (err) {
    console.error("handleStatelessScan error:", err instanceof Error ? err.message : String(err));
    return new Response(
      JSON.stringify({ error: "Upstream market telemetry temporarily unavailable — retry shortly" }),
      {
        status: 502,
        headers: { "content-type": "application/json; charset=utf-8" },
      },
    );
  }
}

const FAVICON_BYTES = decodeFaviconBytes();

const ASSETLINKS_BYTES = new TextEncoder().encode(
  JSON.stringify([
    {
      relation: [
        "delegate_permission/common.handle_all_urls",
        "delegate_permission/common.get_login_creds",
      ],
      target: {
        namespace: "android_app",
        package_name: "com.exit0.app",
        sha256_cert_fingerprints: [
          "98:46:7E:C9:02:E0:60:08:B9:4A:14:48:25:17:E9:33:EC:96:52:95:74:62:53:16:F3:F0:5C:21:B0:D1:DB:E8",
        ],
      },
    },
  ]),
);

function withCors(response: Response, origin: string): Response {
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin || "*");
  headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
  headers.set("access-control-allow-headers", "Content-Type, Authorization");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const corsOrigin = env.CORS_ORIGIN || "*";

    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }), corsOrigin);
    }

    const url = new URL(request.url);
    if (url.pathname === "/favicon.ico" && (request.method === "GET" || request.method === "HEAD")) {
      return withCors(
        new Response(request.method === "HEAD" ? null : FAVICON_BYTES, {
          status: 200,
          headers: {
            "content-type": "image/png",
            "content-length": String(FAVICON_BYTES.byteLength),
            "cache-control": "public, max-age=86400",
          },
        }),
        corsOrigin,
      );
    }

    if (url.pathname === "/privacy" && (request.method === "GET" || request.method === "HEAD")) {
      return new Response(request.method === "HEAD" ? null : PRIVACY_POLICY_HTML, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "public, max-age=3600",
          "x-content-type-options": "nosniff",
          "x-frame-options": "DENY",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none';",
        },
      });
    }

    if (
      url.pathname === "/.well-known/assetlinks.json" &&
      (request.method === "GET" || request.method === "HEAD")
    ) {
      return withCors(
        new Response(request.method === "HEAD" ? null : ASSETLINKS_BYTES, {
          status: 200,
          headers: {
            "content-type": "application/json",
            "content-length": String(ASSETLINKS_BYTES.byteLength),
            "cache-control": "public, max-age=300",
          },
        }),
        corsOrigin,
      );
    }

    // Cloudflare Edge Cache (45s TTL) for public token scans — avoids cross-region DO hop on warm hits
    if (request.method === "GET" && /^\/v1\/scan\/[^/]+$/.test(url.pathname)) {
      const cache = caches.default;
      const cacheKey = new Request(url.toString(), { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) {
        const hitHeaders = new Headers(cached.headers);
        hitHeaders.set("x-exit0-cache", "HIT");
        return withCors(
          new Response(cached.body, {
            status: cached.status,
            statusText: cached.statusText,
            headers: hitHeaders,
          }),
          corsOrigin,
        );
      }

      const response = await handleStatelessScan(request, url, env);
      if (response.status === 200) {
        const cacheHeaders = new Headers(response.headers);
        cacheHeaders.set("cache-control", "public, max-age=45");
        cacheHeaders.set("x-exit0-cache", "MISS");
        const cacheable = new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: cacheHeaders,
        });
        ctx.waitUntil(cache.put(cacheKey, cacheable.clone()));
        return withCors(cacheable, corsOrigin);
      }
      return withCors(response, corsOrigin);
    }

    if (env.NEON_DATABASE_URL) {
      const db = createNeonSqlClient(env.NEON_DATABASE_URL);
      const response = await handleNeonApiRequest(request, env, db, ctx);
      return withCors(response, corsOrigin);
    }

    const id = env.COORDINATOR.idFromName("global");
    const stub = env.COORDINATOR.get(id);
    const response = await stub.fetch(request);
    return withCors(response, corsOrigin);
  },

  async scheduled(
    _controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    if (!env.NEON_DATABASE_URL) return;
    const db = createNeonSqlClient(env.NEON_DATABASE_URL);
    ctx.waitUntil(
      runNeonCronTick(db, env).catch((err) => {
        console.error("runNeonCronTick failed:", err instanceof Error ? err.message : String(err));
      }),
    );
  },
} satisfies ExportedHandler<WorkerEnv>;
