-- ============================================================
-- PERFORMANCE INDEXES
-- GET /marketing/leads (Leads.jsx's main query, up to 500 rows)
-- runs a correlated EXISTS/LATERAL against each of these tables
-- per row, with no index on the join column — a full scan of
-- each table for every lead, every page load. Same columns are
-- also hit by update_lead_stage() and compute_lead_score() on
-- every tour/interview/application/payment write.
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_tour_bookings_lead        ON tour_bookings(lead_id);
CREATE INDEX IF NOT EXISTS idx_admission_apps_lead        ON admission_applications(lead_id);
CREATE INDEX IF NOT EXISTS idx_admission_payments_lead    ON admission_payments(lead_id);

-- Sibling/dedupe checks on every new lead (marketing.js /apply and /leads
-- POST) scan these by phone with no index — a full scan per submission.
CREATE INDEX IF NOT EXISTS idx_students_parent_phone      ON students(parent_phone);
CREATE INDEX IF NOT EXISTS idx_students_parent2_phone     ON students(parent2_phone);
CREATE INDEX IF NOT EXISTS idx_leads_parent_phone         ON marketing_leads(parent_phone);

-- Dispensary dashboard/quotation filters, same missing-index pattern.
CREATE INDEX IF NOT EXISTS idx_drug_inventory_campus      ON drug_inventory(campus_id);
CREATE INDEX IF NOT EXISTS idx_drug_quotations_campus      ON drug_quotations(campus_id);
CREATE INDEX IF NOT EXISTS idx_drug_quotations_status       ON drug_quotations(status);
