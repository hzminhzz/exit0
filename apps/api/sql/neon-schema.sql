-- Exit0 Wallet Shield — Neon Postgres 18 Schema
-- Idempotent DDL safe for repeated execution.

CREATE TABLE IF NOT EXISTS siws_nonces (
  nonce TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_siws_nonces_expires_at ON siws_nonces (expires_at);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  seeker_verified INTEGER NOT NULL DEFAULT 0,
  sgt_mints_json TEXT NOT NULL DEFAULT '[]',
  watch_cap INTEGER NOT NULL DEFAULT 25,
  expires_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_sessions_wallet ON sessions (wallet);

CREATE TABLE IF NOT EXISTS watched_wallets (
  wallet TEXT PRIMARY KEY,
  push_token TEXT,
  active_foreground_until BIGINT NOT NULL DEFAULT 0,
  summary_json TEXT,
  portfolio_mode TEXT NOT NULL DEFAULT 'live',
  shadow_wallet TEXT,
  updated_at BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_watched_wallets_fg ON watched_wallets (active_foreground_until);

CREATE TABLE IF NOT EXISTS shield_positions (
  wallet TEXT NOT NULL,
  mint TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  state_json TEXT NOT NULL,
  session_uncertain INTEGER NOT NULL DEFAULT 0,
  quote_expires_at BIGINT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (wallet, mint, epoch)
);

CREATE INDEX IF NOT EXISTS idx_shield_positions_wallet_mint ON shield_positions (wallet, mint, epoch DESC);
CREATE INDEX IF NOT EXISTS idx_shield_positions_quote_exp ON shield_positions (quote_expires_at) WHERE quote_expires_at > 0;

CREATE TABLE IF NOT EXISTS credit_usage (
  day_utc TEXT PRIMARY KEY,
  credits_used DOUBLE PRECISION NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sweep_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_rest_sweep_at BIGINT NOT NULL DEFAULT 0,
  last_rpc_sweep_at BIGINT NOT NULL DEFAULT 0,
  tick_count INTEGER NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL DEFAULT 0
);

INSERT INTO sweep_state (id, last_rest_sweep_at, last_rpc_sweep_at, tick_count, updated_at)
VALUES (1, 0, 0, 0, 0)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS worker_locks (
  lock_name TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS token_telemetry (
  mint TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  name TEXT NOT NULL,
  decimals INTEGER NOT NULL DEFAULT 6,
  image_url TEXT,
  coingecko_coin_id TEXT,
  gt_score DOUBLE PRECISION,
  gt_score_creation DOUBLE PRECISION,
  pool_address TEXT,
  price_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  peak_price_15m DOUBLE PRECISION NOT NULL DEFAULT 0,
  reserve_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  peak_reserve_15m DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_reserve_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  peak_total_reserve_15m DOUBLE PRECISION NOT NULL DEFAULT 0,
  price_samples_json TEXT NOT NULL DEFAULT '[]',
  price_change_24h DOUBLE PRECISION NOT NULL DEFAULT 0,
  h24_volume_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  holder_dd_pct DOUBLE PRECISION,
  holder_peak_count INTEGER,
  frozen_sybil INTEGER NOT NULL DEFAULT 0,
  holders_checked_at BIGINT NOT NULL DEFAULT 0,
  mint_audit_json TEXT,
  snapshot_hash TEXT,
  clean_ticks INTEGER NOT NULL DEFAULT 0,
  reasons_json TEXT NOT NULL DEFAULT '[]',
  updated_at BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS wallet_holdings (
  wallet TEXT NOT NULL,
  mint TEXT NOT NULL,
  symbol TEXT NOT NULL,
  name TEXT NOT NULL,
  decimals INTEGER NOT NULL DEFAULT 6,
  balance_raw TEXT NOT NULL DEFAULT '0',
  balance_ui DOUBLE PRECISION NOT NULL DEFAULT 0,
  value_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  price_change_24h DOUBLE PRECISION NOT NULL DEFAULT 0,
  is_exempt INTEGER NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (wallet, mint)
);

CREATE INDEX IF NOT EXISTS idx_wallet_holdings_mint ON wallet_holdings (mint);

CREATE TABLE IF NOT EXISTS eject_inflight (
  wallet TEXT NOT NULL,
  mint TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  target TEXT NOT NULL,
  signature TEXT,
  prior_raw_balance TEXT NOT NULL DEFAULT '0',
  last_valid_block_height BIGINT NOT NULL DEFAULT 0,
  quote_expires_at BIGINT NOT NULL DEFAULT 0,
  is_drill INTEGER NOT NULL DEFAULT 0,
  drill_mode TEXT NOT NULL DEFAULT 'mainnet',
  updated_at BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (wallet, mint)
);
