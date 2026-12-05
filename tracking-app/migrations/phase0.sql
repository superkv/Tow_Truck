-- Phase 0 Migration: Base tables that pre-date Phase 1
-- Required on a fresh Neon database before phase1..phase6. Safe to run multiple times.

CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE IF NOT EXISTS driver_locations (
  driver_id    VARCHAR(30)  PRIMARY KEY,
  driver_name  VARCHAR(100),
  lat          DOUBLE PRECISION,
  lng          DOUBLE PRECISION,
  geom         geometry(Point, 4326) GENERATED ALWAYS AS (
                 CASE WHEN lat IS NOT NULL AND lng IS NOT NULL
                      THEN ST_SetSRID(ST_MakePoint(lng, lat), 4326) END
               ) STORED,
  updated_at   TIMESTAMPTZ  DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS driver_locations_geom_idx ON driver_locations USING GIST (geom);

CREATE TABLE IF NOT EXISTS job_gps_state (
  job_token     VARCHAR(64)  PRIMARY KEY,
  driver_id     VARCHAR(30),
  driver_name   VARCHAR(100),
  driver_phone  VARCHAR(30),
  driver_lat    DOUBLE PRECISION,
  driver_lng    DOUBLE PRECISION,
  customer_lat  DOUBLE PRECISION,
  customer_lng  DOUBLE PRECISION,
  eta_minutes   INT,
  issue_type    TEXT,
  status        VARCHAR(20)  DEFAULT 'pending',
  created_at    TIMESTAMPTZ  DEFAULT NOW(),
  updated_at    TIMESTAMPTZ  DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS job_gps_state_driver_idx ON job_gps_state (driver_id, status);

CREATE TABLE IF NOT EXISTS location_history (
  id          BIGSERIAL    PRIMARY KEY,
  driver_id   VARCHAR(30)  NOT NULL,
  job_token   VARCHAR(64),
  lat         DOUBLE PRECISION NOT NULL,
  lng         DOUBLE PRECISION NOT NULL,
  recorded_at TIMESTAMPTZ  DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS location_history_driver_idx ON location_history (driver_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS locate_sessions (
  call_id     VARCHAR(64)  PRIMARY KEY,
  lat         DOUBLE PRECISION,
  lng         DOUBLE PRECISION,
  accuracy    DOUBLE PRECISION,
  created_at  TIMESTAMPTZ  DEFAULT NOW()
);
