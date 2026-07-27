// Vercel Cron target — daily pull of the previous day's Buffer post
// activity (reach, engagement, follower counts) into social_analytics.
const { syncBufferAnalytics } = require('../../lib/buffer');

module.exports = async (req, res) => {
  if (req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'Unauthorized.' });
  }

  try {
    const result = await syncBufferAnalytics();
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
