const express = require('express');
const router  = express.Router();
const path    = require('path');
const multer  = require('multer');
const rateLimit = require('express-rate-limit');
const db      = require('../db');
const { authenticateSession, requireRole, requirePasswordChanged } = require('../middleware/auth');
const { sendEmail, sendSMS, sendWhatsApp }  = require('../middleware/notifications');
const { broadcast } = require('../lib/realtime');
const { BUCKETS, uploadFile, getSignedUrl } = require('../lib/storage');
const { sendServerError, escapeHtml, loadScopedRow, forbiddenOrNotFound } = require('../lib/safe');

const applyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many applications from this IP. Please try again later.' },
});

// Public — parent inquiry form creates a lead at the start of the funnel.
// Does NOT insert admission_applications (that would jump to form_filled).
// Registered BEFORE authenticateSession so it stays reachable without a login token.
router.post('/apply', applyLimiter, async (req, res) => {
  const {
    campus_id, parent_name, parent_phone, parent_email, parent_phone2,
    whatsapp_number, occupation, residence, region,
    child_name, child_age, child_gender, interested_class, boarding_day,
    how_heard, source_detail, campaign_id,
  } = req.body;

  if (!campus_id || !parent_name || !parent_phone)
    return res.status(400).json({ error: 'Campus, parent name and phone are required.' });

  try {
    // Check sibling/returning family
    const siblingCheck = await db.query(
      `SELECT id FROM students WHERE campus_id = $1 AND (parent_phone = $2 OR parent2_phone = $2) LIMIT 1`,
      [campus_id, parent_phone]
    );
    const siblingFlag = siblingCheck.rows.length > 0;

    // Deduplicate by phone — return existing lead without advancing stage
    const existing = await db.query(
      'SELECT id, computed_stage FROM marketing_leads WHERE parent_phone = $1 AND campus_id = $2 LIMIT 1',
      [parent_phone, campus_id]
    );

    let leadId;
    if (existing.rows.length) {
      leadId = existing.rows[0].id;
      return res.json({ success: true, leadId, existing: true });
    }

    const leadResult = await db.query(
      `INSERT INTO marketing_leads
         (campus_id, parent_name, parent_phone, parent_phone2, parent_email,
          whatsapp_number, occupation, residence, region,
          child_name, child_age, child_gender, interested_class, boarding_day,
          how_heard, source_detail, campaign_id, sibling_flag, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'online_form')
       RETURNING id`,
      [campus_id, parent_name, parent_phone, parent_phone2, parent_email,
       whatsapp_number, occupation, residence, region,
       child_name, child_age, child_gender, interested_class, boarding_day,
       how_heard, source_detail, campaign_id || null, siblingFlag]
    );
    leadId = leadResult.rows[0].id;

    // Update lead score
    const { rows: scoreRows } = await db.query(
      'SELECT compute_lead_score($1) AS score', [leadId]
    );
    await db.query('UPDATE marketing_leads SET lead_score = $1 WHERE id = $2', [scoreRows[0].score, leadId]);

    // Confirmation email to parent
    if (parent_email) {
      sendEmail({
        to: parent_email,
        subject: 'Application Received — Silverleaf Academy',
        html: `<p>Dear ${escapeHtml(parent_name)}, we have received your inquiry for ${escapeHtml(child_name || 'your child')} at Silverleaf Academy. Our team will be in touch shortly. Thank you!</p>`,
      });
    }

    // Update campaign lead count
    if (campaign_id) {
      await db.query(
        'UPDATE marketing_campaigns SET leads_generated = leads_generated + 1 WHERE id = $1',
        [campaign_id]
      );
    }

    res.json({ success: true, leadId });
  } catch (err) {
    console.error('Public apply error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

router.use(authenticateSession);
router.use(requirePasswordChanged);

const MARKETING_ROLES = ['global_marketing_head', 'campus_marketing_head'];
router.use(requireRole(...MARKETING_ROLES));

function assertCampusAccess(scope, campusId) {
  if (scope.isGlobal) return true;
  return campusId != null && String(campusId) === String(scope.campusId);
}

async function loadLeadForScope(leadId, scope) {
  const { rows } = await db.query(
    'SELECT * FROM marketing_leads WHERE id = $1',
    [leadId]
  );
  if (!rows.length) return null;
  if (!assertCampusAccess(scope, rows[0].campus_id)) return false;
  return rows[0];
}

// Days after the initial form-link nudge to send follow-up reminders
const FORM_REMINDER_OFFSETS_DAYS = [3, 7];
const STAGE_COMPLETE = ['form_filled', 'enrolled', 'admission_paid', 'declined', 'lapsed', 'dead_lead'];

// The real admission application now lives on Ed Admin's site. The lead id is
// appended as `ref` so Ed Admin's completion webhook (POST
// /api/webhooks/edadmin/application-submitted, in server.js) can tell us
// which lead to move to 'form_filled'.
const EDADMIN_APPLICATION_URL = 'https://silverleafacademy.ed-space.net/onlineapplication.cfm';

async function sendApplicationLink(lead) {
  const childRef = lead.child_name || 'your child';
  const link = `${EDADMIN_APPLICATION_URL}?ref=${lead.id}`;
  const message = `Dear ${lead.parent_name}, congratulations! ${childRef} has passed the admission interview at Silverleaf Academy. Please complete the online admission application here: ${link} — this takes you straight to our admissions system, and our team is notified automatically once you submit it.`;

  if (lead.whatsapp_number) sendWhatsApp({ phone: lead.whatsapp_number, message, fallbackPhone: lead.parent_phone });
  else if (lead.parent_phone) sendSMS({ phone: lead.parent_phone, message });
  if (lead.parent_email) {
    sendEmail({
      to: lead.parent_email,
      subject: 'Complete Your Admission Application — Silverleaf Academy',
      html: `<p>Dear ${escapeHtml(lead.parent_name)}, congratulations! ${escapeHtml(childRef)} has passed the admission interview at Silverleaf Academy.</p><p>Please click below to complete the online admission application:</p><p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p><p>This takes you straight to our admissions system — our team is notified automatically once you submit it.</p>`,
    });
  }

  await db.query(
    `INSERT INTO lead_form_reminders (lead_id, started_at, step, stopped, stopped_reason, updated_at)
     VALUES ($1, NOW(), 0, FALSE, NULL, NOW())
     ON CONFLICT (lead_id) DO UPDATE SET
       started_at = NOW(), step = 0, stopped = FALSE, stopped_reason = NULL, updated_at = NOW()`,
    [lead.id]
  );
}

// ── Admission form document upload ────────────────────────────
const uploadAdmissionForm = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = [
      'application/pdf', 'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/html',
    ];
    cb(null, allowed.includes(file.mimetype) || /\.html?$/i.test(file.originalname));
  },
}).single('file');

function campusScope(scope, alias = '') {
  const a = alias ? `${alias}.` : '';
  return scope.isGlobal
    ? { where: '', params: [] }
    : { where: `WHERE ${a}campus_id = $1`, params: [scope.campusId] };
}

// ── DASHBOARD ───────────────────────────────────────────────
router.get('/dashboard', async (req, res) => {
  const { scope } = req;
  const p  = scope.isGlobal ? [] : [scope.campusId];
  const cw = scope.isGlobal ? '' : 'WHERE campus_id = $1';
  const lw = scope.isGlobal ? '' : 'WHERE l.campus_id = $1';

  try {
    const [funnel, sources, campaigns, social, events, campusBreakdown] = await Promise.all([
      db.query(
        `SELECT computed_stage, COUNT(*) AS count
         FROM marketing_leads ${cw} GROUP BY computed_stage`,
        p
      ),
      db.query(
        `SELECT source, COUNT(*) AS count,
                COUNT(*) FILTER (WHERE computed_stage = 'admission_paid') AS conversions
         FROM marketing_leads ${cw} GROUP BY source ORDER BY count DESC`,
        p
      ),
      db.query(
        `SELECT id, name, type, budget, spent, leads_generated, conversions, status
         FROM marketing_campaigns
         ${scope.isGlobal ? "WHERE status = 'active'" : "WHERE status = 'active' AND (campus_id = $1 OR campus_id IS NULL)"}
         ORDER BY created_at DESC LIMIT 5`,
        p
      ),
      db.query(
        `SELECT platform, SUM(followers) AS followers, SUM(reach) AS reach,
                ROUND(AVG(engagement_rate),2) AS engagement
         FROM social_analytics
         WHERE date >= CURRENT_DATE - INTERVAL '30 days' ${scope.isGlobal ? '' : 'AND (campus_id = $1 OR campus_id IS NULL)'}
         GROUP BY platform`,
        p
      ),
      db.query(
        `SELECT * FROM school_events
         WHERE start_date >= CURRENT_DATE
           ${scope.isGlobal ? '' : 'AND (campus_id = $1 OR campus_id IS NULL)'}
         ORDER BY start_date LIMIT 5`,
        p
      ),
      scope.isGlobal ? db.query(
        `SELECT c.id, c.name, c.code,
                COUNT(DISTINCT l.id) AS total_leads,
                COUNT(DISTINCT l.id) FILTER (WHERE l.computed_stage = 'admission_paid') AS paid,
                COUNT(DISTINCT l.id) FILTER (WHERE l.computed_stage = 'form_filled')   AS forms,
                COUNT(DISTINCT tb.id) AS total_tours
         FROM campuses c
         LEFT JOIN marketing_leads l  ON l.campus_id = c.id
         LEFT JOIN tour_bookings   tb ON tb.campus_id = c.id
         GROUP BY c.id, c.name, c.code ORDER BY c.name`
      ) : Promise.resolve({ rows: [] }),
    ]);

    res.json({
      funnel:          funnel.rows,
      sources:         sources.rows,
      activeCampaigns: campaigns.rows,
      social:          social.rows,
      upcomingEvents:  events.rows,
      campusBreakdown: campusBreakdown.rows,
    });
  } catch (err) {
    return sendServerError(res, err);
  }
});

// ── LEADS ───────────────────────────────────────────────────
router.get('/leads', async (req, res) => {
  const { scope } = req;
  const { stage, source, assigned_to, search, page = 1, limit = 50 } = req.query;
  const offset = (page - 1) * limit;
  let params = [], conds = [];

  if (!scope.isGlobal) { params.push(scope.campusId); conds.push(`l.campus_id = $${params.length}`); }
  if (stage)       { params.push(stage);       conds.push(`l.computed_stage = $${params.length}`); }
  if (source)      { params.push(source);      conds.push(`l.source = $${params.length}`); }
  if (assigned_to) { params.push(assigned_to); conds.push(`l.assigned_to = $${params.length}`); }
  if (search) {
    params.push(`%${search}%`);
    conds.push(`(l.parent_name ILIKE $${params.length} OR l.child_name ILIKE $${params.length} OR l.parent_phone ILIKE $${params.length})`);
  }
  conds.push(`l.is_archived = FALSE`);

  const where = 'WHERE ' + conds.join(' AND ');
  params.push(limit, offset);

  try {
    const [leads, total] = await Promise.all([
      db.query(
        `SELECT l.*, c.name AS campus_name,
                u.name AS assigned_name,
                mc.name AS campaign_name,
                EXISTS(SELECT 1 FROM tour_bookings WHERE lead_id = l.id) AS has_tour,
                EXISTS(SELECT 1 FROM admission_applications WHERE lead_id = l.id) AS has_application,
                EXISTS(SELECT 1 FROM admission_payments WHERE lead_id = l.id) AS has_payment,
                (li.id IS NOT NULL) AS has_interview,
                li.id AS interview_id, li.outcome AS interview_outcome,
                li.interview_date, li.interview_time
         FROM marketing_leads l
         LEFT JOIN campuses c ON l.campus_id = c.id
         LEFT JOIN users u ON l.assigned_to = u.id
         LEFT JOIN marketing_campaigns mc ON l.campaign_id = mc.id
         LEFT JOIN LATERAL (
           SELECT id, outcome, interview_date, interview_time
           FROM interview_bookings WHERE lead_id = l.id
           ORDER BY created_at DESC LIMIT 1
         ) li ON TRUE
         ${where}
         ORDER BY l.lead_score DESC, l.updated_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      ),
      db.query(
        `SELECT COUNT(*) FROM marketing_leads l ${where}`,
        params.slice(0, -2)
      ),
    ]);

    res.json({ data: leads.rows, total: parseInt(total.rows[0].count), page: +page, limit: +limit });
  } catch (err) {
    return sendServerError(res, err);
  }
});

router.post('/leads', requireRole(...MARKETING_ROLES), async (req, res) => {
  const {
    campus_id, parent_name, parent_phone, parent_email, whatsapp_number,
    child_name, child_age, child_gender, interested_class, boarding_day,
    source, source_detail, campaign_id, notes, how_heard,
  } = req.body;

  const campusId = req.scope.isGlobal ? campus_id : req.scope.campusId;
  if (!campusId) return res.status(400).json({ error: 'Campus is required.' });

  try {
    const siblingCheck = await db.query(
      `SELECT id FROM students WHERE campus_id = $1 AND (parent_phone = $2 OR parent2_phone = $2) LIMIT 1`,
      [campusId, parent_phone]
    );

    const { rows } = await db.query(
      `INSERT INTO marketing_leads
         (campus_id, created_by, parent_name, parent_phone, parent_email, whatsapp_number,
          child_name, child_age, child_gender, interested_class, boarding_day,
          source, source_detail, campaign_id, notes, how_heard,
          sibling_flag, assigned_to)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       RETURNING *`,
      [campusId, req.user.id, parent_name, parent_phone, parent_email, whatsapp_number,
       child_name, child_age === '' || child_age === undefined ? null : child_age, child_gender, interested_class, boarding_day,
       source || 'walk_in', source_detail, campaign_id || null, notes, how_heard,
       siblingCheck.rows.length > 0, req.user.id]
    );

    if (campaign_id) {
      await db.query('UPDATE marketing_campaigns SET leads_generated = leads_generated + 1 WHERE id = $1', [campaign_id]);
    }

    res.json({ success: true, lead: rows[0] });
  } catch (err) {
    return sendServerError(res, err);
  }
});

router.patch('/leads/:id', requireRole(...MARKETING_ROLES), async (req, res) => {
  const { notes, follow_up_date, assigned_to, decline_reason, is_archived } = req.body;
  try {
    const lead = await loadLeadForScope(req.params.id, req.scope);
    if (lead === null) return res.status(404).json({ error: 'Lead not found.' });
    if (lead === false) return res.status(403).json({ error: 'Lead is outside your campus scope.' });

    const { rows } = await db.query(
      `UPDATE marketing_leads SET
         notes         = COALESCE($1, notes),
         follow_up_date= COALESCE($2, follow_up_date),
         assigned_to   = COALESCE($3, assigned_to),
         decline_reason= COALESCE($4, decline_reason),
         is_archived   = COALESCE($5, is_archived),
         updated_at    = NOW()
       WHERE id = $6 RETURNING *`,
      [notes, follow_up_date, assigned_to, decline_reason, is_archived, req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Lead not found.' });
    res.json({ success: true, lead: rows[0] });
  } catch (err) {
    console.error('Patch lead error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// Mark lead as declined or lapsed
router.patch('/leads/:id/status', requireRole(...MARKETING_ROLES), async (req, res) => {
  const { status, reason } = req.body;
  if (!['declined', 'lapsed'].includes(status))
    return res.status(400).json({ error: 'Status must be declined or lapsed.' });
  try {
    const lead = await loadLeadForScope(req.params.id, req.scope);
    if (lead === null) return res.status(404).json({ error: 'Lead not found.' });
    if (lead === false) return res.status(403).json({ error: 'Lead is outside your campus scope.' });

    const { rows } = await db.query(
      `UPDATE marketing_leads SET computed_stage = $1, decline_reason = $2, updated_at = NOW()
       WHERE id = $3 RETURNING *`,
      [status, reason, req.params.id]
    );
    res.json({ success: true, lead: rows[0] });
  } catch (err) {
    console.error('Patch lead status error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// Current admission form document (singleton)
// `file_url` stores the Supabase Storage object path, not a URL — signed URLs expire,
// so a fresh one is generated here on every read.
router.get('/admission-form', async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT f.file_url, f.file_name, f.uploaded_at, u.name AS uploaded_by_name
       FROM admission_form_document f LEFT JOIN users u ON u.id = f.uploaded_by WHERE f.id = 1`
    );
    if (!rows.length) return res.json(null);
    const signedUrl = await getSignedUrl(BUCKETS.admissionForms, rows[0].file_url);
    res.json({ ...rows[0], file_url: signedUrl });
  } catch (err) {
    return sendServerError(res, err);
  }
});

router.post('/admission-form', requireRole(...MARKETING_ROLES), (req, res) => {
  uploadAdmissionForm(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message || 'Upload failed — only PDF/Word files up to 10MB are allowed.' });
    if (!req.file) return res.status(400).json({ error: 'Only PDF/Word files up to 10MB are allowed.' });
    try {
      const objectPath = `admission-form-${Date.now()}${path.extname(req.file.originalname)}`;
      await uploadFile(BUCKETS.admissionForms, objectPath, req.file.buffer, req.file.mimetype);
      const { rows } = await db.query(
        `INSERT INTO admission_form_document (id, file_url, file_name, uploaded_by, uploaded_at)
         VALUES (1, $1, $2, $3, NOW())
         ON CONFLICT (id) DO UPDATE SET file_url = $1, file_name = $2, uploaded_by = $3, uploaded_at = NOW()
         RETURNING file_url, file_name, uploaded_at`,
        [objectPath, req.file.originalname, req.user.id]
      );
      const signedUrl = await getSignedUrl(BUCKETS.admissionForms, rows[0].file_url);
      res.json({ success: true, ...rows[0], file_url: signedUrl });
    } catch (err) {
      return sendServerError(res, err);
    }
  });
});

// Send the Ed Admin application link — triggered by staff confirming the
// "send link?" popup shown right after marking an interview passed, or
// resent manually later if the parent says the message didn't land.
router.post('/leads/:id/send-form-link', requireRole(...MARKETING_ROLES), async (req, res) => {
  try {
    const scoped = await loadLeadForScope(req.params.id, req.scope);
    if (scoped === null) return res.status(404).json({ error: 'Lead not found.' });
    if (scoped === false) return res.status(403).json({ error: 'Lead is outside your campus scope.' });

    const { rows } = await db.query(
      `SELECT id, parent_name, child_name, parent_phone, parent_email, whatsapp_number, computed_stage,
              EXISTS(SELECT 1 FROM admission_applications WHERE lead_id = marketing_leads.id) AS has_application,
              (SELECT outcome FROM interview_bookings WHERE lead_id = marketing_leads.id ORDER BY created_at DESC LIMIT 1) AS interview_outcome
       FROM marketing_leads WHERE id = $1`,
      [req.params.id]
    );
    const lead = rows[0];

    if (lead.has_application || STAGE_COMPLETE.includes(lead.computed_stage))
      return res.status(400).json({ error: 'This lead has already completed or does not need the admission form step.' });

    if (lead.interview_outcome !== 'passed')
      return res.status(400).json({ error: 'The lead must pass the interview before the admission form can be sent.' });

    await sendApplicationLink(lead);

    res.json({ success: true });
  } catch (err) {
    return sendServerError(res, err);
  }
});

// Manual fallback for the interview_booked → form_filled (Register) step —
// staff confirm the parent sent the completed Ed Admin form back, rather than
// waiting on the Ed Admin webhook (POST /api/webhooks/edadmin/application-submitted).
// Same insert shape as that webhook (edadmin_ref stays NULL and gets backfilled
// if/when the webhook does eventually fire — see its "alreadyRecorded" branch),
// and mirrors it in sending no parent notification here either, since Ed Admin's
// own site already confirms receipt to the parent when they submit.
router.patch('/leads/:id/mark-form-received', requireRole(...MARKETING_ROLES), async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT id, campus_id, computed_stage,
              EXISTS(SELECT 1 FROM admission_applications WHERE lead_id = marketing_leads.id) AS has_application,
              (SELECT outcome FROM interview_bookings WHERE lead_id = marketing_leads.id ORDER BY created_at DESC LIMIT 1) AS interview_outcome
       FROM marketing_leads WHERE id = $1`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Lead not found.' });
    const lead = rows[0];

    if (lead.has_application || STAGE_COMPLETE.includes(lead.computed_stage))
      return res.status(400).json({ error: 'This lead has already completed or does not need the admission form step.' });

    if (lead.interview_outcome !== 'passed')
      return res.status(400).json({ error: 'The lead must pass the interview before the admission form can be marked received.' });

    // Fires trg_application_stage → moves the lead to 'form_filled' (Register).
    await db.query(
      `INSERT INTO admission_applications (lead_id, campus_id, submitted_at) VALUES ($1, $2, NOW())`,
      [lead.id, lead.campus_id]
    );

    const { rows: scoreRows } = await db.query('SELECT compute_lead_score($1) AS score', [lead.id]);
    await db.query('UPDATE marketing_leads SET lead_score = $1 WHERE id = $2', [scoreRows[0].score, lead.id]);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Manual fallback for the form_filled → enrolled step, for use until/alongside the
// Ed Admin webhook (POST /api/webhooks/edadmin/enrolment-confirmed) is connected.
// Guarded to only fire from 'form_filled' so it can't override a stage Ed Admin (or a
// payment) already advanced past this point.
router.patch('/leads/:id/mark-enrolled', requireRole(...MARKETING_ROLES), async (req, res) => {
  try {
    const lead = await loadLeadForScope(req.params.id, req.scope);
    if (lead === null) return res.status(404).json({ error: 'Lead not found.' });
    if (lead === false) return res.status(403).json({ error: 'Lead is outside your campus scope.' });

    if (lead.computed_stage !== 'form_filled')
      return res.status(400).json({ error: 'Only leads with a completed admission form can be marked as enrolled.' });

    await db.query(`UPDATE marketing_leads SET computed_stage = 'enrolled', updated_at = NOW() WHERE id = $1`, [lead.id]);
    await db.query(
      `UPDATE admission_applications SET enrolment_source = 'manual', enrolled_at = NOW(), enrolled_by = $1 WHERE lead_id = $2`,
      [req.user.id, lead.id]
    );

    const message = `Dear ${lead.parent_name}, congratulations! ${lead.child_name || 'Your child'} has been offered a place at Silverleaf Academy. Please complete the admission payment to secure the place, then send us your payment receipt so our admissions team can confirm it and finalize the enrolment.`;
    if (lead.whatsapp_number) sendWhatsApp({ phone: lead.whatsapp_number, message, fallbackPhone: lead.parent_phone });
    else if (lead.parent_phone) sendSMS({ phone: lead.parent_phone, message });
    if (lead.parent_email) {
      sendEmail({
        to: lead.parent_email,
        subject: 'Congratulations — Admission Offer from Silverleaf Academy',
        html: `<p>${escapeHtml(message)}</p>`,
      });
    }

    res.json({ success: true });
  } catch (err) {
    return sendServerError(res, err);
  }
});

// ── TOURS ───────────────────────────────────────────────────
router.get('/tours', async (req, res) => {
  const { scope } = req;
  try {
    const { rows } = await db.query(
      `SELECT t.*, c.name AS campus_name, l.parent_name, l.child_name, l.parent_phone
       FROM tour_bookings t
       LEFT JOIN campuses c ON t.campus_id = c.id
       LEFT JOIN marketing_leads l ON t.lead_id = l.id
       ${scope.isGlobal ? '' : 'WHERE t.campus_id = $1'}
       ORDER BY t.tour_date DESC`,
      scope.isGlobal ? [] : [scope.campusId]
    );
    res.json(rows);
  } catch (err) {
    return sendServerError(res, err);
  }
});

router.post('/tours', requireRole(...MARKETING_ROLES), async (req, res) => {
  const { lead_id, booked_by_name, booked_by_phone, booked_by_email, whatsapp_number, tour_date, tour_time, campus_id } = req.body;
  const campusId = req.scope.isGlobal ? campus_id : req.scope.campusId;

  try {
    if (lead_id) {
      const lead = await loadLeadForScope(lead_id, req.scope);
      if (lead === null) return res.status(404).json({ error: 'Lead not found.' });
      if (lead === false) return res.status(403).json({ error: 'Lead is outside your campus scope.' });
    }

    const { rows } = await db.query(
      `INSERT INTO tour_bookings (lead_id, campus_id, booked_by_name, booked_by_phone, booked_by_email, tour_date, tour_time, conducted_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [lead_id || null, campusId, booked_by_name, booked_by_phone, booked_by_email, tour_date, tour_time, req.user.id]
    );

    // If lead exists, score update
    if (lead_id) {
      const { rows: scoreRows } = await db.query('SELECT compute_lead_score($1) AS score', [lead_id]);
      await db.query('UPDATE marketing_leads SET lead_score = $1, updated_at = NOW() WHERE id = $2', [scoreRows[0].score, lead_id]);
    }

    const tourMessage = `Dear ${booked_by_name}, your campus tour at Silverleaf Academy is confirmed for ${tour_date}${tour_time ? ` at ${tour_time}` : ''}. Please arrive 15 minutes early at reception, and bring a valid ID and your child's most recent school report (if applicable). We look forward to welcoming you!`;

    if (booked_by_email) {
      sendEmail({
        to: booked_by_email,
        subject: 'Tour Booking Confirmed — Silverleaf Academy',
        html: `<p>${escapeHtml(tourMessage)}</p>`,
      });
    }
    if (whatsapp_number) sendWhatsApp({ phone: whatsapp_number, message: tourMessage, fallbackPhone: booked_by_phone });
    else if (booked_by_phone) sendSMS({ phone: booked_by_phone, message: tourMessage });

    res.json({ success: true, booking: rows[0] });
  } catch (err) {
    return sendServerError(res, err);
  }
});

router.patch('/tours/:id', requireRole(...MARKETING_ROLES), async (req, res) => {
  const { status, rating, feedback } = req.body;
  try {
    const tour = await loadScopedRow(db, 'tour_bookings', req.params.id, req.scope);
    const blocked = forbiddenOrNotFound(res, tour);
    if (blocked) return blocked;

    const { rows } = await db.query(
      'UPDATE tour_bookings SET status=$1, rating=$2, feedback=$3 WHERE id=$4 RETURNING *',
      [status, rating, feedback, req.params.id]
    );
    res.json({ success: true, booking: rows[0] });
  } catch (err) {
    return sendServerError(res, err);
  }
});

// ── INTERVIEWS ────────────────────────────────────────────────
router.get('/interviews', async (req, res) => {
  const { scope } = req;
  try {
    const { rows } = await db.query(
      `SELECT i.*, c.name AS campus_name, l.parent_name, l.child_name, l.parent_phone
       FROM interview_bookings i
       LEFT JOIN campuses c ON i.campus_id = c.id
       LEFT JOIN marketing_leads l ON i.lead_id = l.id
       ${scope.isGlobal ? '' : 'WHERE i.campus_id = $1'}
       ORDER BY i.interview_date DESC`,
      scope.isGlobal ? [] : [scope.campusId]
    );
    res.json(rows);
  } catch (err) {
    return sendServerError(res, err);
  }
});

// Book (or rebook, after a failed attempt) the admission interview. The
// campus tour is optional — some families go straight to interview.
router.post('/leads/:id/interviews', requireRole(...MARKETING_ROLES), async (req, res) => {
  const { interview_date, interview_time, campus_id } = req.body;
  if (!interview_date) return res.status(400).json({ error: 'Interview date is required.' });

  try {
    const scoped = await loadLeadForScope(req.params.id, req.scope);
    if (scoped === null) return res.status(404).json({ error: 'Lead not found.' });
    if (scoped === false) return res.status(403).json({ error: 'Lead is outside your campus scope.' });

    const { rows } = await db.query(
      `SELECT id, campus_id, parent_name, child_name, parent_phone, parent_email, whatsapp_number
       FROM marketing_leads WHERE id = $1`,
      [req.params.id]
    );
    const lead = rows[0];

    // Global heads can choose which campus hosts the interview; campus heads
    // are locked to their own campus regardless of what the request sends.
    const campusId = req.scope.isGlobal ? (campus_id || lead.campus_id) : req.scope.campusId;

    const { rows: campusRows } = await db.query('SELECT name FROM campuses WHERE id = $1', [campusId]);
    const campusName = campusRows[0]?.name;

    const { rows: booking } = await db.query(
      `INSERT INTO interview_bookings (lead_id, campus_id, interview_date, interview_time, conducted_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [lead.id, campusId, interview_date, interview_time || null, req.user.id]
    );

    const message = `Dear ${lead.parent_name}, welcome to the Silverleaf Academy family! We're pleased to invite ${lead.child_name || 'your child'} for an admission interview at our ${campusName || 'Silverleaf Academy'} campus on ${interview_date}${interview_time ? ` at ${interview_time}` : ''}. Please arrive 15 minutes early. We look forward to meeting you!`;
    if (lead.whatsapp_number) sendWhatsApp({ phone: lead.whatsapp_number, message, fallbackPhone: lead.parent_phone });
    else if (lead.parent_phone) sendSMS({ phone: lead.parent_phone, message });
    if (lead.parent_email) {
      sendEmail({
        to: lead.parent_email,
        subject: 'Admission Interview Scheduled — Silverleaf Academy',
        html: `<p>${escapeHtml(message)}</p>`,
      });
    }

    res.json({ success: true, booking: booking[0] });
  } catch (err) {
    return sendServerError(res, err);
  }
});

// Grade the interview pass/fail. Failing does not end the funnel; staff can
// call the booking route again to rebook. Passing no longer auto-sends the
// Ed Admin link — staff confirm via the "send link?" popup shown right after
// this call, which then hits POST /leads/:id/send-form-link.
router.patch('/interviews/:id/outcome', requireRole(...MARKETING_ROLES), async (req, res) => {
  const { outcome, notes } = req.body;
  if (!['passed', 'failed'].includes(outcome))
    return res.status(400).json({ error: 'Outcome must be passed or failed.' });

  try {
    const bookingRow = await loadScopedRow(db, 'interview_bookings', req.params.id, req.scope);
    const blocked = forbiddenOrNotFound(res, bookingRow);
    if (blocked) return blocked;

    const { rows } = await db.query(
      `UPDATE interview_bookings SET outcome = $1, status = 'completed', notes = COALESCE($2, notes), updated_at = NOW()
       WHERE id = $3 RETURNING *`,
      [outcome, notes, req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Interview not found.' });
    const booking = rows[0];

    if (outcome === 'failed') {
      const { rows: leadRows } = await db.query(
        'SELECT id, parent_name, child_name, parent_phone, parent_email, whatsapp_number FROM marketing_leads WHERE id = $1',
        [booking.lead_id]
      );
      const lead = leadRows[0];
      if (lead) {
        const message = `Dear ${lead.parent_name}, thank you for attending the admission interview for ${lead.child_name || 'your child'} at Silverleaf Academy. They did not pass this time — one of our staff will call you shortly to discuss next steps.`;
        if (lead.whatsapp_number) sendWhatsApp({ phone: lead.whatsapp_number, message, fallbackPhone: lead.parent_phone });
        else if (lead.parent_phone) sendSMS({ phone: lead.parent_phone, message });
        if (lead.parent_email) {
          sendEmail({
            to: lead.parent_email,
            subject: 'Interview Result — Silverleaf Academy',
            html: `<p>${escapeHtml(message)}</p>`,
          });
        }
      }
    }

    res.json({ success: true, booking });
  } catch (err) {
    return sendServerError(res, err);
  }
});

// ── ADMISSION PAYMENTS ───────────────────────────────────────
router.post('/payments', requireRole(...MARKETING_ROLES), async (req, res) => {
  const { lead_id, campus_id, amount, currency, payment_method, reference_number, paid_at, notes } = req.body;
  const campusId = req.scope.isGlobal ? campus_id : req.scope.campusId;

  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0)
    return res.status(400).json({ error: 'amount must be a positive number.' });

  try {
    const leadRow = await loadLeadForScope(lead_id, req.scope);
    if (leadRow === null) return res.status(404).json({ error: 'Lead not found.' });
    if (leadRow === false) return res.status(403).json({ error: 'Lead is outside your campus scope.' });
    if (leadRow.computed_stage !== 'enrolled')
      return res.status(400).json({ error: 'This lead must be enrolled before payment can be recorded.' });

    const { rows } = await db.query(
      `INSERT INTO admission_payments
         (lead_id, campus_id, amount, currency, payment_method, reference_number, paid_at, received_by, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [lead_id, campusId, numericAmount, currency || 'TZS', payment_method, reference_number, paid_at || new Date(), req.user.id, notes]
    );

    // Update score
    const { rows: s } = await db.query('SELECT compute_lead_score($1) AS score', [lead_id]);
    await db.query('UPDATE marketing_leads SET lead_score = $1 WHERE id = $2', [s[0].score, lead_id]);

    // Update campaign conversions + fetch contact details for the receipt
    const lead = (await db.query(
      'SELECT campaign_id, parent_email, parent_name, parent_phone, whatsapp_number, child_name FROM marketing_leads WHERE id = $1',
      [lead_id]
    )).rows[0];
    if (lead?.campaign_id) {
      await db.query('UPDATE marketing_campaigns SET conversions = conversions + 1 WHERE id = $1', [lead.campaign_id]);
    }

    // Payment confirmation / receipt to parent
    const receiptMsg = `Dear ${lead.parent_name}, we've received your admission payment of ${currency || 'TZS'} ${amount} for ${lead.child_name || 'your child'}${reference_number ? ` (ref: ${reference_number})` : ''}. Welcome to the Silverleaf Academy family! Our admissions team will be in touch with onboarding details.`;
    if (lead.whatsapp_number) sendWhatsApp({ phone: lead.whatsapp_number, message: receiptMsg, fallbackPhone: lead.parent_phone });
    else if (lead.parent_phone) sendSMS({ phone: lead.parent_phone, message: receiptMsg });
    if (lead.parent_email) {
      sendEmail({
        to: lead.parent_email,
        subject: 'Payment Received — Welcome to Silverleaf Academy',
        html: `<p>${escapeHtml(receiptMsg)}</p>`,
      });
    }

    // Notify marketing team + Ed Admin handoff point
    broadcast(req.scope.isGlobal ? 'global' : `campus-${campusId}`, 'admission_paid', { leadId: lead_id, amount, campusId });

    res.json({ success: true, payment: rows[0] });
  } catch (err) {
    return sendServerError(res, err);
  }
});

// ── CAMPAIGNS ────────────────────────────────────────────────
router.get('/campaigns', async (req, res) => {
  const { scope } = req;
  try {
    const { rows } = await db.query(
      `SELECT mc.*, c.name AS campus_name,
              ROUND(CASE WHEN mc.leads_generated > 0
                    THEN mc.spent / mc.leads_generated ELSE 0 END, 2) AS cost_per_lead,
              ROUND(CASE WHEN mc.conversions > 0
                    THEN mc.spent / mc.conversions ELSE 0 END, 2) AS cost_per_conversion
       FROM marketing_campaigns mc LEFT JOIN campuses c ON mc.campus_id = c.id
       ${scope.isGlobal ? '' : 'WHERE mc.campus_id = $1 OR mc.campus_id IS NULL'}
       ORDER BY mc.created_at DESC`,
      scope.isGlobal ? [] : [scope.campusId]
    );
    res.json(rows);
  } catch (err) {
    return sendServerError(res, err);
  }
});

router.post('/campaigns', requireRole(...MARKETING_ROLES), async (req, res) => {
  const {
    campus_id, name, type, description, start_date, end_date, budget,
    station_name, air_times, location_desc, platform, ad_account_id,
  } = req.body;
  const campusId = req.scope.isGlobal ? (campus_id || null) : req.scope.campusId;

  try {
    const { rows } = await db.query(
      `INSERT INTO marketing_campaigns
         (campus_id, name, type, description, start_date, end_date, budget,
          station_name, air_times, location_desc, platform, ad_account_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [campusId, name, type, description, start_date, end_date, budget || 0,
       station_name, air_times, location_desc, platform, ad_account_id, req.user.id]
    );
    res.json({ success: true, campaign: rows[0] });
  } catch (err) {
    return sendServerError(res, err);
  }
});

router.patch('/campaigns/:id', requireRole(...MARKETING_ROLES), async (req, res) => {
  const {
    name, status, spent, budget, description, end_date,
    type, campus_id, start_date, station_name, air_times, location_desc, platform,
  } = req.body;
  try {
    const campaign = await loadScopedRow(db, 'marketing_campaigns', req.params.id, req.scope);
    // Global campaigns (null campus) are editable by global heads only
    if (campaign === null) return res.status(404).json({ error: 'Not found.' });
    if (campaign === false) return res.status(403).json({ error: 'Outside your campus scope.' });
    if (!req.scope.isGlobal && campaign.campus_id == null)
      return res.status(403).json({ error: 'Campus staff cannot edit global campaigns.' });

    const nextCampusId = campus_id === undefined
      ? campaign.campus_id
      : (req.scope.isGlobal ? (campus_id || null) : req.scope.campusId);

    const { rows } = await db.query(
      `UPDATE marketing_campaigns SET
         name          = COALESCE($1, name),
         status        = COALESCE($2, status),
         spent         = COALESCE($3, spent),
         budget        = COALESCE($4, budget),
         description   = COALESCE($5, description),
         end_date      = COALESCE($6, end_date),
         type          = COALESCE($7, type),
         campus_id     = $8,
         start_date    = COALESCE($9, start_date),
         station_name  = COALESCE($10, station_name),
         air_times     = COALESCE($11, air_times),
         location_desc = COALESCE($12, location_desc),
         platform      = COALESCE($13, platform),
         updated_at    = NOW()
       WHERE id = $14 RETURNING *`,
      [name, status, spent, budget, description, end_date,
       type, nextCampusId, start_date, station_name, air_times, location_desc, platform,
       req.params.id]
    );
    res.json({ success: true, campaign: rows[0] });
  } catch (err) {
    return sendServerError(res, err);
  }
});

// ── SOCIAL ANALYTICS ─────────────────────────────────────────
router.get('/social', async (req, res) => {
  const { scope } = req;
  const { period = 'monthly', platform } = req.query;
  let from = new Date();
  if (period === 'weekly')  from.setDate(from.getDate() - 7);
  if (period === 'monthly') from.setMonth(from.getMonth() - 1);
  if (period === 'yearly')  from.setFullYear(from.getFullYear() - 1);
  const fromStr = from.toISOString().slice(0, 10);

  let params = [fromStr];
  let conds  = ['date >= $1'];
  if (!scope.isGlobal) { params.push(scope.campusId); conds.push(`(campus_id = $${params.length} OR campus_id IS NULL)`); }
  if (platform)        { params.push(platform);        conds.push(`platform = $${params.length}`); }

  try {
    const { rows } = await db.query(
      `SELECT platform, date, followers, reach, impressions, engagement_rate, posts_count, leads_from_platform
       FROM social_analytics WHERE ${conds.join(' AND ')} ORDER BY date DESC`,
      params
    );
    res.json(rows);
  } catch (err) {
    return sendServerError(res, err);
  }
});

router.post('/social', requireRole(...MARKETING_ROLES), async (req, res) => {
  const { campus_id, platform, date, followers, reach, impressions, engagement_rate, posts_count, leads_from_platform } = req.body;
  const campusId = req.scope.isGlobal ? campus_id : req.scope.campusId;

  try {
    const { rows } = await db.query(
      `INSERT INTO social_analytics (campus_id, platform, date, followers, reach, impressions, engagement_rate, posts_count, leads_from_platform, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'manual')
       ON CONFLICT (campus_id, platform, date) DO UPDATE SET
         followers=$4, reach=$5, impressions=$6, engagement_rate=$7,
         posts_count=$8, leads_from_platform=$9, source='manual'
       RETURNING *`,
      [campusId, platform, date, followers, reach, impressions, engagement_rate, posts_count, leads_from_platform]
    );
    res.json({ success: true, data: rows[0] });
  } catch (err) {
    return sendServerError(res, err);
  }
});

// ── SCHOOL EVENTS ─────────────────────────────────────────────
router.get('/events', async (req, res) => {
  const { scope } = req;
  try {
    const { rows } = await db.query(
      `SELECT * FROM school_events
       ${scope.isGlobal ? '' : 'WHERE campus_id = $1 OR campus_id IS NULL'}
       ORDER BY start_date`,
      scope.isGlobal ? [] : [scope.campusId]
    );
    res.json(rows);
  } catch (err) {
    return sendServerError(res, err);
  }
});

router.post('/events', requireRole(...MARKETING_ROLES), async (req, res) => {
  const { campus_id, title, description, event_type, start_date, end_date, start_time, location } = req.body;
  const campusId = req.scope.isGlobal ? campus_id : req.scope.campusId;

  try {
    const { rows } = await db.query(
      `INSERT INTO school_events (campus_id, title, description, event_type, start_date, end_date, start_time, location, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [campusId || null, title, description, event_type, start_date, end_date || null, start_time || null, location, req.user.id]
    );
    res.json({ success: true, event: rows[0] });
  } catch (err) {
    return sendServerError(res, err);
  }
});

router.patch('/events/:id', requireRole(...MARKETING_ROLES), async (req, res) => {
  const { title, description, event_type, start_date, end_date, location } = req.body;
  try {
    const event = await loadScopedRow(db, 'school_events', req.params.id, req.scope);
    if (event === null) return res.status(404).json({ error: 'Not found.' });
    if (event === false) return res.status(403).json({ error: 'Outside your campus scope.' });
    // Global events (null campus) only editable by global heads
    if (!req.scope.isGlobal && event.campus_id == null)
      return res.status(403).json({ error: 'Campus staff cannot edit global events.' });

    const { rows } = await db.query(
      `UPDATE school_events SET title=$1, description=$2, event_type=$3,
         start_date=$4, end_date=$5, location=$6, updated_at=NOW()
       WHERE id=$7 RETURNING *`,
      [title, description, event_type, start_date, end_date, location, req.params.id]
    );
    res.json({ success: true, event: rows[0] });
  } catch (err) {
    return sendServerError(res, err);
  }
});

// ── ANALYTICS (period-based) ─────────────────────────────────
router.get('/analytics', async (req, res) => {
  const { scope } = req;
  const { period = 'monthly' } = req.query;
  const p  = scope.isGlobal ? [] : [scope.campusId];
  const cw = scope.isGlobal ? '' : 'WHERE l.campus_id = $1';

  const interval = { daily: '1 day', weekly: '7 days', monthly: '30 days', yearly: '365 days' }[period] || '30 days';

  try {
    const [trend, conversionRates, topSources] = await Promise.all([
      db.query(
        `SELECT DATE_TRUNC('${period === 'yearly' ? 'month' : 'week'}', l.created_at) AS period,
                COUNT(*) AS leads,
                COUNT(*) FILTER (WHERE l.computed_stage = 'admission_paid') AS paid
         FROM marketing_leads l
         ${cw ? `${cw} AND` : 'WHERE'} l.created_at >= NOW() - INTERVAL '${interval}'
         GROUP BY 1 ORDER BY 1`,
        p
      ),
      db.query(
        `SELECT
           COUNT(*) AS total_leads,
           COUNT(*) FILTER (WHERE computed_stage = 'tour_booked')      AS tour_rate,
           COUNT(*) FILTER (WHERE computed_stage = 'interview_booked') AS interview_rate,
           COUNT(*) FILTER (WHERE computed_stage = 'form_filled')      AS form_rate,
           COUNT(*) FILTER (WHERE computed_stage = 'enrolled')         AS enrolled_rate,
           COUNT(*) FILTER (WHERE computed_stage = 'admission_paid')   AS paid_rate
         FROM marketing_leads l ${cw}`,
        p
      ),
      db.query(
        `SELECT source, COUNT(*) AS count,
                COUNT(*) FILTER (WHERE computed_stage = 'admission_paid') AS conversions
         FROM marketing_leads l ${cw} GROUP BY source ORDER BY count DESC`,
        p
      ),
    ]);

    res.json({ trend: trend.rows, conversion: conversionRates.rows[0], sources: topSources.rows });
  } catch (err) {
    return sendServerError(res, err);
  }
});

// ── WAITLIST ──────────────────────────────────────────────────
router.get('/waitlist', requireRole(...MARKETING_ROLES), async (req, res) => {
  const { scope } = req;
  try {
    const { rows } = await db.query(
      `SELECT w.*, l.parent_name, l.child_name, l.parent_phone, c.name AS campus_name
       FROM waitlist w JOIN marketing_leads l ON w.lead_id = l.id JOIN campuses c ON w.campus_id = c.id
       ${scope.isGlobal ? '' : 'WHERE w.campus_id = $1'} ORDER BY w.created_at`,
      scope.isGlobal ? [] : [scope.campusId]
    );
    res.json(rows);
  } catch (err) {
    return sendServerError(res, err);
  }
});

router.post('/waitlist', requireRole(...MARKETING_ROLES), async (req, res) => {
  const { lead_id, campus_id, class_name } = req.body;
  const campusId = req.scope.isGlobal ? campus_id : req.scope.campusId;
  try {
    const pos = (await db.query('SELECT COUNT(*)+1 AS pos FROM waitlist WHERE campus_id=$1 AND class_name=$2', [campusId, class_name])).rows[0].pos;
    const { rows } = await db.query(
      'INSERT INTO waitlist (lead_id, campus_id, class_name, position) VALUES ($1,$2,$3,$4) RETURNING *',
      [lead_id, campusId, class_name, pos]
    );
    res.json({ success: true, entry: rows[0] });
  } catch (err) {
    return sendServerError(res, err);
  }
});

// ── FOLLOW-UP TASKS ───────────────────────────────────────────
router.get('/tasks', requireRole(...MARKETING_ROLES), async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT ft.*, l.parent_name, l.child_name, l.computed_stage
       FROM follow_up_tasks ft JOIN marketing_leads l ON ft.lead_id = l.id
       WHERE ft.assigned_to = $1 AND ft.status = 'pending'
       ORDER BY ft.due_date`,
      [req.user.id]
    );
    res.json(rows);
  } catch (err) {
    return sendServerError(res, err);
  }
});

router.patch('/tasks/:id', requireRole(...MARKETING_ROLES), async (req, res) => {
  const { status } = req.body;
  try {
    const { rows } = await db.query(
      'UPDATE follow_up_tasks SET status=$1 WHERE id=$2 AND assigned_to=$3 RETURNING *',
      [status, req.params.id, req.user.id]
    );
    res.json({ success: true, task: rows[0] });
  } catch (err) {
    return sendServerError(res, err);
  }
});

module.exports = router;
