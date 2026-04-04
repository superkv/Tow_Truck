-- Phase 6 DB Migrations
-- Run once on Neon PostgreSQL before deploying Phase 6 code

-- F1: Sequential dispatch tracking
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS current_offer_index INT DEFAULT 0;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS offered_at TIMESTAMPTZ;

-- F5: Two-sided rating (driver rates customer)
ALTER TABLE jobs    ADD COLUMN IF NOT EXISTS customer_rating       INT CHECK (customer_rating BETWEEN 1 AND 5);
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS avg_customer_rating   FLOAT DEFAULT 5.0;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS customer_rating_count INT DEFAULT 0;

-- F8: Two-leg journey — service shop destination
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS service_type  TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shop_name     TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shop_lat      DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shop_lng      DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shop_address  TEXT;

-- F8: GPS audit trail (start/end of each leg, both parties)
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS driver_start_lat   DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS driver_start_lng   DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS customer_start_lat DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS customer_start_lng DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shop_confirmed_lat DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shop_confirmed_lng DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS completed_at_lat   DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS completed_at_lng   DOUBLE PRECISION;

-- F8: GPS state for dual-destination tracking
ALTER TABLE job_gps_state ADD COLUMN IF NOT EXISTS destination_lat  DOUBLE PRECISION;
ALTER TABLE job_gps_state ADD COLUMN IF NOT EXISTS destination_lng  DOUBLE PRECISION;
ALTER TABLE job_gps_state ADD COLUMN IF NOT EXISTS destination_name TEXT;
ALTER TABLE job_gps_state ADD COLUMN IF NOT EXISTS leg              TEXT DEFAULT 'pickup';
