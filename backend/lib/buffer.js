// Buffer API client — pulls the previous day's post performance (reach,
// impressions, engagement rate, reactions, comments, shares, clicks) for
// every connected social channel and upserts it into social_analytics
// (source='buffer').
//
// Buffer's current public API is GraphQL at a bare POST https://api.buffer.com
// (no /graphql suffix), auth via `Authorization: Bearer <token>`. Confirmed
// live against Silverleaf's own account/token — org id, channel ids, and the
// exact shape of aggregatedPostMetrics below are all real responses, not
// guessed from docs:
//   - channels(input: { organizationId }) -> [{ id, service, displayName, isDisconnected, ... }]
//   - aggregatedPostMetrics(input: { organizationId, startDateTime, endDateTime, channelIds })
//       -> { metrics: [{ type, name, description, value, unit }], metricsUpdatedAt }
//     `metrics` is a flat list keyed by `type` (postCount, reactions, comments,
//     shares, clicks, impressions, reach, engagementRate) — which ones show up
//     depends on what the connected channels' platforms support, so this reads
//     whatever's present rather than assuming a fixed set.
//
// IMPORTANT — Buffer's schema has no follower/subscriber count field anywhere
// (confirmed via introspection on Channel and every per-platform metadata
// type). `followers` can't be populated from this integration; whatever was
// last recorded (manually, presumably) is left untouched.
const axios = require('axios');
const db = require('../db');

const BUFFER_API = 'https://api.buffer.com';

const SERVICE_TO_PLATFORM = {
  facebook: 'facebook',
  instagram: 'instagram',
  twitter: 'twitter',
  x: 'twitter',
  tiktok: 'tiktok',
  youtube: 'youtube',
  linkedin: 'linkedin',
  pinterest: 'pinterest',
  googlebusiness: 'google_business',
  mastodon: 'mastodon',
  bluesky: 'bluesky',
};

async function bufferGraphQL(query, variables) {
  const { data } = await axios.post(BUFFER_API, { query, variables }, {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.BUFFER_ACCESS_TOKEN}`,
    },
    timeout: 15000,
  });
  if (data.errors?.length) {
    throw new Error(data.errors.map(e => e.message).join('; '));
  }
  return data.data;
}

async function getOrganizationId() {
  const data = await bufferGraphQL(
    `query { account { organizations { id } } }`
  );
  const orgId = data.account?.organizations?.[0]?.id;
  if (!orgId) throw new Error('Buffer account has no organization.');
  return orgId;
}

async function getChannelsByPlatform(organizationId) {
  const data = await bufferGraphQL(
    `query GetChannels($input: ChannelsInput!) {
       channels(input: $input) { id service displayName isDisconnected }
     }`,
    { input: { organizationId } }
  );

  const byPlatform = {};
  for (const ch of data.channels || []) {
    if (ch.isDisconnected) continue;
    const platform = SERVICE_TO_PLATFORM[ch.service?.toLowerCase()] || ch.service?.toLowerCase() || 'other';
    (byPlatform[platform] ||= []).push(ch);
  }
  return byPlatform;
}

async function getAggregatedMetrics(organizationId, channelIds, dayStartISO, dayEndISO) {
  const data = await bufferGraphQL(
    `query M($input: AggregatedPostMetricsInput!) {
       aggregatedPostMetrics(input: $input) {
         metrics { type value }
         metricsUpdatedAt
       }
     }`,
    { input: { organizationId, startDateTime: dayStartISO, endDateTime: dayEndISO, channelIds } }
  );
  const byType = {};
  for (const m of data.aggregatedPostMetrics?.metrics || []) byType[m.type] = m.value;
  return byType;
}

// campus_id is always NULL — Silverleaf runs one central social media
// presence for the whole school, not a separate one per campus.
async function upsertSocialRow({ platform, date, reach, impressions, engagementRate, postsCount, rawPayload }) {
  const { rows } = await db.query(
    `SELECT id, followers FROM social_analytics WHERE campus_id IS NULL AND platform = $1 AND date = $2`,
    [platform, date]
  );
  const followers = rows[0]?.followers ?? 0; // Buffer's API has no follower data at all.

  if (rows.length) {
    await db.query(
      `UPDATE social_analytics SET
         followers = $1, reach = $2, impressions = $3, engagement_rate = $4,
         posts_count = $5, source = 'buffer', raw_payload = $6
       WHERE id = $7`,
      [followers, reach, impressions, engagementRate, postsCount, JSON.stringify(rawPayload), rows[0].id]
    );
  } else {
    await db.query(
      `INSERT INTO social_analytics
         (campus_id, platform, date, followers, reach, impressions, engagement_rate, posts_count, source, raw_payload)
       VALUES (NULL, $1, $2, $3, $4, $5, $6, $7, 'buffer', $8)`,
      [platform, date, followers, reach, impressions, engagementRate, postsCount, JSON.stringify(rawPayload)]
    );
  }
}

// targetDate defaults to yesterday (YYYY-MM-DD) — the cron fires early
// morning, so "today" would still be an incomplete day of posts.
async function syncBufferAnalytics(targetDate = null) {
  if (!process.env.BUFFER_ACCESS_TOKEN) {
    throw new Error('BUFFER_ACCESS_TOKEN is not set.');
  }

  const date = targetDate || new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const dayStartISO = `${date}T00:00:00.000Z`;
  const dayEndISO = new Date(new Date(dayStartISO).getTime() + 86400000).toISOString();

  const organizationId = await getOrganizationId();
  const channelsByPlatform = await getChannelsByPlatform(organizationId);
  const results = [];

  for (const [platform, channels] of Object.entries(channelsByPlatform)) {
    const channelIds = channels.map(c => c.id);
    const metrics = await getAggregatedMetrics(organizationId, channelIds, dayStartISO, dayEndISO);

    const postsCount = metrics.postCount || 0;
    const reach = metrics.reach || 0;
    const impressions = metrics.impressions || metrics.reach || 0;
    const engagementRate = metrics.engagementRate || 0;

    await upsertSocialRow({
      platform, date, reach, impressions, engagementRate, postsCount,
      rawPayload: { channels, metrics },
    });

    results.push({ platform, channels: channels.length, postsCount, reach, impressions, engagementRate });
  }

  return { date, platforms: results };
}

module.exports = { syncBufferAnalytics };
