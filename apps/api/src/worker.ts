import { Exit0CoordinatorDO, type WorkerEnv } from "./coordinator-do.ts";
import { decodeFaviconBytes } from "./favicon-data.ts";

export { Exit0CoordinatorDO };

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
          "FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C",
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

      const id = env.COORDINATOR.idFromName("global");
      const stub = env.COORDINATOR.get(id);
      const response = await stub.fetch(request);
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

    const id = env.COORDINATOR.idFromName("global");
    const stub = env.COORDINATOR.get(id);
    const response = await stub.fetch(request);
    return withCors(response, corsOrigin);
  },
} satisfies ExportedHandler<WorkerEnv>;
