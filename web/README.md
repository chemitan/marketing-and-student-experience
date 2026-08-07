# Silverleaf Web (Next.js)

Marketing-first Next.js App Router UI. Express API stays in `../backend` and is proxied via `/api`.

## Local

```bash
# Terminal 1 — API
cd ../backend && PORT=5001 npm run dev

# Terminal 2 — Next
cd ../web && npm run dev
```

Open http://localhost:3002

Login: `marketing@silverleaf.co.tz` + `DEFAULT_PASSWORD` from `backend/.env`.

## Smoke

```bash
cd ../backend && npm run test:marketing
```
