// Vercel Cron target — was previously an in-process node-cron job in server.js.
// Nightly: expiry alerts — flag drugs expiring within 30 days
const db = require('../../db');

module.exports = async (req, res) => {
  if (req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'Unauthorized.' });
  }

  try {
    const { rows } = await db.query(`
      SELECT di.id, di.drug_name, di.expiry_date, di.campus_id, c.name AS campus_name
      FROM drug_inventory di JOIN campuses c ON di.campus_id = c.id
      WHERE di.expiry_date <= CURRENT_DATE + INTERVAL '30 days'
        AND di.expiry_date > CURRENT_DATE AND di.quantity > 0
    `);
    let notified = 0;
    for (const drug of rows) {
      const nurses = (await db.query(
        `SELECT email, name FROM users WHERE role = 'nurse' AND campus_id = $1 AND is_active = TRUE`,
        [drug.campus_id]
      )).rows;
      for (const nurse of nurses) {
        console.log(`⚠️  Expiry alert: ${drug.drug_name} expires ${drug.expiry_date} — notified ${nurse.name}`);
        notified++;
      }
    }
    res.json({ success: true, drugsExpiring: rows.length, notificationsLogged: notified });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
