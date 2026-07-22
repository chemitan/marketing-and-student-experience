# Security & Ops Hardening Checklist

Branch: `fix/security-and-ops-hardening`  
Started: 2026-07-22

Track progress here as we fix, test, and commit. Mark items `[x]` when done and tested.

---

## Critical

- [x] **C1** Authenticate webhooks (Puffer + Ed Admin) with shared secrets
- [x] **C2** Allowlist `additional_roles` (no privilege escalation)
- [x] **C3** Enforce must-change-password (API + persist frontend)
- [x] **C4** Harden public `/api/apply` (no funnel skip / rate limit)

## High

- [x] **H1** `requireRole` on all module GET routes
- [x] **H2** Campus scoping on ID-based mutations (IDOR) — leads + inventory (+ payments)
- [x] **H3** Run migrations `002`–`006` via `db:migrate`
- [x] **H4** Cron secret fail-closed + safe CORS default

## Medium

- [x] **M1** WhatsApp → SMS fallback + form-reminder includes Ed Admin link
- [x] **M2** Drug-expiry cron actually notifies nurses
- [x] **M3** Stop returning `defaultPassword` in API; clearer send failure logs

## Other

- [x] **O1** Frontend Guard honors `additionalRoles` + forced password redirect
- [x] **O2** Avoid leaking raw `err.message` on webhook/auth 500s (key paths)
- [x] **O3** Validate payment amounts (positive number)
- [x] **O4** Document new env vars (`WEBHOOK_SECRET`, `AT_WA_NUMBER`, etc.)
- [x] **O5** Fix dispensary global stats SQL (`FROM ... AND` bug)

## Verification

- [x] Unit/smoke tests for auth middleware + webhook guard (`npm run test:security` — 9/9)
- [ ] Manual API smoke against a running server (health, login, webhook 401)
- [x] Checklist updated after hardening batch

## Follow-ups (optional / next loop)

- [ ] Extend campus IDOR checks to tours, campaigns, interviews, SE findings
- [ ] Broader `err.message` scrubbing on remaining route 500s
- [ ] HTML-escape interpolated names in email bodies

---

## Commit log

| Commit | Items |
|--------|-------|
| _(this)_ | C1–C4, H1–H4, M1–M3, O1–O5 + smoke tests |