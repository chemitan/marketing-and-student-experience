// Real-time broadcast helper — replaces the old Socket.IO `io.to(room).emit(event, payload)`
// pattern. Serverless functions can't hold a persistent socket server, so instead of
// maintaining a WebSocket connection ourselves, we send a single HTTP call to Supabase's
// Realtime broadcast-over-REST endpoint; any client subscribed to that topic receives it.
//
// Topic names are unchanged from the old Socket.IO room scheme: `campus-${id}`, `global`,
// `user-${id}` — so the frontend's channel names match this 1:1.
const { createClient } = require('@supabase/supabase-js');

if (!process.env.SUPABASE_URL) throw new Error('SUPABASE_URL environment variable is required.');
if (!process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('SUPABASE_SERVICE_ROLE_KEY environment variable is required.');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function broadcast(topic, event, payload) {
  try {
    const channel = supabase.channel(topic);
    await channel.send({ type: 'broadcast', event, payload });
    await supabase.removeChannel(channel);
  } catch (err) {
    console.error(`Realtime broadcast failed (topic=${topic}, event=${event}):`, err.message);
  }
}

module.exports = { broadcast, supabase };
