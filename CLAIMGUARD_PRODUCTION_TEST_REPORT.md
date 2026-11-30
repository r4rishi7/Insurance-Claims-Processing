# ClaimGuard — Production & QA Test Report

---

## 1. Local & Automated Verification Results (Observed)

| Suite / Check | Scope | Result | Notes |
|---|---|---|---|
| `npm run typecheck` (`tsc --noEmit`) | All Next.js TypeScript & `.d.ts` declarations | **PASSED** (`exit 0`) | Verified after extracting `ssl.mjs` and `embedding_core.mjs` |
| `npm run build` (`next build`, Turbopack) | All pages, API routes (`/api/health`, `/api/claims`, etc.), `Proxy` | **PASSED** (`exit 0`) | All `25/25` routes/pages compiled |
| `backend/tests/db_ssl.test.mjs` | `buildPgPoolConfig` + `pg` `ConnectionParameters` merge | **PASSED** (`7 / 7`) | Localhost SSL-free, Supabase `sslmode=require`, `DATABASE_SSL_CA`, `DATABASE_SSL_CA_FILE`, `verify-full`, `disable`, unknown hosts |
| `backend/tests/embedding_bge.test.mjs` | Chunking, pooling/normalization, pooling validation, overlap detection, mocked dry-run & `--apply` rollback/idempotency/conflict | **PASSED** (`5 / 5`; `12 / 12` via `npm run test:unit`) | Run after refactoring shared `embedding_core.mjs` |
| `npm audit --omit=dev` | Production npm dependencies (`backend/package.json`) | **PASSED** (`0` vulnerabilities) | Observed clean |
| Hardcoded URL scan (`git grep`) | `backend/app` | **PASSED** | Only `embedding.ts` fallback (`EMBEDDING_SERVICE_HOST` / `127.0.0.1:8001`) |
| `backend/tests/api.test.mjs` (local stack) | 23 E2E API tests (auth, RBAC, submission, screening, similarity, review, approval guard, notifications, policies, user deactivation) | **PASSED earlier** (`23 / 23` on local Docker + MiniLM) | Not re-run against local DB after recent cloud-only edits to avoid altering local demo DB; local `pool.ts` preserves SSL-free localhost behavior |
| Cloudflare BGE `--calibrate-only` | 16 synthetic probes vs `reference_cases.json` (`18` patterns) | **PASSED** (`exit 0`) | Fraud `0.729–0.864` (mean `0.813`), Ordinary `0.627–0.725` (mean `0.684`) |
| Supabase `aws-1-ap-south-1.pooler.supabase.com:6543` probe | TLS handshake + `SELECT current_user, current_database()` | **TLS PASSED / AUTH BLOCKED** | `password authentication failed for user "claimguard_web"` |

---

## 2. Live Production Smoke Tests (Vercel + Supabase + Cloudflare)

| Endpoint / Workflow | Status | Reason |
|---|---|---|
| `GET /api/health` on Vercel | **BLOCKED — USER ACTION REQUIRED** | Requires deploying `backend/` on Vercel |
| `POST /api/auth/login` & `GET /api/auth/me` | **BLOCKED — USER ACTION REQUIRED** | Requires Vercel deploy + valid `claimguard_web` Supabase password |
| Claim submission + Cloudflare BGE + Supabase `pgvector` | **BLOCKED — USER ACTION REQUIRED** | Requires Supabase BGE migration (`--apply`), rule activation, and Vercel deploy |
| Adjuster queue, `INFO_REQUESTED`, approval/rejection, `/similar`, `/admin/audit` | **BLOCKED — USER ACTION REQUIRED** | Same as above |
