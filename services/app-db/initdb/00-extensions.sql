-- Runs once, when the data volume is first created. Schemas are applied by their owners
-- (the pipeline for admin boundaries, the gateway from Phase 5) so they can evolve.
CREATE EXTENSION IF NOT EXISTS postgis;
