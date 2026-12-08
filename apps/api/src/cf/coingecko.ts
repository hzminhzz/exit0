const CG_PRO_BASE = "https://pro-api.coingecko.com/api/v3";

export type SqlScalar = string | number | ArrayBuffer | null;

export interface SqlLike {
  exec<T extends Record<string, SqlScalar> = Record<string, SqlScalar>>(
    query: string,
    ...bindings: unknown[]
  ): {
    one(): T;
    toArray(): T[];
  };
}

export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export function getTodayCredits(sql: SqlLike): number {
  const rows = sql
    .exec<{ credits_used: number }>(
      "SELECT credits_used FROM credit_usage WHERE day_utc = ?",
      todayUtc(),
    )
    .toArray();
  return Math.round((rows[0]?.credits_used ?? 0) * 100) / 100;
}

export function canSpendCredits(sql: SqlLike, cap: number, delta: number): boolean {
  return getTodayCredits(sql) + delta <= cap;
}

export function recordCredits(sql: SqlLike, delta: number): number {
  const day = todayUtc();
  sql.exec(
    `INSERT INTO credit_usage (day_utc, credits_used) VALUES (?, ?)
     ON CONFLICT(day_utc) DO UPDATE SET credits_used = credits_used + excluded.credits_used`,
    day,
    delta,
  );
  return getTodayCredits(sql);
}

async function cgGetJson<T>(
  apiKey: string,
  sql: SqlLike,
  cap: number,
  path: string,
  creditCost = 1,
  timeoutMs = 8000,
): Promise<{ status: number; data: T | null }> {
  if (!canSpendCredits(sql, cap, creditCost)) {
    throw new Error(`CoinGecko daily credit cap (${cap}) reached`);
  }
  const init: RequestInit = {
    headers: {
      accept: "application/json",
      "x-cg-pro-api-key": apiKey,
    },
  };
  if (typeof timeoutMs === "number" && timeoutMs > 0 && typeof AbortSignal !== "undefined" && "timeout" in AbortSignal) {
    init.signal = AbortSignal.timeout(timeoutMs);
  }
  const res = await fetch(`${CG_PRO_BASE}${path}`, init);
  recordCredits(sql, creditCost);
  if (res.status === 404) {
    return { status: 404, data: null };
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`CoinGecko ${path} failed (${res.status}): ${body.slice(0, 200)}`);
  }
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

function toNum(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

export interface WalletHolding {
  readonly mint: string;
  readonly symbol: string;
  readonly name: string;
  readonly decimals: number;
  readonly tokenType: string;
  readonly balanceRaw: string;
  readonly balanceUi: number;
  readonly priceUsd: number;
  readonly valueUsd: number;
  readonly priceChange24h: number;
  readonly reserveInUsd: number;
}

export interface WalletBalancesResult {
  readonly totalValueUsd: number;
  readonly holdings: ReadonlyArray<WalletHolding>;
}

export async function fetchWalletBalances(
  apiKey: string,
  sql: SqlLike,
  cap: number,
  wallet: string,
  minValueUsd = 0.1,
): Promise<WalletBalancesResult> {
  interface RawBalance {
    address?: string;
    symbol?: string;
    name?: string;
    decimals?: number;
    token_type?: string;
    balance?: string | number | null;
    balance_raw?: string | null;
    price_usd?: string | number | null;
    value_usd?: string | number | null;
    h24_price_change_percentage?: string | number | null;
    price_24h_change_percentage?: string | number | null;
    price_change_percentage_24h?: string | number | null;
    total_reserve_in_usd?: string | number | null;
    reserve_in_usd?: string | number | null;
  }
  const { data } = await cgGetJson<{
    data?: { attributes?: { total_value_usd?: string | number; balances?: RawBalance[] } };
  }>(
    apiKey,
    sql,
    cap,
    `/onchain/wallets/${encodeURIComponent(wallet)}/balances?networks=solana&value_usd_min=${minValueUsd}&per_page=50`,
  );
  const attrs = data?.data?.attributes;
  const rawBalances = attrs?.balances ?? [];
  const holdings: WalletHolding[] = [];
  for (const b of rawBalances) {
    if (!b.address) continue;
    const decimals = typeof b.decimals === "number" ? b.decimals : 6;
    const balanceRaw = b.balance_raw ?? "0";
    let balanceUi = toNum(b.balance);
    if ((b.balance === null || b.balance === undefined) && balanceRaw !== "0") {
      balanceUi = Number(balanceRaw) / Math.pow(10, decimals);
    }
    holdings.push({
      mint: b.address,
      symbol: b.symbol || b.address.slice(0, 6),
      name: b.name || b.symbol || "Unknown",
      decimals,
      tokenType: b.token_type || "spl",
      balanceRaw,
      balanceUi,
      priceUsd: toNum(b.price_usd),
      valueUsd: toNum(b.value_usd),
      priceChange24h: toNum(
        b.h24_price_change_percentage ??
          b.price_24h_change_percentage ??
          b.price_change_percentage_24h,
      ),
      reserveInUsd: toNum(b.total_reserve_in_usd ?? b.reserve_in_usd),
    });
  }
  return {
    totalValueUsd: toNum(attrs?.total_value_usd),
    holdings,
  };
}

export interface WalletPnlResult {
  readonly totalRealizedPnlUsd: number;
  readonly totalUnrealizedPnlUsd: number;
}

export async function fetchWalletPnl(
  apiKey: string,
  sql: SqlLike,
  cap: number,
  wallet: string,
): Promise<WalletPnlResult> {
  const { data } = await cgGetJson<{
    data?: {
      attributes?: {
        total_realized_pnl_usd?: string | number;
        total_unrealized_pnl_usd?: string | number;
      };
    };
  }>(apiKey, sql, cap, `/onchain/wallets/${encodeURIComponent(wallet)}/pnl?networks=solana&per_page=100`);
  const attrs = data?.data?.attributes;
  return {
    totalRealizedPnlUsd: toNum(attrs?.total_realized_pnl_usd),
    totalUnrealizedPnlUsd: toNum(attrs?.total_unrealized_pnl_usd),
  };
}

export interface SimpleTokenPriceEntry {
  readonly priceUsd: number;
  readonly h24PriceChangePct: number;
  readonly h24VolumeUsd: number;
  readonly totalReserveUsd: number;
}

export async function fetchSimpleTokenPrices(
  apiKey: string,
  sql: SqlLike,
  cap: number,
  mints: ReadonlyArray<string>,
): Promise<Map<string, SimpleTokenPriceEntry>> {
  const result = new Map<string, SimpleTokenPriceEntry>();
  for (let i = 0; i < mints.length; i += 100) {
    const chunk = mints.slice(i, i + 100);
    if (chunk.length === 0) continue;
    const { data } = await cgGetJson<{
      data?: {
        attributes?: {
          token_prices?: Record<string, string | null>;
          h24_price_change_percentage?: Record<string, string | null>;
          h24_volume_usd?: Record<string, string | null>;
          total_reserve_in_usd?: Record<string, string | null>;
        };
      };
    }>(
      apiKey,
      sql,
      cap,
      `/onchain/simple/networks/solana/token_price/${chunk.join(",")}?include_total_reserve_in_usd=true&include_24hr_price_change=true&include_24hr_vol=true`,
    );
    const attrs = data?.data?.attributes;
    for (const mint of chunk) {
      const price = attrs?.token_prices?.[mint];
      if (price === undefined || price === null) continue;
      result.set(mint, {
        priceUsd: toNum(price),
        h24PriceChangePct: toNum(attrs?.h24_price_change_percentage?.[mint]),
        h24VolumeUsd: toNum(attrs?.h24_volume_usd?.[mint]),
        totalReserveUsd: toNum(attrs?.total_reserve_in_usd?.[mint]),
      });
    }
  }
  return result;
}

export interface TokenMultiPoolSummary {
  readonly mint: string;
  readonly symbol: string;
  readonly name: string;
  readonly decimals: number;
  readonly imageUrl: string | null;
  readonly coingeckoCoinId: string | null;
  readonly priceUsd: number;
  readonly totalReserveUsd: number;
  readonly topPoolAddress: string | null;
  readonly primaryPoolReserveUsd: number;
  readonly priceChangeM5: number;
  readonly priceChangeM15: number;
  readonly priceChangeH1: number;
  readonly priceChangeH24: number;
  readonly m5Buys: number;
  readonly m5Sells: number;
  readonly h1Buys: number;
  readonly h1Sells: number;
  readonly h24Buys: number;
  readonly h24Sells: number;
  readonly m5VolumeUsd: number;
  readonly h24VolumeUsd: number;
}

export async function fetchTokensMulti(
  apiKey: string,
  sql: SqlLike,
  cap: number,
  mints: ReadonlyArray<string>,
): Promise<Map<string, TokenMultiPoolSummary>> {
  const out = new Map<string, TokenMultiPoolSummary>();
  interface RawPool {
    id?: string;
    attributes?: {
      address?: string;
      reserve_in_usd?: string | number | null;
      base_token_price_usd?: string | number | null;
      price_change_percentage?: {
        m5?: string | number;
        m15?: string | number;
        h1?: string | number;
        h24?: string | number;
      };
      transactions?: {
        m5?: { buys?: number; sells?: number };
        h1?: { buys?: number; sells?: number };
        h24?: { buys?: number; sells?: number };
      };
      volume_usd?: { m5?: string | number; h24?: string | number };
    };
  }
  interface RawToken {
    attributes?: {
      address?: string;
      symbol?: string;
      name?: string;
      decimals?: number;
      image_url?: string | null;
      coingecko_coin_id?: string | null;
      price_usd?: string | number | null;
      total_reserve_in_usd?: string | number | null;
    };
    relationships?: {
      top_pools?: { data?: Array<{ id?: string }> };
    };
  }
  for (let i = 0; i < mints.length; i += 50) {
    const chunk = mints.slice(i, i + 50);
    if (chunk.length === 0) continue;
    const { data } = await cgGetJson<{ data?: RawToken[]; included?: RawPool[] }>(
      apiKey,
      sql,
      cap,
      `/onchain/networks/solana/tokens/multi/${chunk.join(",")}?include=top_pools`,
    );
    const poolMap = new Map<string, RawPool>();
    for (const p of data?.included ?? []) {
      if (p.id) poolMap.set(p.id, p);
    }
    for (const item of data?.data ?? []) {
      const a = item.attributes;
      if (!a?.address) continue;
      const topPoolRefs = item.relationships?.top_pools?.data ?? [];
      const topPoolRef = topPoolRefs[0]?.id;
      const topPool = topPoolRef ? poolMap.get(topPoolRef) : undefined;
      const pa = topPool?.attributes;
      let m5Buys = 0;
      let m5Sells = 0;
      let h1Buys = 0;
      let h1Sells = 0;
      let h24Buys = 0;
      let h24Sells = 0;
      let m5VolumeUsd = 0;
      for (const ref of topPoolRefs) {
        const pAttrs = ref.id ? poolMap.get(ref.id)?.attributes : undefined;
        if (!pAttrs) continue;
        m5Buys += pAttrs.transactions?.m5?.buys ?? 0;
        m5Sells += pAttrs.transactions?.m5?.sells ?? 0;
        h1Buys += pAttrs.transactions?.h1?.buys ?? 0;
        h1Sells += pAttrs.transactions?.h1?.sells ?? 0;
        h24Buys += pAttrs.transactions?.h24?.buys ?? 0;
        h24Sells += pAttrs.transactions?.h24?.sells ?? 0;
        m5VolumeUsd += toNum(pAttrs.volume_usd?.m5);
      }
      out.set(a.address, {
        mint: a.address,
        symbol: a.symbol || a.address.slice(0, 6),
        name: a.name || a.symbol || "Unknown",
        decimals: typeof a.decimals === "number" ? a.decimals : 6,
        imageUrl: a.image_url ?? null,
        coingeckoCoinId: a.coingecko_coin_id ?? null,
        priceUsd: toNum(a.price_usd ?? pa?.base_token_price_usd),
        totalReserveUsd: toNum(a.total_reserve_in_usd),
        topPoolAddress: pa?.address ?? null,
        primaryPoolReserveUsd: toNum(pa?.reserve_in_usd),
        priceChangeM5: toNum(pa?.price_change_percentage?.m5),
        priceChangeM15: toNum(pa?.price_change_percentage?.m15),
        priceChangeH1: toNum(pa?.price_change_percentage?.h1),
        priceChangeH24: toNum(pa?.price_change_percentage?.h24),
        m5Buys,
        m5Sells,
        h1Buys,
        h1Sells,
        h24Buys,
        h24Sells,
        m5VolumeUsd,
        h24VolumeUsd: toNum(pa?.volume_usd?.h24),
      });
    }
  }
  return out;
}

export interface TokenInfoSummary {
  readonly mint: string;
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
  readonly imageUrl: string | null;
  readonly coingeckoCoinId: string | null;
  readonly gtScore: number | null;
  readonly gtScoreCreation: number | null;
  readonly holdersCount: number | null;
  readonly top10Pct: number | null;
  readonly mintAuthority: string | null;
  readonly freezeAuthority: string | null;
  readonly isNsfw: boolean;
}

export async function fetchTokenInfo(
  apiKey: string,
  sql: SqlLike,
  cap: number,
  mint: string,
): Promise<TokenInfoSummary | null> {
  const { status, data } = await cgGetJson<{
    data?: {
      attributes?: {
        address?: string;
        name?: string;
        symbol?: string;
        decimals?: number;
        image_url?: string | null;
        coingecko_coin_id?: string | null;
        gt_score?: number | null;
        gt_score_details?: { creation?: number | null };
        holders?: {
          count?: number;
          distribution_percentage?: { top_10?: string | number };
        };
        mint_authority?: string | null;
        freeze_authority?: string | null;
        is_nsfw?: boolean;
      };
    };
  }>(apiKey, sql, cap, `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/info`);
  if (status === 404 || !data?.data?.attributes) return null;
  const a = data.data.attributes;
  const rawTop10 = a.holders?.distribution_percentage?.top_10;
  return {
    mint: a.address || mint,
    name: a.name || a.symbol || "Unknown",
    symbol: a.symbol || mint.slice(0, 6),
    decimals: typeof a.decimals === "number" ? a.decimals : 6,
    imageUrl: a.image_url ?? null,
    coingeckoCoinId: a.coingecko_coin_id ?? null,
    gtScore: typeof a.gt_score === "number" ? a.gt_score : null,
    gtScoreCreation: typeof a.gt_score_details?.creation === "number" ? a.gt_score_details.creation : null,
    holdersCount: typeof a.holders?.count === "number" ? a.holders.count : null,
    top10Pct: rawTop10 !== undefined && rawTop10 !== null ? toNum(rawTop10) : null,
    mintAuthority: a.mint_authority ?? null,
    freezeAuthority: a.freeze_authority ?? null,
    isNsfw: Boolean(a.is_nsfw),
  };
}

export interface HolderChartPoint {
  readonly ts: number;
  readonly count: number;
}

export async function fetchTokenHoldersChart(
  apiKey: string,
  sql: SqlLike,
  cap: number,
  mint: string,
  days: "7" | "30" | "max" = "7",
): Promise<ReadonlyArray<HolderChartPoint>> {
  const { status, data } = await cgGetJson<{
    data?: {
      attributes?: {
        token_holders_list?: Array<[string | number, string | number]>;
      };
    };
  }>(
    apiKey,
    sql,
    cap,
    `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/holders_chart?days=${days}`,
  );
  if (status === 404 || !data?.data?.attributes?.token_holders_list) return [];
  const points: HolderChartPoint[] = [];
  for (const row of data.data.attributes.token_holders_list) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const rawTs = row[0];
    let ts = 0;
    if (typeof rawTs === "number" && Number.isFinite(rawTs)) {
      ts = rawTs > 1e12 ? Math.floor(rawTs / 1000) : Math.floor(rawTs);
    } else if (typeof rawTs === "string") {
      const parsed = Date.parse(rawTs);
      if (Number.isFinite(parsed)) ts = Math.floor(parsed / 1000);
    }
    const count = Math.round(toNum(row[1]));
    if (ts > 0 && count >= 0) {
      points.push({ ts, count });
    }
  }
  points.sort((a, b) => a.ts - b.ts);
  return points;
}

export async function fetchTokenTrades(
  apiKey: string,
  sql: SqlLike,
  cap: number,
  mint: string,
  timeoutMs?: number,
): Promise<
  ReadonlyArray<{
    readonly kind: string;
    readonly txFromAddress: string;
    readonly volumeInUsd: number;
    readonly blockTimestamp: string;
  }>
> {
  const { status, data } = await cgGetJson<{
    data?: Array<{
      attributes?: {
        kind?: string;
        tx_from_address?: string;
        volume_in_usd?: string | number;
        block_timestamp?: string;
      };
    }>;
  }>(
    apiKey,
    sql,
    cap,
    `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/trades`,
    1,
    timeoutMs,
  );
  if (status === 404 || !data?.data) return [];
  return data.data.map((t) => ({
    kind: t.attributes?.kind ?? "",
    txFromAddress: t.attributes?.tx_from_address ?? "",
    volumeInUsd: toNum(t.attributes?.volume_in_usd),
    blockTimestamp: t.attributes?.block_timestamp ?? "",
  }));
}

export async function resolvePoolToBaseMint(
  apiKey: string,
  sql: SqlLike,
  cap: number,
  poolAddress: string,
): Promise<string | null> {
  const { status, data } = await cgGetJson<{
    data?: {
      relationships?: {
        base_token?: { data?: { id?: string } };
      };
    };
  }>(
    apiKey,
    sql,
    cap,
    `/onchain/networks/solana/pools/${encodeURIComponent(poolAddress)}?include=base_token`,
  );
  if (status === 404) return null;
  const rawId = data?.data?.relationships?.base_token?.data?.id;
  if (!rawId) return null;
  return rawId.startsWith("solana_") ? rawId.slice("solana_".length) : rawId;
}
