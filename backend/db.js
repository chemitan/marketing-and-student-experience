const { Pool } = require('pg');

// On Vercel, each serverless invocation can spin up its own pool — a high `max` here
// multiplied across many concurrent invocations will exhaust Postgres's connection
// limit fast. Point DATABASE_URL at Supabase's transaction-mode pooler (port 6543,
// not the direct connection) and keep this pool small; the pooler absorbs the real
// concurrency upstream. Locally (Docker Postgres, one long-running process) a small
// max is still fine since there's only ever one pool.
const connectionString = process.env.DATABASE_URL || '';
const needsSsl =
  process.env.NODE_ENV === 'production' ||
  /supabase\.co|pooler\.supabase/i.test(connectionString);

const pool = new Pool({
  connectionString,
  ssl: needsSsl ? { rejectUnauthorized: false } : false,
  max: process.env.NODE_ENV === 'production' ? 3 : 20,
  idleTimeoutMillis: 30000,
  // Plain latency/jitter on a long-haul link (e.g. eu-central-1 pooler) can be enough
  // to time out a connection attempt that would've succeeded a moment later.
  connectionTimeoutMillis: 10000,
  // TCP keepalive so idle connections get probed instead of silently dying on a
  // NAT/firewall along the path — the ECONNRESET / "Connection terminated" errors
  // handled by query()'s retry below are usually this, not the DB actually restarting.
  keepAlive: true,
  keepAliveInitialDelayMillis: 10000,
});

pool.on('error', (err) => {
  console.error('Unexpected DB client error:', err);
});

// The Supabase pooler occasionally drops an idle connection from under us
// (ECONNRESET / "Connection terminated unexpectedly") — a network blip, not
// a bad query. One retry on a fresh connection clears it without surfacing
// a 500 to the user for something that isn't actually an error.
const RETRYABLE_CONNECTION_ERROR = /ECONNRESET|Connection terminated/i;

async function query(text, params, _retried = false) {
  try {
    return await pool.query(text, params);
  } catch (err) {
    if (!_retried && RETRYABLE_CONNECTION_ERROR.test(err.message)) {
      // Brief pause before the retry — an immediate re-attempt on the same
      // congested path tends to fail the same way it just did.
      await new Promise(r => setTimeout(r, 300));
      return query(text, params, true);
    }
    throw err;
  }
}

module.exports = {
  query,
  getClient: () => pool.connect(),
};
