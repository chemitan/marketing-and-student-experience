-- ============================================================
-- FIX: lead_computed_stages was still running the pre-interview
-- version from 005_fix_enrolled_stage_view.sql (no interview_bookings
-- join, ELSE 'lead') instead of the one 006_interview_and_dead_lead.sql
-- defines (ELSE 'interested_lead', includes the interview_booked case).
-- Booking a tour first always masked this, since tb.id being non-null
-- kept the fallback from ever being hit. Booking an interview directly
-- (no tour) hits the ELSE branch, and 'lead' isn't a valid
-- computed_stage under the current CHECK constraint, so the trigger's
-- UPDATE fails with "violates check constraint
-- marketing_leads_computed_stage_check". Re-applying 006's version here.
-- ============================================================
CREATE OR REPLACE VIEW lead_computed_stages AS
SELECT
    l.id,
    CASE
        WHEN ap.id IS NOT NULL THEN 'admission_paid'
        WHEN aa.id IS NOT NULL AND aa.enrolled_at IS NOT NULL THEN 'enrolled'
        WHEN aa.id IS NOT NULL THEN 'form_filled'
        WHEN ib.id IS NOT NULL THEN 'interview_booked'
        WHEN tb.id IS NOT NULL THEN 'tour_booked'
        ELSE 'interested_lead'
    END AS computed_stage
FROM marketing_leads l
LEFT JOIN LATERAL (
    SELECT id FROM admission_payments WHERE lead_id = l.id LIMIT 1
) ap ON TRUE
LEFT JOIN LATERAL (
    SELECT id, enrolled_at FROM admission_applications WHERE lead_id = l.id LIMIT 1
) aa ON TRUE
LEFT JOIN LATERAL (
    SELECT id FROM interview_bookings WHERE lead_id = l.id ORDER BY created_at DESC LIMIT 1
) ib ON TRUE
LEFT JOIN LATERAL (
    SELECT id FROM tour_bookings WHERE lead_id = l.id LIMIT 1
) tb ON TRUE;

-- Any lead currently stuck with the invalid 'lead' value (written before
-- this fix, then silently rejected — so in practice this should affect
-- zero rows, but it's here for safety) gets recomputed through the
-- corrected view.
UPDATE marketing_leads SET computed_stage = 'interested_lead'
WHERE computed_stage NOT IN (
    'interested_lead','dead_lead','tour_booked','interview_booked',
    'form_filled','enrolled','admission_paid','declined','lapsed'
);
