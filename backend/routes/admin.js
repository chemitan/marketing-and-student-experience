const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../db');
const { authenticateSession, requireRole, requirePasswordChanged, validateSilverleafEmail, sanitizeAdditionalRoles, DEFAULT_PASSWORD, MANAGED_ROLES, BCRYPT_COST } = require('../middleware/auth');
const { sendServerError, escapeHtml, loadScopedRow, forbiddenOrNotFound, assertCampusAccess } = require('../lib/safe');

router.use(authenticateSession);
router.use(requirePasswordChanged);

const GLOBAL_HEADS = ['global_marketing_head', 'global_student_exp_head'];

// ── CAMPUSES ────────────────────────────────────────────────
router.get('/campuses', async (req, res) => {
  try {
    const { rows } = await db.query('SELECT * FROM campuses ORDER BY name');
    res.json(rows);
  } catch (err) {
    return sendServerError(res, err);
  }
});

router.post('/campuses', requireRole(...GLOBAL_HEADS), async (req, res) => {
  const { name, code, location } = req.body;
  if (!name || !code) return res.status(400).json({ error: 'Name and code are required.' });
  try {
    const { rows } = await db.query(
      'INSERT INTO campuses (name, code, location) VALUES ($1, $2, $3) RETURNING *',
      [name, code.toUpperCase(), location]
    );
    res.json({ success: true, campus: rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Campus code already exists.' });
    return sendServerError(res, err);
  }
});

router.patch('/campuses/:id', requireRole(...GLOBAL_HEADS), async (req, res) => {
  const { name, location, is_active } = req.body;
  try {
    const { rows } = await db.query(
      `UPDATE campuses SET
         name      = COALESCE($1, name),
         location  = COALESCE($2, location),
         is_active = COALESCE($3, is_active)
       WHERE id = $4 RETURNING *`,
      [name, location, is_active, req.params.id]
    );
    res.json({ success: true, campus: rows[0] });
  } catch (err) {
    return sendServerError(res, err);
  }
});

// ── USERS ───────────────────────────────────────────────────
router.get('/users', requireRole(...GLOBAL_HEADS), async (req, res) => {
  try {
    const { scope } = req;
    const allowedRoles = MANAGED_ROLES[req.user.role];
    const conditions = [];
    const params = [];

    if (!scope.isGlobal) {
      params.push(scope.campusId);
      conditions.push(`u.campus_id = $${params.length}`);
    }
    if (allowedRoles) {
      params.push(allowedRoles);
      conditions.push(`u.role = ANY($${params.length})`);
    }

    const { rows } = await db.query(
      `SELECT u.id, u.name, u.email, u.role, u.campus_id, u.department,
              u.is_active, u.last_login, u.must_change_password, u.created_at,
              c.name AS campus_name
       FROM users u LEFT JOIN campuses c ON u.campus_id = c.id
       ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
       ORDER BY u.name`,
      params
    );
    res.json(rows);
  } catch (err) {
    return sendServerError(res, err);
  }
});

router.post('/users', requireRole(...GLOBAL_HEADS), async (req, res) => {
  const { name, email, role, campus_id, department, phone, additional_roles } = req.body;

  if (!validateSilverleafEmail(email))
    return res.status(400).json({ error: 'Email must be a @silverleaf.co.tz address.' });

  // Each global head can only create staff within their own department
  const allowedRoles = MANAGED_ROLES[req.user.role];
  if (allowedRoles && !allowedRoles.includes(role))
    return res.status(403).json({ error: 'You can only create staff within your own department.' });

  try {
    const hash = await bcrypt.hash(DEFAULT_PASSWORD, BCRYPT_COST);
    const additionalRolesArr = sanitizeAdditionalRoles(req.user.role, role, additional_roles);

    const { rows } = await db.query(
      `INSERT INTO users
         (name, email, password_hash, role, additional_roles, campus_id, department, phone, must_change_password)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE)
       RETURNING id, name, email, role, campus_id, department`,
      [name, email.toLowerCase(), hash, role, additionalRolesArr, campus_id || null, department, phone]
    );
    res.json({
      success: true,
      user: rows[0],
      message: 'User created. Share the configured temporary password with them out of band.',
    });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Email already registered.' });
    console.error('Create user error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

router.patch('/users/:id', requireRole(...GLOBAL_HEADS), async (req, res) => {
  const { name, role, campus_id, department, phone, is_active, additional_roles } = req.body;
  try {
    const allowedRoles = MANAGED_ROLES[req.user.role];
    if (allowedRoles) {
      const { rows: targetRows } = await db.query('SELECT role FROM users WHERE id = $1', [req.params.id]);
      if (!targetRows.length) return res.status(404).json({ error: 'User not found.' });
      if (!allowedRoles.includes(targetRows[0].role))
        return res.status(403).json({ error: 'You can only manage staff within your own department.' });
      if (role && !allowedRoles.includes(role))
        return res.status(403).json({ error: 'You can only assign roles within your own department.' });
    }

    const primaryForExtras = role || undefined;
    let additionalRolesArr;
    if (Array.isArray(additional_roles)) {
      const { rows: targetRows } = await db.query('SELECT role FROM users WHERE id = $1', [req.params.id]);
      const effectivePrimary = primaryForExtras || targetRows[0]?.role;
      additionalRolesArr = sanitizeAdditionalRoles(req.user.role, effectivePrimary, additional_roles);
    }

    const { rows } = await db.query(
      `UPDATE users SET
         name             = COALESCE($1, name),
         role             = COALESCE($2, role),
         campus_id        = COALESCE($3, campus_id),
         department       = COALESCE($4, department),
         phone            = COALESCE($5, phone),
         is_active        = COALESCE($6, is_active),
         additional_roles = COALESCE($7, additional_roles),
         updated_at       = NOW()
       WHERE id = $8
       RETURNING id, name, email, role, campus_id, department, is_active`,
      [name, role, campus_id || null, department, phone, is_active, additionalRolesArr, req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'User not found.' });
    res.json({ success: true, user: rows[0] });
  } catch (err) {
    console.error('Update user error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// ── REPORTS ENGINE ──────────────────────────────────────────
router.get('/reports', requireRole(...GLOBAL_HEADS), async (req, res) => {
  const { module, period = 'monthly', campus_id, from, to, format = 'json' } = req.query;
  const { scope } = req;

  const campusFilter = scope.isGlobal
    ? (campus_id ? parseInt(campus_id) : null)
    : scope.campusId;

  const dateFilter = from && to
    ? { from, to }
    : getPeriodDates(period);

  try {
    let data = {};

    if (module === 'marketing') {
      data = await getMarketingReport(campusFilter, dateFilter);
    } else if (module === 'se') {
      data = await getSEReport(campusFilter, dateFilter);
    } else if (module === 'dispensary') {
      data = await getDispensaryReport(campusFilter, dateFilter);
    } else {
      // All modules
      const [mkt, se, disp] = await Promise.all([
        getMarketingReport(campusFilter, dateFilter),
        getSEReport(campusFilter, dateFilter),
        getDispensaryReport(campusFilter, dateFilter),
      ]);
      data = { marketing: mkt, se, dispensary: disp };
    }

    if (format === 'json') {
      res.json({ period, dateFilter, campus_id: campusFilter, data });
    } else {
      // Trigger PDF/Excel generation (handled client-side for now)
      res.json({ period, dateFilter, campus_id: campusFilter, data, format });
    }
  } catch (err) {
    return sendServerError(res, err);
  }
});

function getPeriodDates(period) {
  const now = new Date();
  let from, to = now.toISOString().slice(0, 10);
  switch (period) {
    case 'daily':   from = to; break;
    case 'weekly':  from = new Date(now - 7  * 86400000).toISOString().slice(0, 10); break;
    case 'monthly': from = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10); break;
    case 'yearly':  from = new Date(now.getFullYear(), 0, 1).toISOString().slice(0, 10); break;
    default:        from = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);
  }
  return { from, to };
}

async function getMarketingReport(campusId, { from, to }) {
  const p = campusId ? [campusId, from, to] : [from, to];
  const cw = campusId ? 'AND campus_id = $1' : '';
  const off = campusId ? 1 : 0;

  const [funnel, sources, campaigns] = await Promise.all([
    db.query(
      `SELECT computed_stage, COUNT(*) FROM marketing_leads
       WHERE created_at BETWEEN $${off+1} AND $${off+2} ${cw} GROUP BY computed_stage`,
      p
    ),
    db.query(
      `SELECT source, COUNT(*) FROM marketing_leads
       WHERE created_at BETWEEN $${off+1} AND $${off+2} ${cw} GROUP BY source`,
      p
    ),
    db.query(
      `SELECT name, type, budget, spent, leads_generated, conversions
       FROM marketing_campaigns WHERE status != 'draft' ${campusId ? 'AND (campus_id = $1 OR campus_id IS NULL)' : ''}`,
      campusId ? [campusId] : []
    ),
  ]);
  return { funnel: funnel.rows, sources: sources.rows, campaigns: campaigns.rows };
}

async function getSEReport(campusId, { from, to }) {
  const p = campusId ? [campusId, from, to] : [from, to];
  const cw = campusId ? 'AND campus_id = $1' : '';
  const off = campusId ? 1 : 0;

  const [incidents, walkthroughs, behaviours] = await Promise.all([
    db.query(
      `SELECT severity, incident_location, status, COUNT(*) FROM student_incidents
       WHERE created_at BETWEEN $${off+1} AND $${off+2} ${cw} GROUP BY severity, incident_location, status`,
      p
    ),
    db.query(
      `SELECT swf.risk_level, swf.area, swf.status, COUNT(*) FROM walkthrough_area_findings swf
       JOIN safety_walkthroughs sw ON sw.id = swf.walkthrough_id
       WHERE sw.walkthrough_date BETWEEN $${off+1} AND $${off+2} ${campusId ? 'AND sw.campus_id = $1' : ''}
       GROUP BY swf.risk_level, swf.area, swf.status`,
      p
    ),
    db.query(
      `SELECT intervention, frequency, COUNT(*) FROM behavioural_walkthroughs
       WHERE created_at BETWEEN $${off+1} AND $${off+2} ${cw} GROUP BY intervention, frequency`,
      p
    ),
  ]);
  return { incidents: incidents.rows, walkthroughs: walkthroughs.rows, behaviours: behaviours.rows };
}

async function getDispensaryReport(campusId, { from, to }) {
  const p = campusId ? [campusId, from, to] : [from, to];
  const cw = campusId ? 'AND campus_id = $1' : '';
  const off = campusId ? 1 : 0;

  const [visits, drugs, referrals] = await Promise.all([
    db.query(
      `SELECT visit_type, is_emergency, COUNT(*) FROM dispensary_visits
       WHERE visit_date BETWEEN $${off+1} AND $${off+2} ${cw} GROUP BY visit_type, is_emergency`,
      p
    ),
    db.query(
      `SELECT di.drug_name, SUM(dd.quantity_given) AS total_dispensed
       FROM drug_dispensed dd JOIN dispensary_visits dv ON dd.visit_id = dv.id
       JOIN drug_inventory di ON dd.drug_id = di.id
       WHERE dv.visit_date BETWEEN $${off+1} AND $${off+2} ${campusId ? 'AND dv.campus_id = $1' : ''}
       GROUP BY di.drug_name ORDER BY total_dispensed DESC LIMIT 10`,
      p
    ),
    db.query(
      `SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status='returned') AS returned
       FROM student_referrals
       WHERE referral_date BETWEEN $${off+1} AND $${off+2} ${cw}`,
      p
    ),
  ]);
  return { visits: visits.rows, topDrugs: drugs.rows, referrals: referrals.rows[0] };
}

module.exports = router;
