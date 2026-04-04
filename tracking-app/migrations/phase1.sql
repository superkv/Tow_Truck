-- Phase 1 Migration: Data Foundation
-- Run this against your Neon PostgreSQL database before deploying Phase 1 code.
-- Safe to run multiple times (uses IF NOT EXISTS).

-- ─── New drivers table (replaces Sheets 'drivers' tab) ─────────────────────
CREATE TABLE IF NOT EXISTS drivers (
  phone_number      VARCHAR(30)  PRIMARY KEY,
  driver_name       VARCHAR(100) NOT NULL,
  pin               VARCHAR(10),
  status            VARCHAR(20)  DEFAULT 'offline',  -- offline|available|dispatched|on_job
  expected_lat      DECIMAL(10,8),
  expected_lng      DECIMAL(11,8),
  push_subscription TEXT,                            -- Web Push JSON (was Sheets push_token col)
  last_gps_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ  DEFAULT NOW(),
  updated_at        TIMESTAMPTZ  DEFAULT NOW()
);

-- ─── New jobs table (replaces Sheets 'jobs' tab) ────────────────────────────
CREATE TABLE IF NOT EXISTS jobs (
  job_token         VARCHAR(100) PRIMARY KEY,
  call_id           VARCHAR(100),
  customer_name     VARCHAR(100),
  customer_phone    VARCHAR(30),
  issue_type        VARCHAR(100),
  urgency           INTEGER      DEFAULT 3,
  customer_lat      DECIMAL(10,8),
  customer_lng      DECIMAL(11,8),
  driver_phone      VARCHAR(30)  REFERENCES drivers(phone_number) ON DELETE SET NULL,
  driver_name       VARCHAR(100),
  eta_minutes       INTEGER,
  status            VARCHAR(20)  DEFAULT 'pending',  -- See state machine
  dispatch_attempts INTEGER      DEFAULT 0,
  offered_drivers   TEXT[],                          -- phones already tried
  created_at        TIMESTAMPTZ  DEFAULT NOW(),
  accepted_at       TIMESTAMPTZ,
  completed_at      TIMESTAMPTZ,
  updated_at        TIMESTAMPTZ  DEFAULT NOW()
);

-- ─── Failed dispatches table (replaces Sheets 'pending_queue' tab) ──────────
CREATE TABLE IF NOT EXISTS failed_dispatches (
  id            BIGSERIAL    PRIMARY KEY,
  call_id       VARCHAR(100),
  customer_name VARCHAR(100),
  customer_phone VARCHAR(30),
  issue_type    VARCHAR(100),
  reason        VARCHAR(200),  -- 'no_drivers_available', 'max_attempts_reached'
  created_at    TIMESTAMPTZ  DEFAULT NOW(),
  resolved      BOOLEAN      DEFAULT FALSE
);

-- ─── Job events audit table (used by state machine, expanded in Phase 4) ────
CREATE TABLE IF NOT EXISTS job_events (
  id          BIGSERIAL    PRIMARY KEY,
  job_token   VARCHAR(100) NOT NULL REFERENCES jobs(job_token) ON DELETE CASCADE,
  event_type  VARCHAR(50)  NOT NULL,
  actor       VARCHAR(50),   -- driver phone, 'system', 'cron', 'admin'
  metadata    JSONB,
  created_at  TIMESTAMPTZ  DEFAULT NOW()
);

-- ─── Indexes ─────────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_jobs_status       ON jobs (status);
CREATE INDEX IF NOT EXISTS idx_jobs_driver       ON jobs (driver_phone, status);
CREATE INDEX IF NOT EXISTS idx_drivers_status    ON drivers (status);
CREATE INDEX IF NOT EXISTS idx_job_events_token  ON job_events (job_token, created_at);

-- ─── Seed drivers from your existing data ───────────────────────────────────
-- Replace these rows with your actual driver data before running.
-- Example:
-- INSERT INTO drivers (phone_number, driver_name, pin, status)
-- VALUES ('+15551234567', 'John Smith', '1234', 'offline')
-- ON CONFLICT (phone_number) DO NOTHING;
