# ClaimGuard — Final Deployment Report (₹0 Cloud Architecture)

**Repository:** `https://github.com/r4rishi7/Insurance-Claims-Processing` (branch `main`)  
**Target Budget:** ₹0/month (Free Tiers Only)

---

## 1. Architecture Summary

| Layer | Platform (Free Tier) | Configuration |
|-------|----------------------|---------------|
| **Web / API (`backend/`)** | Vercel Hobby | Next.js 16.4.6 (`Root Directory = backend`, Node.js `22.x`, `GET /api/health` public) |
| **PostgreSQL + pgvector** | Supabase Free (`claimguard`, `ap-south-1`) | PostgreSQL `17.12` + `pgvector 0.8.2`, Supavisor Transaction Pooler (`port 6543`, TLS), least-privilege role `claimguard_web.qfbxkemofpqmirnqdvis` |
| **Embeddings (384-dim)** | Cloudflare Workers AI Free | `@cf/baai/bge-small-en-v1.5` (`pooling=cls`, `cls-normalized-v1`, 10,000 Neurons/day free quota) called directly from `backend/app/lib/embedding.ts` with chunking + mean-pool normalization; FastAPI MiniLM fallback preserved for local dev |

---

## 2. Deployment Status by Component

| Component | Status | Evidence / Blocker |
|-----------|--------|--------------------|
| **Code & Configuration** | **COMPLETED** | Shared TLS helper (`backend/app/db/ssl.mjs`), shared embedding core (`backend/app/lib/embedding_core.mjs`), Cloudflare provider + chunking (`backend/app/lib/embedding.ts`), dry-run/transactional migrator (`backend/scripts/migrate_cloudflare_bge.mjs`), `/api/health` + `proxy.ts`, unit tests (`db_ssl.test.mjs`, `embedding_bge.test.mjs`). |
| **Build & Local QA** | **COMPLETED** | `npm run typecheck` (`tsc --noEmit`), `npm run build` (`next build` Turbopack), `npm run test:unit` (all passing), `npm audit --omit=dev` (`0` vulnerabilities). |
| **Supabase Database Schema** | **COMPLETED (by owner)** | 15 tables, migrations 001–005, 25 reference fraud cases, `claimguard_web` inheriting `claimguard_app`, PostgreSQL `17.12` + `pgvector 0.8.2`. |
| **Supabase Connectivity & BGE Migration** | **BLOCKED — USER ACTION REQUIRED** | TLS handshake to `aws-1-ap-south-1.pooler.supabase.com:6543` **succeeded**, but PostgreSQL rejected authentication: `password authentication failed for user "claimguard_web"`. Requires resetting/verifying the `claimguard_web` password in Supabase. |
| **Cloudflare BGE Calibration (`--calibrate-only`)** | **COMPLETED (18-case corpus)** | Executed against `reference_cases.json` (`0.729–0.864` fraud-like vs `0.627–0.725` ordinary); 24-case Supabase calibration blocked by the `claimguard_web` password error above. |
| **Vercel Deployment & Live Smoke Tests** | **BLOCKED — USER ACTION REQUIRED** | No Vercel CLI/token (`VERCEL_TOKEN`) in this environment and dependent on Supabase `DATABASE_URL` working first. |

---

## 3. Required Production Environment Variables (Vercel)

Set these under **Vercel → Project Settings → Environment Variables** (never prefix secrets with `NEXT_PUBLIC_`):

| Variable | Required | Value Format / Notes |
|----------|----------|----------------------|
| `DATABASE_URL` | **Yes** | `postgresql://claimguard_web.qfbxkemofpqmirnqdvis:<PASSWORD>@aws-1-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require` |
| `DATABASE_SSL_CA` *(or `DATABASE_SSL_CA_FILE`)* | Recommended | Contents (with `\n`) or path of Supabase `prod-ca-2021.crt` for strict CA verification (`rejectUnauthorized: true`) |
| `CLOUDFLARE_ACCOUNT_ID` | **Yes** | Cloudflare Account ID |
| `CLOUDFLARE_API_TOKEN` | **Yes** | Cloudflare API Token with **Workers AI: Read** |
| `CLOUDFLARE_EMBEDDING_MODEL` | Optional | `@cf/baai/bge-small-en-v1.5` |
| `CLOUDFLARE_EMBEDDING_POOLING` | Optional | `cls` |
| `EMBEDDING_MODEL_VERSION` | Optional | `cls-normalized-v1` |
| `SCREENING_TOP_K` | Optional | `5` (`1`–`40`) |

---

## 4. Security Findings & Free-Tier Limitations

- **PostgreSQL TLS (`pg` v8.23.1 quirk resolved):** `pg-connection-string` overwrites `Pool` `ssl` options when `?sslmode=require` is present in `DATABASE_URL`. [backend/app/db/ssl.mjs](backend/app/db/ssl.mjs) strips `sslmode=require`/`prefer`/`no-verify` from the parsed URL and applies `{ ca, rejectUnauthorized: true }` when a CA certificate is configured, or scoped `{ rejectUnauthorized: false }` only for recognized cloud hosts (emitting a warning; never using `NODE_TLS_REJECT_UNAUTHORIZED=0`, never affecting `localhost` or `verify-full`).
- **Security trade-off:** Until Supabase's `prod-ca-2021.crt` is supplied via `DATABASE_SSL_CA`/`DATABASE_SSL_CA_FILE`, Supavisor connections encrypt traffic over TLS without CA chain verification.
- **No secrets committed:** Zero vulnerabilities (`npm audit --omit=dev`), `backend/.env*` ignored by `.gitignore`, secret scan clean.
- **Free-tier limits:**
  - **Cloudflare Workers AI:** `10,000 Neurons/day` free (`1,841 Neurons / 1M tokens` for `@cf/baai/bge-small-en-v1.5`, supporting >10,000 claim embeddings/day; `HTTP 429` degrades safely to `FAILED` screening without losing claims).
  - **BGE 512-token cap:** Descriptions >1,400 chars are chunked into overlapping `1,400`-char windows (`150`-char overlap), mean-pooled, and L2-normalized.
  - **Supabase Free:** Shared Supavisor pooler (`max: 3` per Vercel lambda in `pool.ts`); pauses after 7 days of inactivity on free tier.
  - **Vercel Hobby:** `Root Directory = backend`, Node `22.x`, Fluid Compute up to `300s` max duration.
