-- Phase 4 migrations — run once on Neon DB
-- 4.1 Driver rating system
ALTER TABLE jobs    ADD COLUMN IF NOT EXISTS driver_rating INT CHECK (driver_rating BETWEEN 1 AND 5);
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS avg_rating    FLOAT DEFAULT 5.0;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS rating_count  INT   DEFAULT 0;

-- 4.2 Vehicle type filtering
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS vehicle_type     TEXT DEFAULT 'standard';
ALTER TABLE jobs    ADD COLUMN IF NOT EXISTS vehicle_required TEXT DEFAULT 'standard';
-- Values: standard | flatbed | heavy | motorcycle

-- 4.4 Peak hour toggle
ALTER TABLE companies ADD COLUMN IF NOT EXISTS peak_mode    BOOLEAN DEFAULT FALSE;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS peak_message TEXT    DEFAULT 'High demand — estimated wait +10 min';

-- 4.5 Subscription expiry
ALTER TABLE companies ADD COLUMN IF NOT EXISTS subscription_expires_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '30 days');
ALTER TABLE companies ADD COLUMN IF NOT EXISTS reminder_sent_at        TIMESTAMPTZ;
