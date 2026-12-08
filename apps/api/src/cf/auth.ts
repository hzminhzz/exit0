import { getBase58Encoder, isAddress } from "@solana/kit";
import { verifySignIn } from "@solana/wallet-standard-util";
import type { SqlLike } from "./coingecko.ts";
import { asInt, type NeonSqlClient } from "./neon-sql.ts";

export interface IssuedSiwsPayload {
  readonly chainId: "solana:mainnet";
  readonly domain: string;
  readonly uri: string;
  readonly version: "1";
  readonly nonce: string;
  readonly issuedAt: string;
  readonly expirationTime: string;
  readonly statement: string;
}

export interface SessionRecord {
  readonly wallet: string;
  readonly seekerVerified: boolean;
  readonly sgtMints: ReadonlyArray<string>;
  readonly watchCap: number;
  readonly expiresAt: number;
}

const NONCE_TTL_SECS = 300;
const SESSION_TTL_SECS = 7 * 24 * 3600;

function randomHex(bytesLen: number): string {
  const buf = new Uint8Array(bytesLen);
  crypto.getRandomValues(buf);
  let out = "";
  for (const b of buf) out += b.toString(16).padStart(2, "0");
  return out;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  const bytes = new Uint8Array(digest);
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

export function buildFallbackAuthMessage(payload: IssuedSiwsPayload, walletAddress: string): string {
  return [
    `${payload.domain} wants you to sign in with your Solana account:`,
    walletAddress,
    "",
    payload.statement,
    "",
    `URI: ${payload.uri}`,
    `Version: ${payload.version}`,
    `Chain ID: ${payload.chainId}`,
    `Nonce: ${payload.nonce}`,
    `Issued At: ${payload.issuedAt}`,
    `Expiration Time: ${payload.expirationTime}`,
  ].join("\n");
}

export function issueSiwsNonce(sql: SqlLike, publicApiOrigin: string): IssuedSiwsPayload {
  const parsed = new URL(publicApiOrigin);
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const expiresAtSec = nowSec + NONCE_TTL_SECS;
  sql.exec("DELETE FROM siws_nonces WHERE expires_at <= ?", nowSec);
  const payload: IssuedSiwsPayload = {
    chainId: "solana:mainnet",
    domain: parsed.host,
    uri: publicApiOrigin.replace(/\/+$/, ""),
    version: "1",
    nonce: randomHex(16),
    issuedAt: new Date(nowMs).toISOString(),
    expirationTime: new Date(nowMs + NONCE_TTL_SECS * 1000).toISOString(),
    statement: "Sign in to Exit0 Wallet Shield",
  };
  sql.exec(
    "INSERT INTO siws_nonces (nonce, payload_json, expires_at) VALUES (?, ?, ?)",
    payload.nonce,
    JSON.stringify(payload),
    expiresAtSec,
  );
  return payload;
}

export function consumeSiwsNonce(sql: SqlLike, nonce: string): IssuedSiwsPayload | null {
  const nowSec = Math.floor(Date.now() / 1000);
  const rows = sql
    .exec<{ payload_json: string }>(
      "DELETE FROM siws_nonces WHERE nonce = ? AND expires_at > ? RETURNING payload_json",
      nonce,
      nowSec,
    )
    .toArray();
  const raw = rows[0]?.payload_json;
  if (!raw) return null;
  return JSON.parse(raw) as IssuedSiwsPayload;
}

export async function verifyWalletAuth(
  issued: IssuedSiwsPayload,
  body: {
    readonly address: string;
    readonly mode?: "siws" | "message";
    readonly signature: ReadonlyArray<number>;
    readonly signedMessage?: ReadonlyArray<number>;
  },
): Promise<boolean> {
  if (!isAddress(body.address)) return false;
  if (!Array.isArray(body.signature) || body.signature.length < 64) return false;
  const publicKeyBytes = new Uint8Array(getBase58Encoder().encode(body.address));
  if (publicKeyBytes.length !== 32) return false;
  const rawSigBytes = new Uint8Array(body.signature);

  if (body.mode === "message") {
    const expectedText = buildFallbackAuthMessage(issued, body.address);
    const expectedBytes = new TextEncoder().encode(expectedText);
    let sigBytes: Uint8Array<ArrayBuffer>;
    if (rawSigBytes.length === 64) {
      sigBytes = rawSigBytes;
    } else if (rawSigBytes.length === expectedBytes.length + 64) {
      // MWA MobileWalletAdapterClient.signMessages returns signedPayloads = message_bytes || 64-byte signature
      for (let i = 0; i < expectedBytes.length; i += 1) {
        if (rawSigBytes[i] !== expectedBytes[i]) return false;
      }
      sigBytes = new Uint8Array(rawSigBytes.subarray(expectedBytes.length));
    } else {
      return false;
    }
    const key = await crypto.subtle.importKey(
      "raw",
      publicKeyBytes,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return crypto.subtle.verify({ name: "Ed25519" }, key, sigBytes, expectedBytes);
  }

  if (rawSigBytes.length !== 64) return false;
  if (!Array.isArray(body.signedMessage) || body.signedMessage.length === 0) return false;
  return verifySignIn(
    { ...issued, address: body.address },
    {
      account: {
        address: body.address,
        chains: [],
        features: [],
        publicKey: publicKeyBytes,
      },
      signature: rawSigBytes,
      signedMessage: new Uint8Array(body.signedMessage),
    },
  );
}

export async function createSession(
  sql: SqlLike,
  signingSecret: string,
  wallet: string,
  seekerVerified: boolean,
  sgtMints: ReadonlyArray<string>,
  watchCap: number,
): Promise<{ readonly token: string; readonly expiresAt: number }> {
  const rawToken = `e0_${randomHex(32)}`;
  const tokenHash = await sha256Hex(`${signingSecret}:${rawToken}`);
  const nowSec = Math.floor(Date.now() / 1000);
  sql.exec("DELETE FROM sessions WHERE expires_at <= ?", nowSec);
  const expiresAt = nowSec + SESSION_TTL_SECS;
  sql.exec(
    `INSERT INTO sessions (token_hash, wallet, seeker_verified, sgt_mints_json, watch_cap, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    tokenHash,
    wallet,
    seekerVerified ? 1 : 0,
    JSON.stringify(sgtMints),
    watchCap,
    expiresAt,
    nowSec,
  );
  return { token: rawToken, expiresAt };
}

export async function authenticateRequest(
  sql: SqlLike,
  signingSecret: string,
  request: Request,
): Promise<SessionRecord | null> {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return null;
  const rawToken = header.slice("Bearer ".length).trim();
  if (!rawToken) return null;
  const tokenHash = await sha256Hex(`${signingSecret}:${rawToken}`);
  const nowSec = Math.floor(Date.now() / 1000);
  const rows = sql
    .exec<{
      wallet: string;
      seeker_verified: number;
      sgt_mints_json: string;
      watch_cap: number;
      expires_at: number;
    }>(
      "SELECT wallet, seeker_verified, sgt_mints_json, watch_cap, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?",
      tokenHash,
      nowSec,
    )
    .toArray();
  const row = rows[0];
  if (!row) return null;
  return {
    wallet: row.wallet,
    seekerVerified: row.seeker_verified === 1,
    sgtMints: JSON.parse(row.sgt_mints_json) as string[],
    watchCap: row.watch_cap,
    expiresAt: row.expires_at,
  };
}

export async function issueSiwsNonceNeon(
  db: NeonSqlClient,
  publicApiOrigin: string,
): Promise<IssuedSiwsPayload> {
  const parsed = new URL(publicApiOrigin);
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const expiresAtSec = nowSec + NONCE_TTL_SECS;
  const payload: IssuedSiwsPayload = {
    chainId: "solana:mainnet",
    domain: parsed.host,
    uri: publicApiOrigin.replace(/\/+$/, ""),
    version: "1",
    nonce: randomHex(16),
    issuedAt: new Date(nowMs).toISOString(),
    expirationTime: new Date(nowMs + NONCE_TTL_SECS * 1000).toISOString(),
    statement: "Sign in to Exit0 Wallet Shield",
  };
  await db.transaction([
    { query: "DELETE FROM siws_nonces WHERE expires_at <= $1", params: [nowSec] },
    {
      query: "INSERT INTO siws_nonces (nonce, payload_json, expires_at) VALUES ($1, $2, $3)",
      params: [payload.nonce, JSON.stringify(payload), expiresAtSec],
    },
  ]);
  return payload;
}

export async function peekSiwsNonceNeon(
  db: NeonSqlClient,
  nonce: string,
): Promise<IssuedSiwsPayload | null> {
  const nowSec = Math.floor(Date.now() / 1000);
  const res = await db.query<{ payload_json: string }>(
    "SELECT payload_json FROM siws_nonces WHERE nonce = $1 AND expires_at > $2",
    [nonce, nowSec],
  );
  const raw = res.rows[0]?.payload_json;
  if (!raw) return null;
  return JSON.parse(raw) as IssuedSiwsPayload;
}

export async function consumeSiwsNonceNeon(
  db: NeonSqlClient,
  nonce: string,
): Promise<IssuedSiwsPayload | null> {
  const nowSec = Math.floor(Date.now() / 1000);
  const res = await db.query<{ payload_json: string }>(
    "DELETE FROM siws_nonces WHERE nonce = $1 AND expires_at > $2 RETURNING payload_json",
    [nonce, nowSec],
  );
  const raw = res.rows[0]?.payload_json;
  if (!raw) return null;
  return JSON.parse(raw) as IssuedSiwsPayload;
}

export async function createSessionNeon(
  db: NeonSqlClient,
  signingSecret: string,
  wallet: string,
  seekerVerified: boolean,
  sgtMints: ReadonlyArray<string>,
  watchCap: number,
): Promise<{ readonly token: string; readonly expiresAt: number }> {
  const rawToken = `e0_${randomHex(32)}`;
  const tokenHash = await sha256Hex(`${signingSecret}:${rawToken}`);
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresAt = nowSec + SESSION_TTL_SECS;
  await db.transaction([
    { query: "DELETE FROM sessions WHERE expires_at <= $1", params: [nowSec] },
    {
      query: `INSERT INTO sessions (token_hash, wallet, seeker_verified, sgt_mints_json, watch_cap, expires_at, created_at)
              VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      params: [
        tokenHash,
        wallet,
        seekerVerified ? 1 : 0,
        JSON.stringify(sgtMints),
        watchCap,
        expiresAt,
        nowSec,
      ],
    },
  ]);
  return { token: rawToken, expiresAt };
}

export async function authenticateRequestNeon(
  db: NeonSqlClient,
  signingSecret: string,
  request: Request,
): Promise<SessionRecord | null> {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return null;
  const rawToken = header.slice("Bearer ".length).trim();
  if (!rawToken) return null;
  const tokenHash = await sha256Hex(`${signingSecret}:${rawToken}`);
  const nowSec = Math.floor(Date.now() / 1000);
  const res = await db.query<{
    wallet: string;
    seeker_verified: number | string;
    sgt_mints_json: string;
    watch_cap: number | string;
    expires_at: number | string;
  }>(
    "SELECT wallet, seeker_verified, sgt_mints_json, watch_cap, expires_at FROM sessions WHERE token_hash = $1 AND expires_at > $2",
    [tokenHash, nowSec],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    wallet: row.wallet,
    seekerVerified: asInt(row.seeker_verified) === 1,
    sgtMints: JSON.parse(row.sgt_mints_json) as string[],
    watchCap: asInt(row.watch_cap, 5),
    expiresAt: asInt(row.expires_at),
  };
}
