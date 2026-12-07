export interface JupiterQuoteParams {
  readonly inputMint: string;
  readonly outputMint: string;
  readonly amountRaw: string;
  readonly slippageBps: number;
}

export interface JupiterQuoteResponse {
  readonly inputMint: string;
  readonly inAmount: string;
  readonly outputMint: string;
  readonly outAmount: string;
  readonly otherAmountThreshold: string;
  readonly swapMode: string;
  readonly slippageBps: number;
  readonly priceImpactPct: string;
  readonly routePlan: ReadonlyArray<unknown>;
  readonly [key: string]: unknown;
}

export interface JupiterSwapResponse {
  readonly swapTransaction: string;
  readonly lastValidBlockHeight: number;
  readonly prioritizationFeeLamports?: number;
}

const QUOTE_CACHE_TTL_MS = 5000;
const quoteCache = new Map<string, { expiresAt: number; quote: JupiterQuoteResponse }>();

function headersFor(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (apiKey) headers["x-api-key"] = apiKey;
  return headers;
}

export async function getJupiterQuote(
  baseUrl: string,
  apiKey: string | undefined,
  params: JupiterQuoteParams,
): Promise<JupiterQuoteResponse> {
  const cacheKey = `${params.inputMint}:${params.outputMint}:${params.amountRaw}:${params.slippageBps}`;
  const now = Date.now();
  const cached = quoteCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.quote;
  }

  const url = new URL(`${baseUrl.replace(/\/+$/, "")}/swap/v1/quote`);
  url.searchParams.set("inputMint", params.inputMint);
  url.searchParams.set("outputMint", params.outputMint);
  url.searchParams.set("amount", params.amountRaw);
  url.searchParams.set("slippageBps", String(params.slippageBps));
  url.searchParams.set("excludeRouters", "jupiterz");

  const res = await fetch(url.toString(), { headers: headersFor(apiKey) });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Jupiter quote failed (${res.status}): ${text.slice(0, 200)}`);
  }
  const quote = (await res.json()) as JupiterQuoteResponse;
  quoteCache.set(cacheKey, { expiresAt: now + QUOTE_CACHE_TTL_MS, quote });
  if (quoteCache.size > 128) {
    const oldest = quoteCache.keys().next().value;
    if (oldest) quoteCache.delete(oldest);
  }
  return quote;
}

export async function buildJupiterSwapTx(
  baseUrl: string,
  apiKey: string | undefined,
  quoteResponse: JupiterQuoteResponse,
  userPublicKey: string,
): Promise<JupiterSwapResponse> {
  const url = `${baseUrl.replace(/\/+$/, "")}/swap/v1/swap`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      ...headersFor(apiKey),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      quoteResponse,
      userPublicKey,
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: "auto",
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Jupiter swap build failed (${res.status}): ${text.slice(0, 200)}`);
  }
  return (await res.json()) as JupiterSwapResponse;
}
