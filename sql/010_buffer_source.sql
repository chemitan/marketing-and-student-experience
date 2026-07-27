-- ============================================================
-- BUFFER INTEGRATION
-- Adds 'buffer' as an explicit source value (alongside the existing
-- 'manual' and 'puffer' webhook-push source) for the new daily cron
-- pull from Buffer's API — see backend/lib/buffer.js and
-- backend/api/cron/social-sync.js.
-- ============================================================
ALTER TABLE social_analytics DROP CONSTRAINT IF EXISTS social_analytics_source_check;
ALTER TABLE social_analytics ADD CONSTRAINT social_analytics_source_check
  CHECK (source IN ('manual', 'puffer', 'buffer', 'api'));
