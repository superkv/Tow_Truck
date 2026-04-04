-- Phase 2: Reliability + Multi-tenancy Foundation
-- Run after phase1.sql

-- ── 2.2 Driver acceptance rate (EMA updated on each accept/decline) ─────────
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS acceptance_rate FLOAT DEFAULT 1.0;

-- ── 2.3 Companies table ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS companies (
  id                      SERIAL PRIMARY KEY,
  company_name            TEXT NOT NULL,
  phone                   TEXT UNIQUE NOT NULL,   -- admin phone for OTP login
  plan                    TEXT DEFAULT 'starter', -- starter | professional | enterprise
  max_drivers             INT DEFAULT 3,
  subscription_expires_at TIMESTAMPTZ,
  created_at              TIMESTAMPTZ DEFAULT NOW()
);

-- ── 2.3 Add company_id foreign keys to existing tables ───────────────────────
ALTER TABLE drivers          ADD COLUMN IF NOT EXISTS company_id       INT REFERENCES companies(id);
ALTER TABLE drivers          ADD COLUMN IF NOT EXISTS is_company_admin BOOLEAN DEFAULT FALSE;
ALTER TABLE jobs             ADD COLUMN IF NOT EXISTS company_id       INT REFERENCES companies(id);
ALTER TABLE driver_locations ADD COLUMN IF NOT EXISTS company_id       INT REFERENCES companies(id);

-- ── 2.3 Seed the default company (existing single-tenant installation) ────────
INSERT INTO companies (company_name, phone, plan, max_drivers)
  VALUES ('Default Company', '+923359519916', 'enterprise', 999)
  ON CONFLICT (phone) DO NOTHING;

-- ── 2.3 Migrate existing rows to the default company ─────────────────────────
UPDATE drivers
  SET company_id = (SELECT id FROM companies WHERE phone = '+923359519916')
  WHERE company_id IS NULL;

UPDATE jobs
  SET company_id = (SELECT id FROM companies WHERE phone = '+923359519916')
  WHERE company_id IS NULL;

UPDATE driver_locations
  SET company_id = (SELECT id FROM companies WHERE phone = '+923359519916')
  WHERE company_id IS NULL;
