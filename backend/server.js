require('dotenv').config();
const express     = require('express');
const http        = require('http');
const { Server }  = require('socket.io');
const cors        = require('cors');
const helmet      = require('helmet');
const compression = require('compression');
const morgan      = require('morgan');
const path        = require('path');
const fs          = require('fs');
const cron        = require('node-cron');

const { authRouter }    = require('./middleware/auth');
const { sendEmail, sendSMS, sendWhatsApp } = require('./middleware/notifications');
const adminRoutes        = require('./routes/admin');
const marketingRoutes    = require('./routes/marketing');
const seRoutes           = require('./routes/studentExperience');
const dispensaryRoutes   = require('./routes/dispensary');
const db                 = require('./db');

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, {
  cors: { origin: process.env.FRONTEND_URL || '*', methods: ['GET','POST','PATCH','DELETE'] },
});

// ── MIDDLEWARE ────────────────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false }));
app.use(compression());
app.use(morgan('dev'));
app.use(cors({
  origin: process.env.FRONTEND_URL || '*',
  methods: ['GET','POST','PUT','PATCH','DELETE','OPTIONS'],
  allowedHeaders: ['Content-Type','Authorization'],
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Static uploads
const uploadDir = process.env.UPLOAD_DIR || './uploads';
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
app.use('/uploads', express.static(path.resolve(uploadDir)));

// Attach io to every request
app.use((req, res, next) => { req.io = io; next(); });

// ── SOCKET.IO ─────────────────────────────────────────────────
io.on('connection', (socket) => {
  console.log('🔌 Client connected:', socket.id);

  socket.on('join-user',    userId    => socket.join(`user-${userId}`));
  socket.on('join-campus',  campusId  => socket.join(`campus-${campusId}`));
  socket.on('join-global',  ()        => socket.join('global'));

  // Transport GPS
  socket.on('driver-location', data => {
    io.to(`campus-${data.campusId}`).emit('driver-location-update', data);
    io.to('global').emit('driver-location-update', data);
  });

  socket.on('disconnect', () => console.log('🔌 Disconnected:', socket.id));
});

// ── ROUTES ────────────────────────────────────────────────────
app.get('/api/health', (req, res) => res.json({ status: 'online', timestamp: new Date() }));

// Public route — parent application form
// (req.url must be rewritten to '/apply' — mounting a Router via app.post(exactPath, ...)
// does not strip/rewrite the path the way app.use(prefix, ...) does, so without this the
// router's internal '/apply' route never matches and every request falls through to
// router.use(authenticateSession), rejecting the public form with "No token provided.")
app.post('/api/apply', (req, res, next) => { req.io = io; req.url = '/apply'; next(); }, marketingRoutes);

app.use('/api/auth',        authRouter);
app.use('/api/admin',       adminRoutes);
app.use('/api/marketing',   marketingRoutes);
app.use('/api/se',          seRoutes);
app.use('/api/dispensary',  dispensaryRoutes);

// Puffer webhook (public, no auth)
app.post('/api/webhooks/puffer', async (req, res) => {
  try {
    const payload = Array.isArray(req.body) ? req.body : [req.body];
    for (const item of payload) {
      const { platform, date, followers, reach, impressions, engagement_rate, posts_count, campus_id } = item;
      if (!platform || !date) continue;
      await db.query(
        `INSERT INTO social_analytics (campus_id, platform, date, followers, reach, impressions, engagement_rate, posts_count, source, raw_payload)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'puffer',$9)
         ON CONFLICT (campus_id, platform, date) DO UPDATE SET
           followers=$4, reach=$5, impressions=$6, engagement_rate=$7, posts_count=$8,
           source='puffer', raw_payload=$9`,
        [campus_id || null, platform, date, followers||0, reach||0, impressions||0, engagement_rate||0, posts_count||0, JSON.stringify(item)]
      );
    }
    io.to('global').emit('social-updated', { source: 'puffer' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Ed Admin webhook — fired when the parent submits the online admission
// application (silverleafacademy.ed-space.net/onlineapplication.cfm?ref=<lead_id>).
// Idempotent: a lead only ever gets one admission_applications row from this path.
app.post('/api/webhooks/edadmin/application-submitted', async (req, res) => {
  try {
    const { lead_id, edadmin_ref } = req.body;
    if (!lead_id) return res.status(400).json({ error: 'lead_id is required.' });

    const { rows: existing } = await db.query('SELECT id FROM admission_applications WHERE lead_id = $1', [lead_id]);
    if (existing.length) {
      if (edadmin_ref) await db.query('UPDATE admission_applications SET edadmin_ref = $1 WHERE lead_id = $2', [edadmin_ref, lead_id]);
      return res.json({ success: true, alreadyRecorded: true });
    }

    const { rows: leadRows } = await db.query('SELECT id, campus_id FROM marketing_leads WHERE id = $1', [lead_id]);
    if (!leadRows.length) return res.status(404).json({ error: 'Lead not found.' });
    const lead = leadRows[0];

    // Fires trg_application_stage → moves the lead to 'form_filled' (Register).
    await db.query(
      `INSERT INTO admission_applications (lead_id, campus_id, edadmin_ref, submitted_at)
       VALUES ($1, $2, $3, NOW())`,
      [lead.id, lead.campus_id, edadmin_ref || null]
    );

    const { rows: scoreRows } = await db.query('SELECT compute_lead_score($1) AS score', [lead.id]);
    await db.query('UPDATE marketing_leads SET lead_score = $1 WHERE id = $2', [scoreRows[0].score, lead.id]);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Ed Admin handoff webhook
// Guarded so it only advances a lead that's exactly at 'form_filled' — if staff already
// used the manual "Mark as Enrolled" fallback, or the lead has since paid/declined/lapsed,
// this just backfills edadmin_ref for reconciliation instead of overwriting the stage.
app.post('/api/webhooks/edadmin/enrolment-confirmed', async (req, res) => {
  try {
    const { lead_id, edadmin_student_id, enrolment_date } = req.body;
    if (lead_id) {
      const { rows } = await db.query('SELECT computed_stage FROM marketing_leads WHERE id = $1', [lead_id]);
      if (rows.length && rows[0].computed_stage === 'form_filled') {
        await db.query(
          `UPDATE marketing_leads SET computed_stage = 'enrolled', updated_at = NOW() WHERE id = $1`,
          [lead_id]
        );
        await db.query(
          `UPDATE admission_applications
             SET edadmin_ref = $1, enrolment_source = 'edadmin', enrolled_at = COALESCE($2::timestamptz, NOW())
           WHERE lead_id = $3`,
          [edadmin_student_id, enrolment_date || null, lead_id]
        );

        const { rows: leadRows } = await db.query(
          'SELECT parent_name, child_name, parent_phone, parent_email, whatsapp_number FROM marketing_leads WHERE id = $1',
          [lead_id]
        );
        const lead = leadRows[0];
        if (lead) {
          const message = `Dear ${lead.parent_name}, congratulations! ${lead.child_name || 'Your child'} has been offered a place at Silverleaf Academy. Please complete the admission payment to secure the place, then send us your payment receipt so our admissions team can confirm it and finalize the enrolment.`;
          if (lead.whatsapp_number) sendWhatsApp({ phone: lead.whatsapp_number, message });
          else if (lead.parent_phone) sendSMS({ phone: lead.parent_phone, message });
          if (lead.parent_email) {
            sendEmail({ to: lead.parent_email, subject: 'Congratulations — Admission Offer from Silverleaf Academy', html: `<p>${message}</p>` });
          }
        }
      } else if (rows.length) {
        await db.query(
          `UPDATE admission_applications SET edadmin_ref = $1 WHERE lead_id = $2`,
          [edadmin_student_id, lead_id]
        );
      }
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Ed Admin finance webhook — fired when Ed Admin's finance module marks the
// admission payment as received. Coexists with the manual "Record Payment"
// action in the UI (marketing.js POST /payments); whichever fires first wins,
// the other is a no-op via the idempotency check below.
app.post('/api/webhooks/edadmin/payment-confirmed', async (req, res) => {
  try {
    const { lead_id, amount, currency, payment_method, reference_number, paid_at, edadmin_ref } = req.body;
    if (!lead_id || !amount) return res.status(400).json({ error: 'lead_id and amount are required.' });

    const { rows: existingPay } = await db.query('SELECT id FROM admission_payments WHERE lead_id = $1', [lead_id]);
    if (existingPay.length) return res.json({ success: true, alreadyRecorded: true });

    const { rows: leadRows } = await db.query(
      'SELECT campus_id, campaign_id, parent_name, parent_phone, parent_email, whatsapp_number, child_name FROM marketing_leads WHERE id = $1',
      [lead_id]
    );
    if (!leadRows.length) return res.status(404).json({ error: 'Lead not found.' });
    const lead = leadRows[0];

    // Fires trg_payment_stage → moves the lead to 'admission_paid'.
    await db.query(
      `INSERT INTO admission_payments (lead_id, campus_id, amount, currency, payment_method, reference_number, paid_at, notes, edadmin_ref)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [lead_id, lead.campus_id, amount, currency || 'TZS', payment_method || 'edadmin', reference_number || null,
       paid_at || new Date(), 'Recorded automatically via Ed Admin finance confirmation.', edadmin_ref || null]
    );

    const { rows: scoreRows } = await db.query('SELECT compute_lead_score($1) AS score', [lead_id]);
    await db.query('UPDATE marketing_leads SET lead_score = $1 WHERE id = $2', [scoreRows[0].score, lead_id]);
    if (lead.campaign_id) {
      await db.query('UPDATE marketing_campaigns SET conversions = conversions + 1 WHERE id = $1', [lead.campaign_id]);
    }

    const receiptMsg = `Dear ${lead.parent_name}, we've received your admission payment of ${currency || 'TZS'} ${amount} for ${lead.child_name || 'your child'}${reference_number ? ` (ref: ${reference_number})` : ''}. Welcome to the Silverleaf Academy family! Our admissions team will be in touch with onboarding details.`;
    if (lead.whatsapp_number) sendWhatsApp({ phone: lead.whatsapp_number, message: receiptMsg });
    else if (lead.parent_phone) sendSMS({ phone: lead.parent_phone, message: receiptMsg });
    if (lead.parent_email) {
      sendEmail({ to: lead.parent_email, subject: 'Payment Received — Welcome to Silverleaf Academy', html: `<p>${receiptMsg}</p>` });
    }

    io.to(lead.campus_id ? `campus-${lead.campus_id}` : 'global').emit('admission_paid', { leadId: lead_id, amount, campusId: lead.campus_id });

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── CRON JOBS ─────────────────────────────────────────────────
// Nightly: auto-create follow-up tasks for stale leads (> 7 days no movement)
cron.schedule('0 7 * * *', async () => {
  console.log('🕖 Running nightly follow-up task generator...');
  try {
    const { rows: staleLeads } = await db.query(`
      SELECT l.id, l.assigned_to, l.computed_stage
      FROM marketing_leads l
      WHERE l.is_archived = FALSE
        AND l.computed_stage NOT IN ('admission_paid','declined','lapsed','enrolled','dead_lead')
        AND l.updated_at < NOW() - INTERVAL '7 days'
        AND NOT EXISTS (
          SELECT 1 FROM follow_up_tasks ft
          WHERE ft.lead_id = l.id AND ft.status = 'pending' AND ft.due_date >= CURRENT_DATE
        )
    `);
    for (const lead of staleLeads) {
      await db.query(
        `INSERT INTO follow_up_tasks (lead_id, assigned_to, due_date, notes, auto_created)
         VALUES ($1, $2, CURRENT_DATE + 2, 'Auto-generated: lead has not progressed in 7+ days.', TRUE)`,
        [lead.id, lead.assigned_to]
      );
    }
    console.log(`✅ Created ${staleLeads.length} follow-up tasks.`);
  } catch (err) {
    console.error('Cron error:', err.message);
  }
});

// Nightly: mark interested leads dormant 90+ days as dead_lead, despite follow-up
// interventions from the job above. Sticky — the update_lead_stage() trigger guard
// won't clobber it if some later action touches an unrelated milestone table.
cron.schedule('0 7 * * *', async () => {
  console.log('💀 Checking for dead leads (dormant 90+ days)...');
  try {
    const { rows } = await db.query(`
      UPDATE marketing_leads
      SET computed_stage = 'dead_lead', updated_at = NOW()
      WHERE is_archived = FALSE
        AND computed_stage = 'interested_lead'
        AND updated_at < NOW() - INTERVAL '90 days'
      RETURNING id
    `);
    console.log(`✅ Marked ${rows.length} lead(s) as dead.`);
  } catch (err) {
    console.error('Dead-lead cron error:', err.message);
  }
});

// Nightly: expiry alerts — flag drugs expiring within 30 days
cron.schedule('0 6 * * *', async () => {
  console.log('💊 Checking drug expiry...');
  try {
    const { rows } = await db.query(`
      SELECT di.id, di.drug_name, di.expiry_date, di.campus_id, c.name AS campus_name
      FROM drug_inventory di JOIN campuses c ON di.campus_id = c.id
      WHERE di.expiry_date <= CURRENT_DATE + INTERVAL '30 days'
        AND di.expiry_date > CURRENT_DATE AND di.quantity > 0
    `);
    for (const drug of rows) {
      const nurses = (await db.query(
        `SELECT email, name FROM users WHERE role = 'nurse' AND campus_id = $1 AND is_active = TRUE`,
        [drug.campus_id]
      )).rows;
      for (const nurse of nurses) {
        console.log(`⚠️  Expiry alert: ${drug.drug_name} expires ${drug.expiry_date} — notified ${nurse.name}`);
      }
    }
  } catch (err) {
    console.error('Expiry cron error:', err.message);
  }
});

// Daily: admission-form reminder sequence (day 3, day 7 after the initial nudge)
const FORM_REMINDER_OFFSETS_DAYS = [3, 7];
const FORM_REMINDER_STOP_STAGES  = ['form_filled', 'enrolled', 'admission_paid', 'declined', 'lapsed', 'dead_lead'];

cron.schedule('0 8 * * *', async () => {
  console.log('📝 Running admission form reminder sequence...');
  try {
    const { rows } = await db.query(`
      SELECT r.id, r.lead_id, r.step, r.started_at,
             l.parent_name, l.child_name, l.parent_phone, l.parent_email,
             l.whatsapp_number, l.computed_stage
      FROM lead_form_reminders r
      JOIN marketing_leads l ON l.id = r.lead_id
      WHERE r.stopped = FALSE
    `);

    let sent = 0;
    for (const r of rows) {
      if (FORM_REMINDER_STOP_STAGES.includes(r.computed_stage)) {
        await db.query('UPDATE lead_form_reminders SET stopped = TRUE, stopped_reason = $1, updated_at = NOW() WHERE id = $2', [r.computed_stage, r.id]);
        continue;
      }
      if (r.step >= FORM_REMINDER_OFFSETS_DAYS.length) {
        await db.query('UPDATE lead_form_reminders SET stopped = TRUE, stopped_reason = $1, updated_at = NOW() WHERE id = $2', ['max_reminders', r.id]);
        continue;
      }

      const dueAt = new Date(new Date(r.started_at).getTime() + FORM_REMINDER_OFFSETS_DAYS[r.step] * 86400000);
      if (dueAt > new Date()) continue;

      const message = `Dear ${r.parent_name}, a friendly reminder to complete ${r.child_name || 'your child'}'s admission form for Silverleaf Academy so we can secure their place. Reply here or call our admissions office if you need any help. Thank you!`;

      if (r.whatsapp_number) sendWhatsApp({ phone: r.whatsapp_number, message });
      else if (r.parent_phone) sendSMS({ phone: r.parent_phone, message });
      if (r.parent_email) {
        sendEmail({ to: r.parent_email, subject: 'Reminder — Complete Your Admission Form', html: `<p>${message}</p>` });
      }

      await db.query('UPDATE lead_form_reminders SET step = step + 1, updated_at = NOW() WHERE id = $1', [r.id]);
      sent++;
    }
    console.log(`✅ Form reminders: ${sent} sent, ${rows.length} active sequences checked.`);
  } catch (err) {
    console.error('Form reminder cron error:', err.message);
  }
});

// ── ERROR HANDLER ─────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error.' });
});

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`🚀 Silverleaf Academy API — port ${PORT}`);
  console.log(`📡 WebSocket active`);
  console.log(`⏰ Cron jobs scheduled`);
});

module.exports = { app, io };
