import {
  getPrimarySkrDomain,
  getSkrDomains,
  normalizeSkrName,
  resolveSkrDomain,
} from "@solana-mobile/skr-domain";
import { getSeekerGenesisTokens } from "@solana-mobile/skr-genesis-token";
import {
  AccountState,
  getMintDecoder,
  TOKEN_2022_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import {
  address,
  assertIsSignature,
  createSolanaRpc,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  isAddress,
} from "@solana/kit";
import type { MintSecurityAudit } from "./risk.ts";

const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ZERO_ADDRESS = "11111111111111111111111111111111";

function nonZero(addr: string | null | undefined): string | null {
  if (!addr || addr === ZERO_ADDRESS) return null;
  return addr;
}

async function rpcJson<T>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  const init: RequestInit = {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  };
  if (typeof AbortSignal !== "undefined" && "timeout" in AbortSignal) {
    init.signal = AbortSignal.timeout(8000);
  }
  const res = await fetch(rpcUrl, init);
  if (!res.ok) {
    throw new Error(`Solana RPC ${method} HTTP ${res.status}`);
  }
  const body = (await res.json()) as { result?: T; error?: { message?: string; code?: number } };
  if (body.error) {
    throw new Error(`Solana RPC ${method} error ${body.error.code ?? ""}: ${body.error.message ?? "unknown"}`);
  }
  return body.result as T;
}

export async function inspectMintsBatch(
  rpcUrl: string,
  mints: ReadonlyArray<string>,
): Promise<Map<string, MintSecurityAudit>> {
  const validMints = mints.filter((m) => isAddress(m) && m !== ZERO_ADDRESS);
  const out = new Map<string, MintSecurityAudit>();
  const mintDecoder = getMintDecoder();
  const base64Encoder = getBase64Encoder();

  for (let i = 0; i < validMints.length; i += 100) {
    const chunk = validMints.slice(i, i + 100);
    const result = await rpcJson<{
      value: Array<{ owner?: string; data?: [string, string] | string } | null>;
    }>(rpcUrl, "getMultipleAccounts", [chunk, { encoding: "base64", commitment: "confirmed" }]);

    for (let idx = 0; idx < chunk.length; idx += 1) {
      const mint = chunk[idx]!;
      const acct = result.value[idx];
      if (!acct || !acct.owner) {
        out.set(mint, {
          mint,
          program: "unknown",
          decimals: 6,
          mintAuthority: null,
          freezeAuthority: null,
          permanentDelegate: null,
          transferHookProgram: null,
          transferFeeBps: 0,
          transferFeeAuthority: null,
          pausable: false,
          paused: false,
          defaultAccountStateFrozen: false,
          mintCloseAuthority: null,
          flags: [],
          snapshotHash: "missing",
        });
        continue;
      }

      const owner = acct.owner;
      const program: "spl-token" | "token-2022" | "unknown" =
        owner === TOKEN_2022_PROGRAM_ADDRESS
          ? "token-2022"
          : owner === SPL_TOKEN_PROGRAM
            ? "spl-token"
            : "unknown";

      if (program === "unknown") {
        out.set(mint, {
          mint,
          program,
          decimals: 6,
          mintAuthority: null,
          freezeAuthority: null,
          permanentDelegate: null,
          transferHookProgram: null,
          transferFeeBps: 0,
          transferFeeAuthority: null,
          pausable: false,
          paused: false,
          defaultAccountStateFrozen: false,
          mintCloseAuthority: null,
          flags: ["Non-token mint owner"],
          snapshotHash: `owner:${owner}`,
        });
        continue;
      }

      const rawBase64 = Array.isArray(acct.data) ? acct.data[0] : typeof acct.data === "string" ? acct.data : "";
      const rawBytes = base64Encoder.encode(rawBase64);
      const decoded = mintDecoder.decode(rawBytes);

      const mintAuthority =
        decoded.mintAuthority.__option === "Some" ? nonZero(String(decoded.mintAuthority.value)) : null;
      const freezeAuthority =
        decoded.freezeAuthority.__option === "Some" ? nonZero(String(decoded.freezeAuthority.value)) : null;

      let permanentDelegate: string | null = null;
      let transferHookProgram: string | null = null;
      let transferFeeBps = 0;
      let transferFeeAuthority: string | null = null;
      let pausable = false;
      let paused = false;
      let defaultAccountStateFrozen = false;
      let mintCloseAuthority: string | null = null;

      if (program === "token-2022" && decoded.extensions.__option === "Some") {
        for (const ext of decoded.extensions.value) {
          switch (ext.__kind) {
            case "PermanentDelegate":
              permanentDelegate = nonZero(String(ext.delegate));
              break;
            case "TransferHook":
              transferHookProgram = nonZero(String(ext.programId));
              break;
            case "TransferFeeConfig":
              transferFeeBps = Math.max(
                ext.olderTransferFee.transferFeeBasisPoints,
                ext.newerTransferFee.transferFeeBasisPoints,
              );
              transferFeeAuthority = nonZero(String(ext.transferFeeConfigAuthority));
              break;
            case "PausableConfig":
              pausable = true;
              paused = Boolean(ext.paused);
              break;
            case "DefaultAccountState":
              defaultAccountStateFrozen = ext.state === AccountState.Frozen;
              break;
            case "MintCloseAuthority":
              mintCloseAuthority = nonZero(String(ext.closeAuthority));
              break;
            default:
              break;
          }
        }
      }

      const flags: string[] = [];
      if (permanentDelegate) flags.push("PermanentDelegate");
      if (transferHookProgram) flags.push("TransferHook");
      if (paused) flags.push("MintPaused");
      else if (pausable) flags.push("Pausable");
      if (defaultAccountStateFrozen) flags.push("DefaultAccountFrozen");
      if (transferFeeBps > 0) flags.push(`TransferFee:${transferFeeBps}bps`);
      if (transferFeeAuthority) flags.push("MutableTransferFee");
      if (mintCloseAuthority) flags.push("MintCloseAuthority");
      if (freezeAuthority) flags.push("FreezeAuthority");
      if (mintAuthority) flags.push("MintAuthority");

      const snapshotHash = JSON.stringify({
        p: program,
        ma: mintAuthority,
        fa: freezeAuthority,
        pd: permanentDelegate,
        th: transferHookProgram,
        tf: transferFeeBps,
        tfa: transferFeeAuthority,
        ps: paused,
        df: defaultAccountStateFrozen,
        mc: mintCloseAuthority,
      });

      out.set(mint, {
        mint,
        program,
        decimals: decoded.decimals,
        mintAuthority,
        freezeAuthority,
        permanentDelegate,
        transferHookProgram,
        transferFeeBps,
        transferFeeAuthority,
        pausable,
        paused,
        defaultAccountStateFrozen,
        mintCloseAuthority,
        flags,
        snapshotHash,
      });
    }
  }
  return out;
}

export async function fetchWalletSgtMints(
  rpcUrl: string,
  walletAddress: string,
): Promise<ReadonlyArray<string>> {
  const rpc = createSolanaRpc(rpcUrl);
  const tokens = await getSeekerGenesisTokens(rpc, address(walletAddress));
  return tokens.map((token) => String(token.mint));
}

export function normalizeSkrDomainInput(raw: string): string {
  return normalizeSkrName(raw);
}

export async function resolveSkrDomainForward(
  rpcUrl: string,
  normalizedDomain: string,
): Promise<{
  readonly domain: string;
  readonly address: string;
  readonly expiresAt: string | null;
} | null> {
  const rpc = createSolanaRpc(rpcUrl);
  const resolved = await resolveSkrDomain(rpc, normalizedDomain);
  if (!resolved) return null;
  const rawExp: unknown = resolved.expiresAt;
  const expiresAt =
    rawExp instanceof Date
      ? rawExp.toISOString()
      : typeof rawExp === "number" || typeof rawExp === "bigint"
        ? new Date(Number(rawExp) * 1000).toISOString()
        : null;
  return {
    domain: normalizedDomain,
    address: String(resolved.owner),
    expiresAt,
  };
}

export async function resolveSkrAddressReverse(
  rpcUrl: string,
  walletAddress: string,
): Promise<{ readonly domain: string; readonly isPrimary: boolean } | null> {
  const rpc = createSolanaRpc(rpcUrl);
  const owner = address(walletAddress);
  const primary = await getPrimarySkrDomain(rpc, owner);
  if (primary) {
    return { domain: primary, isPrimary: true };
  }
  const owned = await getSkrDomains(rpc, owner).catch(() => [] as string[]);
  const fallback = owned[0] ?? null;
  if (!fallback) return null;
  return { domain: fallback, isPrimary: false };
}

export async function getWalletTokenBalanceRaw(
  rpcUrl: string,
  walletAddress: string,
  mint: string,
): Promise<bigint> {
  const result = await rpcJson<{
    value: Array<{
      account?: {
        data?: {
          parsed?: {
            info?: {
              tokenAmount?: { amount?: string };
            };
          };
        };
      };
    }>;
  }>(rpcUrl, "getTokenAccountsByOwner", [
    walletAddress,
    { mint },
    { encoding: "jsonParsed", commitment: "confirmed" },
  ]);

  let total = 0n;
  for (const item of result.value ?? []) {
    const amountStr = item.account?.data?.parsed?.info?.tokenAmount?.amount;
    if (amountStr) {
      total += BigInt(amountStr);
    }
  }
  return total;
}

export function assertSingleSignerSwapTx(base64Tx: string): void {
  const txBytes = getBase64Encoder().encode(base64Tx);
  const decodedTx = getTransactionDecoder().decode(txBytes);
  const compiledMsg = getCompiledTransactionMessageDecoder().decode(decodedTx.messageBytes);
  const required = compiledMsg.header.numSignerAccounts;
  if (required !== 1) {
    throw new Error(`Rejected swap transaction: expected 1 required signer, got ${required}`);
  }
}

export interface SwapSimulationResult {
  readonly ok: boolean;
  readonly err: unknown;
  readonly unitsConsumed: number;
  readonly logs: ReadonlyArray<string>;
}

export async function simulateUnsignedSwap(
  rpcUrl: string,
  base64Tx: string,
): Promise<SwapSimulationResult> {
  const result = await rpcJson<{
    value?: {
      err?: unknown;
      unitsConsumed?: number;
      logs?: string[];
    };
  }>(rpcUrl, "simulateTransaction", [
    base64Tx,
    {
      encoding: "base64",
      sigVerify: false,
      replaceRecentBlockhash: true,
      commitment: "confirmed",
    },
  ]);

  const v = result.value;
  return {
    ok: v !== undefined && (v.err === null || v.err === undefined),
    err: v?.err ?? null,
    unitsConsumed: v?.unitsConsumed ?? 0,
    logs: (v?.logs ?? []).slice(0, 12),
  };
}

export async function checkSignatureOnce(
  rpcUrl: string,
  signature: string,
  lastValidBlockHeight: number,
): Promise<{ readonly state: "confirmed" | "failed" | "expired" | "pending"; readonly err?: unknown }> {
  assertIsSignature(signature);
  const rpc = createSolanaRpc(rpcUrl);
  const {
    value: [status],
  } = await rpc.getSignatureStatuses([signature]).send();

  if (status?.err) {
    return { state: "failed", err: status.err };
  }
  if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
    return { state: "confirmed" };
  }
  if (lastValidBlockHeight > 0) {
    const currentHeight = await rpc.getBlockHeight({ commitment: "confirmed" }).send();
    if (currentHeight > BigInt(lastValidBlockHeight)) {
      return { state: "expired" };
    }
  }
  return { state: "pending" };
}

export async function reconcileUncertainEject(
  rpcUrl: string,
  walletAddress: string,
  mint: string,
  priorRawBalance: bigint,
  lastValidBlockHeight: number,
): Promise<"confirmed" | "aborted" | "pending"> {
  const currentBalance = await getWalletTokenBalanceRaw(rpcUrl, walletAddress, mint);
  if (priorRawBalance > 0n && currentBalance === 0n) {
    return "confirmed";
  }
  const rpc = createSolanaRpc(rpcUrl);
  const currentHeight = await rpc.getBlockHeight({ commitment: "confirmed" }).send();
  if (lastValidBlockHeight > 0 && currentHeight > BigInt(lastValidBlockHeight)) {
    return currentBalance === 0n ? "confirmed" : "aborted";
  }
  return "pending";
}
