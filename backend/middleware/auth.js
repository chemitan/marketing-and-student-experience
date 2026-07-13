const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const express = require('express');
const db = require('../db');

if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET environment variable is required.');
if (!process.env.DEFAULT_PASSWORD) throw new Error('DEFAULT_PASSWORD environment variable is required.');

const JWT_SECRET  = process.env.JWT_SECRET;
const JWT_EXPIRES = process.env.JWT_EXPIRES || '12h';
const DEFAULT_PASSWORD = process.env.DEFAULT_PASSWORD;
const DOMAIN = '@silverleaf.co.tz';
// bcryptjs (pure JS, required for Vercel's serverless runtime) is much slower than
// native bcrypt per cost increment — 10 keeps hashing solidly secure while cutting
// login latency roughly 4x versus 12. Existing hashes keep verifying regardless of
// which cost created them, since bcrypt embeds it in the hash string itself.
const BCRYPT_COST = 10;

// Roles each global department head is allowed to create/edit/reset.
// global_student_exp_head covers both Student Experience and Dispensary staff.
const MANAGED_ROLES = {
  global_marketing_head:   ['campus_marketing_head'],
  global_student_exp_head: ['campus_student_exp_head', 'nurse'],
};

// ── Domain validator ────────────────────────────────────────
function validateSilverleafEmail(email) {
  if (!email) return false;
  return email.toLowerCase().endsWith(DOMAIN);
}

// ── JWT middleware ───────────────────────────────────────────
function authenticateSession(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer '))
    return res.status(401).json({ error: 'No token provided.' });

  const token = header.slice(7);
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    req.scope = {
      isGlobal: !decoded.campusId,
      campusId: decoded.campusId || null,
    };
    next();
  } catch {
    return res.status(401).json({ error: 'Token invalid or expired.' });
  }
}

// ── Role guard factory ──────────────────────────────────────
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' });
    const userRoles = [req.user.role, ...(req.user.additionalRoles || [])];
    if (roles.some(r => userRoles.includes(r))) return next();
    return res.status(403).json({ error: 'Insufficient permissions.' });
  };
}

// ── Auth router ─────────────────────────────────────────────
const authRouter = express.Router();

authRouter.post('/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password)
    return res.status(400).json({ error: 'Email and password are required.' });

  if (!validateSilverleafEmail(email))
    return res.status(400).json({ error: `Only @silverleaf.co.tz email addresses are permitted.` });

  try {
    const result = await db.query(
      `SELECT u.*, c.name AS campus_name
       FROM users u LEFT JOIN campuses c ON u.campus_id = c.id
       WHERE LOWER(u.email) = LOWER($1) AND u.is_active = TRUE`,
      [email]
    );
    if (!result.rows.length)
      return res.status(401).json({ error: 'Invalid email or password.' });

    const user = result.rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid)
      return res.status(401).json({ error: 'Invalid email or password.' });

    // Not on the response's critical path — last_login is an audit field, not
    // something the client needs before proceeding. Fire-and-forget instead of
    // adding a full extra DB round trip to every login.
    db.query('UPDATE users SET last_login = NOW() WHERE id = $1', [user.id])
      .catch(err => console.error('last_login update failed:', err.message));

    const token = jwt.sign(
      {
        id:              user.id,
        name:            user.name,
        email:           user.email,
        role:            user.role,
        additionalRoles: user.additional_roles || [],
        campusId:        user.campus_id,
        campusName:      user.campus_name,
        department:      user.department,
      },
      JWT_SECRET,
      { expiresIn: JWT_EXPIRES }
    );

    res.json({
      token,
      mustChangePassword: user.must_change_password,
      user: {
        id:          user.id,
        name:        user.name,
        email:       user.email,
        role:        user.role,
        campusId:    user.campus_id,
        campusName:  user.campus_name,
        department:  user.department,
        avatarUrl:   user.avatar_url,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Change own password
authRouter.patch('/change-password', authenticateSession, async (req, res) => {
  const { current_password, new_password } = req.body;
  if (!new_password || new_password.length < 8)
    return res.status(400).json({ error: 'New password must be at least 8 characters.' });

  try {
    const { rows } = await db.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    const valid = await bcrypt.compare(current_password, rows[0].password_hash);
    if (!valid) return res.status(401).json({ error: 'Current password is incorrect.' });

    const hash = await bcrypt.hash(new_password, BCRYPT_COST);
    await db.query(
      'UPDATE users SET password_hash = $1, must_change_password = FALSE, updated_at = NOW() WHERE id = $2',
      [hash, req.user.id]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Change own email
authRouter.patch('/change-email', authenticateSession, async (req, res) => {
  const { new_email, password } = req.body;
  if (!validateSilverleafEmail(new_email))
    return res.status(400).json({ error: `Email must end with ${DOMAIN}` });

  try {
    const { rows } = await db.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    const valid = await bcrypt.compare(password, rows[0].password_hash);
    if (!valid) return res.status(401).json({ error: 'Password incorrect.' });

    await db.query(
      'UPDATE users SET email = $1, updated_at = NOW() WHERE id = $2',
      [new_email.toLowerCase(), req.user.id]
    );
    res.json({ success: true });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Email already in use.' });
    res.status(500).json({ error: err.message });
  }
});

// Admin: reset a user in their own department to default password
authRouter.patch('/reset-password/:userId',
  authenticateSession,
  requireRole('global_marketing_head', 'global_student_exp_head'),
  async (req, res) => {
    try {
      const { rows: targetRows } = await db.query('SELECT id, role FROM users WHERE id = $1', [req.params.userId]);
      if (!targetRows.length) return res.status(404).json({ error: 'User not found.' });

      const allowedRoles = MANAGED_ROLES[req.user.role] || [];
      if (!allowedRoles.includes(targetRows[0].role))
        return res.status(403).json({ error: 'You can only reset passwords for staff in your own department.' });

      const hash = await bcrypt.hash(DEFAULT_PASSWORD, BCRYPT_COST);
      const { rows } = await db.query(
        'UPDATE users SET password_hash = $1, must_change_password = TRUE, updated_at = NOW() WHERE id = $2 RETURNING id, name',
        [hash, req.params.userId]
      );
      res.json({ success: true, user: rows[0], defaultPassword: DEFAULT_PASSWORD });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

module.exports = { authRouter, authenticateSession, requireRole, validateSilverleafEmail, DEFAULT_PASSWORD, MANAGED_ROLES, BCRYPT_COST };
