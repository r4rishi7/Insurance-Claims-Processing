# ClaimGuard — Live Deployment Report

**Target Repository:** `https://github.com/r4rishi7/Insurance-Claims-Processing.git` (`main`)  
**Deployment Architecture:** Next.js 16 on Vercel Hobby + Supabase PostgreSQL (`pgvector`) + Cloudflare Workers AI (`@cf/baai/bge-small-en-v1.5`)  
**Target Monthly Cost:** ₹0/month (Free tiers only)

---

## 1. Production Website URL

- **Status:** **Not yet live** (pending Vercel account authentication and project creation/linking — see §14).

## 2. Vercel Deployment Status

- **CLI / Session check:** `vercel` CLI is not installed locally, no `VERCEL_TOKEN` / `.vercel` project link exists, and Chrome DevTools remote debugging is not active to access an existing browser session.
- **Repo readiness prepared:**
  - Locked `"engines": { "node": "22.x" }` in [backend/package.json](backend/package.json).
  - Added a production safeguard in [backend/app/lib/embedding.ts](backend/app/lib/embedding.ts) so `VERCEL=1` throws `EmbeddingUnavailableError` if Cloudflare credentials are absent rather than attempting `http://127.0.0.1:8001`.
  - Next.js `tsc --noEmit` and `npm run test:unit` pass; production `next build` verified cleanly (`25/25` routes).

## 3. GitHub Integration Status

- **GitHub remote (`origin`):** `https://github.com/r4rishi7/Insurance-Claims-Processing.git` (`branch: main`, up to date with `upstream` untouched).
- **Vercel Git integration:** Pending Vercel authentication. Connect `r4rishi7/Insurance-Claims-Processing`, Production Branch = `main`, Root Directory = `backend`, Node.js = `22.x`.

## 4. Supabase Connection Status

- **Target:** Project `qfbxkemofpqmirnqdvis` via Supavisor Transaction Pooler `aws-1-ap-south-1.pooler.supabase.com:6543`, DB `postgres`, user `claimguard_web.qfbxkemofpqmirnqdvis`, `sslmode=require`.
- **Network / TLS result:** TCP + TLS handshake **SUCCEEDED**. (`db.qfbxkemofpqmirnqdvis.supabase.co:5432` is IPv6-only on Free tier and unreachable from this IPv4 host.)
- **Auth result:** **BLOCKED — OWNER ACTION REQUIRED**: `28P01 password authentication failed for user "claimguard_web"`. `backend/.env.supabase.local` stores a 12-character password that does not match Supabase's current password for role `claimguard_web`.
- **Owner fix (run in Supabase SQL Editor):**
  ```sql
  -- 1. Confirm role & group membership:
  SELECT rolname, rolcanlogin FROM pg_roles WHERE rolname IN ('claimguard_web', 'claimguard_app');
  -- 2. Reset claimguard_web password to match your chosen secret (URL-encode special chars in DATABASE_URL):
  ALTER ROLE claimguard_web WITH LOGIN PASSWORD '<NEW_STRONG_PASSWORD>' IN ROLE claimguard_app;
  ```

## 5. Cloudflare BGE Status

- **Status:** **LIVE & VERIFIED** against Cloudflare Workers AI REST API.
- **Latest probe result:** `POST https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/ai/run/@cf/baai/bge-small-en-v1.5` (`pooling: "cls"`, `cls-normalized-v1`) returned **HTTP `200`**, `success: true`, **`384` dimensions**.

## 6. Database Migration Status

- **Baseline schema & data:** Base schema v4, migrations `001`–`005`, seed v1, demo passwords, and 25 reference cases were previously provisioned on Supabase.
- **BGE vector migration (`backend/scripts/migrate_cloudflare_bge.mjs`):** Ready (read-only dry-run by default; transactional `--apply`; validates pool/TLS via `backend/app/db/ssl.mjs`). **Blocked** from running live against Supabase until `claimguard_web` authentication is restored.
- **Exact read-only check & migration sequence once password is updated in `backend/.env.supabase.local`:**
  1. Run dry-run against Supabase (SELECT-only): `node scripts/migrate_cloudflare_bge.mjs`
  2. Review 24-case scores & thresholds (`0.73` / `0.77`), then run transactional migration: `node scripts/migrate_cloudflare_bge.mjs --apply --high 0.77 --medium 0.73`
  3. Activate the new rule manually in Supabase SQL Editor:
     ```sql
     UPDATE risk_rule SET is_active = false WHERE is_active;
     UPDATE risk_rule SET is_active = true  WHERE rule_version = 'v3.0-bge-small';
     ```

## 7. Authentication Status

- **Architecture:** Cookie-backed DB sessions (`cg_session`, `user_session`, `fn_session_principal`) via `/login`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/me`, plus Admin user activation/deactivation at `/admin/users`. *(Note: ClaimGuard intentionally uses seeded/admin-managed accounts rather than public self-registration.)*
- **Live cloud status:** **Pending** Vercel deployment & Supabase auth fix.

## 8. Claim Submission Status

- **Live cloud status:** **Pending** Vercel deployment & Supabase auth fix.

## 9. Fraud Screening Status

- **Cloudflare inference:** **Verified live** (`HTTP 200`, 384-dim).
- **End-to-end `pgvector` screening in cloud:** **Pending** BGE migration (`--apply` + `v3.0-bge-small` activation) and Vercel deploy.

## 10. Adjuster Workflow Status

- **Live cloud status:** **Pending** Vercel deployment & Supabase auth fix (`/adjuster/queue`, `/adjuster/claims/[id]`, `/api/claims/[id]/review`, `/api/claims/[id]/responses`).

## 11. Admin Workflow Status

- **Live cloud status:** **Pending** Vercel deployment & Supabase auth fix (`/admin`, `/admin/audit`, `/admin/policies`, `/admin/reference-cases`, `/admin/users`).

## 12. Production & Pre-Deploy Check Results

| Check | Result | Scope / Notes |
|---|---|---|
| `npm run typecheck` (`tsc --noEmit`) | **PASSED (`exit 0`)** | Verified after adding Node `22.x` engine & Vercel localhost guard |
| `npm run test:unit` | **PASSED (`12 / 12`)** | `7/7` in `db_ssl.test.mjs` + `5/5` in `embedding_bge.test.mjs` |
| `npm run build` (`next build`) | **PASSED (`exit 0`)** | Turbopack production build compiled `25/25` routes/pages |
| Cloudflare BGE live API probe | **PASSED (`HTTP 200`)** | `@cf/baai/bge-small-en-v1.5`, `cls`, `384` dimensions |
| Supabase pooler TLS + auth probe | **TLS PASSED / AUTH FAILED** | `aws-1-ap-south-1.pooler.supabase.com:6543` (`28P01` on `claimguard_web`) |
| Live Vercel production URL & E2E workflows | **BLOCKED** | Pending Vercel authentication and Supabase password reset |

## 13. Environment Variables Required on Vercel (Names Only)

- `DATABASE_URL` *(Supavisor transaction pooler port `6543`, `?sslmode=require`, `claimguard_web.qfbxkemofpqmirnqdvis`)*
- `DATABASE_SSL_CA` *(optional/recommended: Supabase `prod-ca-2021.crt` PEM for `rejectUnauthorized: true`)*
- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_EMBEDDING_MODEL` *(`@cf/baai/bge-small-en-v1.5`)*
- `CLOUDFLARE_EMBEDDING_POOLING` *(`cls`)*
- `EMBEDDING_MODEL_VERSION` *(`cls-normalized-v1`)*
- `SCREENING_TOP_K` *(`5`)*

## 14. Remaining Issues (Action Required)

1. **Reset `claimguard_web` password in Supabase** and update `backend/.env.supabase.local` (`DATABASE_URL`).
2. **Authenticate Vercel** (either sign in via `npx vercel login` in terminal, provide `VERCEL_TOKEN`, or enable Chrome remote debugging so I can configure Vercel directly) and link/deploy `backend/`.

## 15. Actual Hosting Limits & Costs (₹0/Month)

- **Vercel Hobby (₹0):** Serverless execution + monthly bandwidth/invocation quotas; intended for personal/non-commercial workloads; cold starts possible on idle lambdas; no SLA.
- **Supabase Free (₹0):** 500 MB PostgreSQL storage, shared CPU/pooler limits (`max: 3` per Vercel lambda in `pool.ts`), and **automatic pause after 7 days of inactivity** (waking takes ~1–2 minutes in Dashboard).
- **Cloudflare Workers AI Free (₹0):** **10,000 Neurons/day** quota; exceeding it returns HTTP `429` (`EmbeddingUnavailableError`), causing claim screening to record `FAILED` safely without losing submitted claims until quota resets or retries via `/rescreen`.

## 16. Rollback Instructions

- **Vercel:** Dashboard → Deployments → **Promote to Production** on the previous healthy build, or `git revert <commit> && git push origin main`.
- **Database `risk_rule`:** Run in SQL Editor:
  ```sql
  BEGIN;
  UPDATE risk_rule SET is_active = false WHERE is_active;
  UPDATE risk_rule SET is_active = true  WHERE rule_version = 'v2.0-minilm';
  COMMIT;
  ```
- *(Full rollback steps in [CLAIMGUARD_ROLLBACK_GUIDE.md](CLAIMGUARD_ROLLBACK_GUIDE.md).)*
