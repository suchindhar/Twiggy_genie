-- Twiggy initial schema (Stage 6 Phase 2).
-- Mutable user data only. The restaurant/dish catalogue stays read-only
-- in memory, seeded from data/restaurants.json + data/dishes.json.
-- Bearer tokens are stored exclusively as SHA-256 hashes.

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT UNIQUE,           -- stored lower-cased; NULL for guests (multiple NULLs allowed)
  password_hash TEXT,                  -- scrypt "salt:hash"; NULL for guest users
  profile       JSONB NOT NULL,        -- diet, allergens, city, budget, address
  created_at    TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS api_tokens (
  token_hash  TEXT PRIMARY KEY,        -- hex SHA-256 of the bearer token, never the token itself
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  TIMESTAMPTZ NOT NULL,
  revoked_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_tokens_user_idx ON api_tokens (user_id);
CREATE INDEX IF NOT EXISTS api_tokens_expires_idx ON api_tokens (expires_at);

CREATE TABLE IF NOT EXISTS carts (
  user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT,
  items         JSONB NOT NULL DEFAULT '[]'::jsonb
);

CREATE TABLE IF NOT EXISTS previews (
  id                      TEXT PRIMARY KEY,
  user_id                 TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  checkout_hash           TEXT NOT NULL,
  total                   DOUBLE PRECISION NOT NULL,
  requires_high_value_ack BOOLEAN NOT NULL DEFAULT FALSE,
  warnings                JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at              TIMESTAMPTZ NOT NULL,
  expires_at              TIMESTAMPTZ NOT NULL,
  used_at                 TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS previews_user_idx ON previews (user_id);
CREATE INDEX IF NOT EXISTS previews_expires_idx ON previews (expires_at);

CREATE TABLE IF NOT EXISTS orders (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  preview_id    TEXT NOT NULL UNIQUE REFERENCES previews(id),  -- one order per preview, enforced by the DB
  restaurant_id TEXT NOT NULL,
  items         JSONB NOT NULL,
  subtotal      DOUBLE PRECISION NOT NULL,
  delivery_fee  DOUBLE PRECISION NOT NULL,
  total         DOUBLE PRECISION NOT NULL,
  eta_minutes   INTEGER NOT NULL,
  address       JSONB NOT NULL,
  placed_at     TIMESTAMPTZ NOT NULL,
  cancelled_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orders_user_placed_idx ON orders (user_id, placed_at DESC);

CREATE TABLE IF NOT EXISTS genie_sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_enc  TEXT NOT NULL,            -- AES-256-GCM encrypted bearer token (never plaintext)
  data       JSONB NOT NULL,           -- history, snapshots, pending question, approval handle
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS genie_sessions_user_idx ON genie_sessions (user_id);
