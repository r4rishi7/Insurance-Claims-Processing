# ClaimGuard — Vercel + Supabase + Cloudflare Workers AI Deployment Guide (₹0 Stack)

This guide covers deploying ClaimGuard on a strictly **₹0/month** architecture:
1. **Supabase Free (`claimguard`, `ap-south-1`)** — PostgreSQL 17.12 + pgvector 0.8.2 *(already initialized)*.
2. **Cloudflare Workers AI Free** — `@cf/baai/bge-small-en-v1.5` (`384` dimensions, `cls` pooling, called directly from Next.js server routes).
3. **Vercel Hobby** — Next.js 16 frontend + API routes (`Root Directory = backend`).

*(No Hugging Face Space or separate Python FastAPI server is required in production. The `embedding-service/` FastAPI server remains available for local MiniLM development and optional Docker/Render deployments.)*

---

## 1. Architecture Overview

```text
Browser (HTTPS)
   │
   ▼
Vercel Hobby (Next.js 16, Root Directory: backend/)
   ├──► Supabase Supavisor Transaction Pooler (IPv4, TLS, port 6543)
   │      role: claimguard_web.qfbxkemofpqmirnqdvis → PostgreSQL 17.12 + pgvector 0.8.2
   └──► Cloudflare Workers AI REST API (HTTPS)
          @cf/baai/bge-small-en-v1.5 (384-dim, pooling=cls, L2-normalized)
```

---

## 2. Cloudflare Workers AI Configuration, Limits & Quota

### 2a. Required Credentials (Server-Only Secrets)
Create a Cloudflare API Token in **Cloudflare Dashboard → My Profile → API Tokens → Create Token** with **Account → Workers AI → Read** permission, and note your **Account ID** from the Cloudflare dashboard URL / overview sidebar:

| Variable | Required | Default / Value | Notes |
|---|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | **Yes** | `<your-cloudflare-account-id>` | Never prefix with `NEXT_PUBLIC_` |
| `CLOUDFLARE_API_TOKEN` | **Yes** | `<your-workers-ai-token>` | Server-only secret |
| `CLOUDFLARE_EMBEDDING_MODEL` | Optional | `@cf/baai/bge-small-en-v1.5` | Fixed `384`-dim model |
| `CLOUDFLARE_EMBEDDING_POOLING` | Optional | `cls` | Do not mix `cls` and `mean` vectors |
| `EMBEDDING_MODEL_VERSION` | Optional | `cls-normalized-v1` | Recorded in `embedding_model` |

When `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are **unset** (local dev), `backend/app/lib/embedding.ts` automatically falls back to `EMBEDDING_SERVICE_URL` / `http://127.0.0.1:8001` (FastAPI MiniLM).

### 2b. 512-Token Input Limit & Safe Chunking for Long Descriptions
- ClaimGuard accepts claim descriptions and reference fraud cases up to `5,000` characters (`~900–1,200` tokens), whereas `@cf/baai/bge-small-en-v1.5` enforces a strict **512-token** context ceiling and rejects oversized single inputs with **HTTP 400** (it does **not** silently truncate).
- **Safe handling strategy (implemented identically in `backend/app/lib/embedding.ts` and `backend/scripts/migrate_cloudflare_bge.mjs`):**
  1. Texts up to `1,400` characters (`~350` tokens) are embedded as a single input untouched.
  2. Longer texts (`> 1,400` chars) are split into bounded overlapping chunks (`1,400` chars max, `150`-char overlap, preferring word boundaries), embedded together via Cloudflare Workers AI (`pooling: "cls"`), mean-pooled across chunks, and L2-normalized into a single unit-length `384`-dimensional vector.
  3. Only `cls` and `mean` values are accepted for `CLOUDFLARE_EMBEDDING_POOLING`; any invalid value fails fast instead of silently mixing incompatible vectors.

### 2c. 10,000 Neurons/Day Free Quota & Exhaustion Behavior
- **Free allocation:** `10,000 Neurons/day` (resets daily at `00:00 UTC`).
- **Consumption:** `@cf/baai/bge-small-en-v1.5` uses `1,841 Neurons per 1M input tokens` (`~0.2–0.5 Neurons` per typical claim, `< 1 Neuron` even at the `512`-token cap), giving **> 10,000 embeddings/day** on the free tier.
- **Exhaustion behavior (fail-safe):** If the daily quota or rate limit is exceeded (`HTTP 429`), `embedText()` throws `EmbeddingUnavailableError`.
  - `POST /api/claims` still **accepts and saves** the claim (`SUBMITTED`, `screening_status = 'FAILED'`), never marking it `LOW` risk.
  - Approval remains blocked by database guards until staff re-screens the claim (`POST /api/claims/[id]/rescreen`) after the quota resets.
  - `GET /api/similar` and `POST/PATCH /api/reference-cases` return `HTTP 503` without corrupting reference data.

---

## 3. Step 1 — Calibrate & Migrate Supabase Reference Embeddings (Before Vercel Deploy)

> [!CAUTION]
> **Run this migration BEFORE enabling Cloudflare credentials on Vercel.**
> `sp_screen_claim` and `findSimilarCases` require `@cf/baai/bge-small-en-v1.5` (`cls-normalized-v1`) to be registered in `embedding_model` and active `reference_fraud_case` rows to use that `embedding_model_id`. Existing claims, assessments, matches, reviews, decisions, and prior audit history remain untouched.

1. **Dry-run (default, read-only — verifies probes, proposed thresholds, and planned changes without writing):**
   ```bash
   # From repository root (export DATABASE_URL, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN in shell — never commit):
   node backend/scripts/migrate_cloudflare_bge.mjs
   ```
   *(Or run `node backend/scripts/migrate_cloudflare_bge.mjs --calibrate-only` without `DATABASE_URL` to preview BGE probe scores against `reference_cases.json`.)*

2. **Apply model registration, reference-case revision (`sp_revise_reference_case`), and inactive rule creation:**
   ```bash
   node backend/scripts/migrate_cloudflare_bge.mjs --apply
   ```
   This runs inside a single transaction to:
   - Register `@cf/baai/bge-small-en-v1.5` (`cls-normalized-v1`, `384`) in `embedding_model`.
   - Call `sp_revise_reference_case` for each active reference case (deactivating old MiniLM/placeholder rows and inserting linked BGE rows, preserving all historical `screening_match` references).
   - Insert `v3.0-bge-small` into `risk_rule` with **`is_active = false`** (never activated automatically).

3. **Review calibration output & activate the new `risk_rule` manually:**
   Inspect the `FRAUD-LIKE` vs `ORDINARY` similarity ranges printed by the script, then activate `v3.0-bge-small` (adjusting thresholds first if needed) in Supabase SQL Editor or `psql`:
   ```sql
   BEGIN;
   UPDATE risk_rule SET is_active = false WHERE is_active;
   UPDATE risk_rule SET is_active = true  WHERE rule_version = 'v3.0-bge-small';
   COMMIT;
   ```

---

## 4. Step 2 — Supabase Connection String Format

Your Supabase project `claimguard` (`ap-south-1`, PostgreSQL 17.12 + pgvector 0.8.2) should be accessed from Vercel via **Supavisor Transaction Pooler (port `6543`)** (IPv4-compatible; Direct port `5432` is IPv6-only on free tier):

```text
postgresql://claimguard_web.qfbxkemofpqmirnqdvis:<YOUR_CLAINGUARD_WEB_PASSWORD>@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require
```

*(Confirm the exact `aws-*` pooler host prefix in **Supabase Dashboard → Connect → Transaction pooler**; never commit real passwords.)*

---

## 5. Step 3 — Deploy Next.js on Vercel Hobby

1. Push your latest commits to `r4rishi7/Insurance-Claims-Processing` (`main`).
2. Log in to [vercel.com](https://vercel.com) → **Add New… → Project** and import `r4rishi7/Insurance-Claims-Processing`.
3. **Configure Project:**
   - **Framework Preset:** `Next.js`
   - **Root Directory:** **`backend`** *(click Edit and select `backend`)*
   - **Build Command:** `npm run build`
   - **Node.js Version:** `22.x`
4. **Environment Variables (Production):**

   | Name | Value | Required |
   |------|-------|----------|
   | `DATABASE_URL` | `postgresql://claimguard_web.qfbxkemofpqmirnqdvis:<password>@<pooler-host>:6543/postgres?sslmode=require` | **Yes** |
   | `CLOUDFLARE_ACCOUNT_ID` | `<your-cloudflare-account-id>` | **Yes** |
   | `CLOUDFLARE_API_TOKEN` | `<your-workers-ai-api-token>` | **Yes** |
   | `SCREENING_TOP_K` | `5` | Optional (default `5`) |

   - Do **not** set `EMBEDDING_SERVICE_URL` or `EMBEDDING_SERVICE_HOST` unless intentionally overriding Cloudflare with a FastAPI URL.
5. Click **Deploy**.

---

## 6. Step 4 — Production Verification Checklist

Replace `<VERCEL_URL>` with your deployed `https://...vercel.app` URL:

1. **Public health check:** `curl -i https://<VERCEL_URL>/api/health` → `HTTP/2 200` `{"status":"ok"}`.
2. **Unauthenticated guard:** `curl -i https://<VERCEL_URL>/api/auth/me` → `HTTP/2 401` `{"error":"Please sign in."}`.
3. **Login & cookies:** Sign in at `/login` as `holder.ananya@example.com` (`POLICYHOLDER!Test2026`); verify redirect to `/my-claims` and `HttpOnly; Secure; SameSite=Lax` on `cg_session`.
4. **Claim submission + Cloudflare BGE + pgvector:** Submit a claim under Ananya's active policy; confirm `screening.status === "COMPLETED"`.
5. **Adjuster & Admin workflows:** Sign in as `adjuster.arjun@claimguard.internal` (`CLAIMS_ADJUSTER!Test2026`) and `admin.priya@claimguard.internal` (`ADMIN!Test2026`); verify `/adjuster/queue`, `/similar`, `INFO_REQUESTED` → response → `APPROVED`/`REJECTED`, `/admin`, and `/admin/audit` succeed with zero `500`/`503` errors.
