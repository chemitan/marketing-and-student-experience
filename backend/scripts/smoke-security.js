/**
 * Lightweight security smoke tests (no DB required).
 * Run: npm run test:security
 */
const assert = require('assert');
const { requireWebhookSecret } = require('../middleware/webhookAuth');
const { assertCronAuthorized } = require('../middleware/cronAuth');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-at-least-32-chars-long!!';
process.env.DEFAULT_PASSWORD = process.env.DEFAULT_PASSWORD || 'TestDefault@2026';

const {
  sanitizeAdditionalRoles,
  validateSilverleafEmail,
  requirePasswordChanged,
} = require('../middleware/auth');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('Security smoke tests\n');

check('validateSilverleafEmail accepts exact domain', () => {
  assert.strictEqual(validateSilverleafEmail('eric@silverleaf.co.tz'), true);
});

check('validateSilverleafEmail rejects spoofed domain suffix', () => {
  assert.strictEqual(validateSilverleafEmail('evil@notsilverleaf.co.tz'), false);
  assert.strictEqual(validateSilverleafEmail('evil@silverleaf.co.tz.evil.com'), false);
});

check('sanitizeAdditionalRoles blocks privilege escalation', () => {
  const roles = sanitizeAdditionalRoles(
    'global_marketing_head',
    'campus_marketing_head',
    ['global_student_exp_head', 'nurse', 'campus_marketing_head', 'campus_marketing_head']
  );
  assert.deepStrictEqual(roles, []);
});

check('sanitizeAdditionalRoles allows managed same-dept extras', () => {
  const roles = sanitizeAdditionalRoles(
    'global_student_exp_head',
    'campus_student_exp_head',
    ['nurse', 'global_marketing_head']
  );
  assert.deepStrictEqual(roles, ['nurse']);
});

check('webhook auth fails closed when secret unset', () => {
  delete process.env.WEBHOOK_SECRET;
  delete process.env.PUFFER_WEBHOOK_SECRET;
  const mw = requireWebhookSecret('PUFFER_WEBHOOK_SECRET', 'WEBHOOK_SECRET');
  let status;
  mw({ headers: {} }, { status: (s) => ({ json: () => { status = s; } }) }, () => {});
  assert.strictEqual(status, 503);
});

check('webhook auth rejects bad secret', () => {
  process.env.WEBHOOK_SECRET = 'correct-secret';
  const mw = requireWebhookSecret('WEBHOOK_SECRET');
  let status;
  mw(
    { headers: { authorization: 'Bearer wrong-secret' } },
    { status: (s) => ({ json: () => { status = s; } }) },
    () => { status = 200; }
  );
  assert.strictEqual(status, 401);
});

check('webhook auth accepts matching Bearer secret', () => {
  process.env.WEBHOOK_SECRET = 'correct-secret';
  const mw = requireWebhookSecret('WEBHOOK_SECRET');
  let calledNext = false;
  mw(
    { headers: { authorization: 'Bearer correct-secret' } },
    { status: () => ({ json: () => {} }) },
    () => { calledNext = true; }
  );
  assert.strictEqual(calledNext, true);
});

check('cron auth fails closed when CRON_SECRET unset', () => {
  delete process.env.CRON_SECRET;
  let status;
  const ok = assertCronAuthorized(
    { headers: { authorization: 'Bearer undefined' } },
    { status: (s) => ({ json: () => { status = s; } }) }
  );
  assert.strictEqual(ok, false);
  assert.strictEqual(status, 503);
});

check('requirePasswordChanged blocks flagged JWTs', () => {
  let status;
  requirePasswordChanged(
    { user: { mustChangePassword: true } },
    { status: (s) => ({ json: (body) => { status = { s, body }; } }) },
    () => { status = { s: 200 }; }
  );
  assert.strictEqual(status.s, 403);
  assert.strictEqual(status.body.code, 'MUST_CHANGE_PASSWORD');
});

const { escapeHtml, assertCampusAccess } = require('../lib/safe');

check('escapeHtml escapes markup', () => {
  assert.strictEqual(escapeHtml('<script>x</script>'), '&lt;script&gt;x&lt;/script&gt;');
});

check('assertCampusAccess allows global and matching campus', () => {
  assert.strictEqual(assertCampusAccess({ isGlobal: true, campusId: null }, 9), true);
  assert.strictEqual(assertCampusAccess({ isGlobal: false, campusId: 3 }, 3), true);
  assert.strictEqual(assertCampusAccess({ isGlobal: false, campusId: 3 }, 9), false);
});

console.log(`\n${passed} checks passed`);
if (process.exitCode) process.exit(1);
