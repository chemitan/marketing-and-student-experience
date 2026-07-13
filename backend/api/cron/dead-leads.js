// Vercel Cron target — was previously an in-process node-cron job in server.js.
// Nightly: mark interested leads dormant 90+ days as dead_lead, despite follow-up
// interventions from the stale-leads job. Sticky — the update_lead_stage() trigger
// guard won't clobber it if some later action touches an unrelated milestone table.
const db = require('../../db');

module.exports = async (req, res) => {
  if (req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'Unauthorized.' });
  }

  try {
    const { rows } = await db.query(`
      UPDATE marketing_leads
      SET computed_stage = 'dead_lead', updated_at = NOW()
      WHERE is_archived = FALSE
        AND computed_stage = 'interested_lead'
        AND updated_at < NOW() - INTERVAL '90 days'
      RETURNING id
    `);
    res.json({ success: true, markedDead: rows.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
