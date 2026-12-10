-- VietLens 2.0 — Cloudflare D1 (SQLite) Schema
-- Apply locally:  wrangler d1 execute vietlens_db --local --file=./schema.sql
-- Apply remote:   wrangler d1 execute vietlens_db --remote --file=./schema.sql

CREATE TABLE IF NOT EXISTS orders (
  order_code TEXT PRIMARY KEY,
  status_token TEXT NOT NULL,
  plan_code TEXT NOT NULL,
  amount_vnd INTEGER NOT NULL,
  buyer_email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'paid' | 'expired'
  sepay_tx_id TEXT UNIQUE,
  license_key TEXT,
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);

CREATE TABLE IF NOT EXISTS licenses (
  license_key TEXT PRIMARY KEY,
  order_code TEXT,
  plan_code TEXT NOT NULL,               -- 'byok_lifetime' | 'pro_monthly' | 'pro_yearly'
  buyer_email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', -- 'active' | 'revoked' | 'expired'
  max_devices INTEGER NOT NULL DEFAULT 3,
  daily_quota INTEGER NOT NULL DEFAULT 0, -- 0 = BYOK (no server proxy), >0 = Pro proxy daily limit
  expires_at INTEGER,                     -- NULL for lifetime
  reset_count INTEGER NOT NULL DEFAULT 0,
  last_reset_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS license_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  license_key TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_label TEXT NOT NULL DEFAULT 'Browser',
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  UNIQUE(license_key, device_id),
  FOREIGN KEY(license_key) REFERENCES licenses(license_key) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS daily_usage (
  license_key TEXT NOT NULL,
  usage_date TEXT NOT NULL,               -- YYYY-MM-DD (UTC+7)
  calls_used INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(license_key, usage_date),
  FOREIGN KEY(license_key) REFERENCES licenses(license_key) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, created_at);
CREATE INDEX IF NOT EXISTS idx_devices_license ON license_devices(license_key);
