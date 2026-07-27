-- ============================================================
-- BACKFILL: computed_stage is a cached column, only refreshed by
-- update_lead_stage() the next time a row is written to
-- tour_bookings/interview_bookings/admission_applications/
-- admission_payments for that lead. Leads whose stage was last
-- computed while lead_computed_stages was still the stale,
-- pre-interview view (see 008_fix_stale_computed_stage_view.sql)
-- are stuck on the wrong value (e.g. a lead sitting on
-- 'tour_booked' despite already having a passed interview) until
-- something else touches them. Recompute everyone once, through
-- the corrected view, using the same guard the trigger itself uses
-- so declined/lapsed/dead_lead leads are left untouched.
-- ============================================================
UPDATE marketing_leads l
SET computed_stage = lcs.computed_stage, updated_at = NOW()
FROM lead_computed_stages lcs
WHERE lcs.id = l.id
  AND l.computed_stage NOT IN ('declined', 'lapsed', 'dead_lead')
  AND l.computed_stage IS DISTINCT FROM lcs.computed_stage;
