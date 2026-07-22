# Security & Ops Hardening Checklist

Branch: `fix/security-and-ops-hardening`  
Started: 2026-07-22

---

## Critical

- [x] **C1** Authenticate webhooks (Puffer + Ed Admin) with shared secrets
- [x] **C2** Allowlist `additional_roles` (no privilege escalation)
- [x] **C3** Enforce must-change-password (API + persist frontend)
- [x] **C4** Harden public `/api/apply` (no funnel skip / rate limit)

## High

- [x] **H1** `requireRole` on all module GET routes
- [x] **H2** Campus scoping on ID-based mutations (leads, payments, inventory, tours, campaigns, interviews, SE findings, referrals, purchases)
- [x] **H3** Run migrations `002`–`006` via `db:migrate`
- [x] **H4** Cron secret fail-closed + safe CORS default

## Medium

- [x] **M1** WhatsApp → SMS fallback + form-reminder includes Ed Admin link
- [x] **M2** Drug-expiry cron actually notifies nurses
- [x] **M3** Stop returning `defaultPassword` in API; clearer send failure logs

## Other

- [x] **O1** Frontend Guard honors `additionalRoles` + forced password redirect
- [x] **O2** Scrub route `err.message` 500 leaks via `sendServerError`
- [x] **O3** Validate payment amounts (positive number)
- [x] **O4** Document new env vars (`WEBHOOK_SECRET`, `AT_WA_NUMBER`, etc.)
- [x] **O5** Fix dispensary global stats SQL (`FROM ... AND` bug)
- [x] **O6** HTML-escape email interpolations
- [x] **O7** API interceptor redirects on `MUST_CHANGE_PASSWORD`

## Verification

- [x] Smoke tests (`npm run test:security`)
- [ ] Manual API smoke against a running server (needs your `DATABASE_URL` / Supabase)

## How to test locally

```bash
# 1) Backend env
cp backend/.env.example backend/.env
# fill: DATABASE_URL, JWT_SECRET, DEFAULT_PASSWORD, FRONTEND_URL,
#       WEBHOOK_SECRET, CRON_SECRET, SUPABASE_* 

# 2) Migrate + seed
cd backend && npm run db:migrate && npm run db:seed

# 3) Run API
npm run dev

# 4) Frontend
cd ../frontend && cp .env.example .env   # set VITE_API_URL
npm install && npm run dev

# 5) Login with seeded marketing@silverleaf.co.tz + DEFAULT_PASSWORD
#    (you'll be forced to change password)
```

Quick checks without UI:
```bash
curl -s localhost:5000/api/health
curl -s -X POST localhost:5000/api/webhooks/puffer -H 'Content-Type: application/json' -d '{}'
# expect 401 or 503 without secret
```

---

## Commit log

| Commit | Items |
|--------|-------|
| e57417f | C1–C4, H1–H4, M1–M3, O1–O5 |
| 0f760aa | backend .env.example tracking |
| _(next)_ | IDOR sweep, safe errors, HTML escape, more tests |