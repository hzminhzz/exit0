/**
 * Zero-dependency TLS-only Neon Postgres SQL-over-HTTP client for Cloudflare Workers.
 * Uses Neon's native `https://<host>/sql` endpoint with `Neon-Connection-String` header
 * and strict credential redaction in all error messages.
 */

export interface SqlStatement {
  readonly query: string;
  readonly params?: ReadonlyArray<unknown>;
}

export interface NeonQueryResult<T extends Record<string, unknown> = Record<string, unknown>> {
  readonly rows: ReadonlyArray<T>;
  readonly rowCount: number;
}

export interface NeonSqlClient {
  readonly host: string;
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: ReadonlyArray<unknown>,
  ): Promise<NeonQueryResult<T>>;
  transaction(
    statements: ReadonlyArray<SqlStatement>,
  ): Promise<ReadonlyArray<NeonQueryResult>>;
}

interface ParsedNeonConfig {
  readonly connectionString: string;
  readonly endpointUrl: string;
  readonly host: string;
  readonly secretsToRedact: ReadonlyArray<string>;
}

function parseNeonConnectionString(rawUrl: string): ParsedNeonConfig {
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith("postgres://") && !trimmed.startsWith("postgresql://")) {
    throw new Error("Invalid NEON_DATABASE_URL: must start with postgres:// or postgresql://");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid NEON_DATABASE_URL: malformed URI");
  }
  if (!parsed.hostname) {
    throw new Error("Invalid NEON_DATABASE_URL: missing host");
  }
  const secrets = new Set<string>([trimmed]);
  if (parsed.password) {
    secrets.add(parsed.password);
    try {
      const decoded = decodeURIComponent(parsed.password);
      if (decoded) secrets.add(decoded);
    } catch {
      // ignore malformed percent encoding
    }
  }
  return {
    connectionString: trimmed,
    endpointUrl: `https://${parsed.hostname}/sql`,
    host: parsed.hostname,
    secretsToRedact: Array.from(secrets).filter((s) => s.length >= 4),
  };
}

export function redactNeonError(message: string, secrets: ReadonlyArray<string>): string {
  let out = message;
  for (const s of secrets) {
    if (s && out.includes(s)) {
      out = out.split(s).join("[REDACTED]");
    }
  }
  return out;
}

export function asNum(v: unknown, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

export function asNullableNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export function asInt(v: unknown, fallback = 0): number {
  return Math.trunc(asNum(v, fallback));
}

export function createNeonSqlClient(databaseUrl: string): NeonSqlClient {
  const cfg = parseNeonConnectionString(databaseUrl);

  async function postJson<T>(body: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(cfg.endpointUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "neon-connection-string": cfg.connectionString,
          "neon-raw-text-output": "false",
          "neon-array-mode": "false",
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Neon HTTP network error: ${redactNeonError(msg, cfg.secretsToRedact)}`);
    }

    if (!res.ok) {
      const rawErr = await res.text().catch(() => "");
      throw new Error(
        `Neon SQL HTTP ${res.status}: ${redactNeonError(rawErr.slice(0, 300), cfg.secretsToRedact)}`,
      );
    }

    return (await res.json()) as T;
  }

  return {
    host: cfg.host,

    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params: ReadonlyArray<unknown> = [],
    ): Promise<NeonQueryResult<T>> {
      const data = await postJson<{ rows?: T[]; rowCount?: number }>({
        query: sql,
        params,
      });
      const rows = Array.isArray(data.rows) ? data.rows : [];
      return {
        rows,
        rowCount: typeof data.rowCount === "number" ? data.rowCount : rows.length,
      };
    },

    async transaction(
      statements: ReadonlyArray<SqlStatement>,
    ): Promise<ReadonlyArray<NeonQueryResult>> {
      if (statements.length === 0) return [];
      const data = await postJson<{
        results?: Array<{ rows?: Record<string, unknown>[]; rowCount?: number }>;
      }>({
        queries: statements.map((s) => ({
          query: s.query,
          params: s.params ?? [],
        })),
      });
      const results = Array.isArray(data.results) ? data.results : [];
      return results.map((r) => {
        const rows = Array.isArray(r.rows) ? r.rows : [];
        return {
          rows,
          rowCount: typeof r.rowCount === "number" ? r.rowCount : rows.length,
        };
      });
    },
  };
}
