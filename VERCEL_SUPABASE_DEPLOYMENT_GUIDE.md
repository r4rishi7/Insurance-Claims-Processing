# ClaimGuard — Vercel + Supabase + Hugging Face Spaces Deployment Guide

This guide covers deploying ClaimGuard across:
1. **Supabase Managed PostgreSQL (`claimguard`, `ap-south-1`)** — PostgreSQL 17.12 + pgvector 0.8.2 *(already initialized)*.
2. **Hugging Face Spaces (`cpu-basic`, Docker SDK)** — Python FastAPI embedding service (`sentence-transformers/all-MiniLM-L6-v2`, 384-dim).
3. **Vercel (Hobby / Pro)** — Next.js 16 frontend + API routes (`Root Directory = backend`).

---

## 1. Architecture Overview

```text
Browser (HTTPS)
   │
   ▼
Vercel (Next.js 16, Root Directory: backend/)
   ├──► Supabase Supavisor Transaction Pooler (IPv4, TLS, port 6543)
   │      role: claimguard_web.qfbxkemofpqmirnqdvis → PostgreSQL 17.12 + pgvector 0.8.2
   └──► Hugging Face Space (Docker SDK, HTTPS, port 7860)
          POST /embed → sentence-transformers/all-MiniLM-L6-v2 (384-dim)
```

---

## 2. Step 1 — Deploy the FastAPI Embedding Service on Hugging Face Spaces

Deploy the embedding service **first** so you have its public HTTPS URL ready for Vercel's `EMBEDDING_SERVICE_URL`.

### 2a. Why Hugging Face Spaces (`cpu-basic`)
- **Free specs:** 2 vCPU, **16 GB RAM**, 50 GB disk (avoids the OOM risk of 512 MB free tiers when loading PyTorch + `all-MiniLM-L6-v2`).
- **Pre-cached model:** [embedding-service/Dockerfile](embedding-service/Dockerfile) installs CPU-only `torch==2.15.0` + `requirements.txt` and pre-caches `sentence-transformers/all-MiniLM-L6-v2` into `/home/user/app/.hf_cache` as non-root `user` (UID `1000`).
- **Sleep policy:** Sleeps after 48 hours of inactivity; wakes automatically on request.

### 2b. Create and Configure the Space
1. Sign in at [huggingface.co/spaces](https://huggingface.co/spaces) and click **New Space**.
2. Configure:
   - **Space name:** `claimguard-embedding`
   - **License:** MIT (or your preference)
   - **Select the Space SDK:** **Docker** → **Blank**
   - **Hardware:** `CPU basic · 2 vCPU · 16 GB · FREE`
   - **Visibility:** Public (or Private if you add token auth later — Vercel currently calls `POST /embed` unauthenticated).
3. Ensure your Space root `README.md` contains this YAML frontmatter:
   ```yaml
   ---
   title: ClaimGuard Embedding Service
   sdk: docker
   app_port: 7860
   ---
   ```
4. Upload (or push to the Space's Git repo) these files from `embedding-service/`:
   - `Dockerfile`
   - `.dockerignore`
   - `requirements.txt`
   - `app.py`
   - `embedder.py`
5. Wait for the Docker build to finish and status to turn **Running** (`Application startup complete`).

### 2c. Verify the Embedding Service
```bash
# 1. Health check
curl https://<your-hf-username>-claimguard-embedding.hf.space/health
# Expected:
# {"status":"ok","model_name":"sentence-transformers/all-MiniLM-L6-v2","model_version":"normalized-v1","dimension":384,"load_seconds":...,"error":null}

# 2. Vector check
curl -X POST https://<your-hf-username>-claimguard-embedding.hf.space/embed \
  -H "Content-Type: application/json" \
  -d '{"text":"Rear-end collision at traffic light with bumper damage"}'
# Expected: JSON with "dimension": 384 and a 384-element float array.
```

---

## 3. Step 2 — Supabase Connection String Format

Your Supabase project `claimguard` (`ap-south-1`, PostgreSQL 17.12 + pgvector 0.8.2) is already initialized with `claimguard_web` inheriting `claimguard_app`.

> [!IMPORTANT]
> **Use Supavisor Transaction Pooler (port `6543`) — NOT Direct Connection (`db.<ref>.supabase.co:5432`).**
> - Vercel Serverless Functions run on IPv4-only AWS infrastructure, while Supabase free-tier Direct connections are IPv6-only (`ENETUNREACH`).
> - Because `claimguard_web` is a custom PostgreSQL role, Supavisor requires the `<role>.<project-ref>` username format.

Use this exact `DATABASE_URL` format (confirm the exact pooler host in **Supabase Dashboard → Connect → Transaction pooler**):

```text
postgresql://claimguard_web.qfbxkemofpqmirnqdvis:<YOUR_CLAINGUARD_WEB_PASSWORD>@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require
```

*(Never commit the real password. Verify the pooler prefix e.g. `aws-0-ap-south-1` vs `aws-1-ap-south-1` directly in your Supabase **Connect** modal.)*

**Why Transaction Pooler (`6543`) works safely with ClaimGuard:**
- `backend/app/db/pool.ts` enables TLS (`ssl: { rejectUnauthorized: false }`) for Supabase/Vercel while leaving `localhost`/`127.0.0.1` SSL-free, and caps per-lambda pool size to `max: 3` on Vercel.
- All `set_config('claimguard.actor_id', $1, true)` audit calls use `is_local = true` inside explicit `BEGIN ... COMMIT` transactions.
- `node-postgres` (`pg`) uses unnamed parameterized queries without `PREPARE` collisions.

---

## 4. Step 3 — Deploy Next.js on Vercel

1. Push your latest commits to `r4rishi7/Insurance-Claims-Processing` (`main`).
2. Log in to [vercel.com](https://vercel.com) → **Add New… → Project**.
3. Import `r4rishi7/Insurance-Claims-Processing`.
4. **Configure Project:**
   - **Framework Preset:** `Next.js`
   - **Root Directory:** **`backend`** *(click Edit and select `backend`)*
   - **Build Command:** `npm run build` (default)
   - **Install Command:** `npm ci` (or `npm install`, default)
   - **Node.js Version:** `22.x`
5. **Environment Variables** (add under **Production** and **Preview** if desired):

   | Name | Value | Required |
   |------|-------|----------|
   | `DATABASE_URL` | `postgresql://claimguard_web.qfbxkemofpqmirnqdvis:<password>@<pooler-host>:6543/postgres?sslmode=require` | **Yes** |
   | `EMBEDDING_SERVICE_URL` | `https://<your-hf-username>-claimguard-embedding.hf.space` *(no trailing slash)* | **Yes** |
   | `SCREENING_TOP_K` | `5` | Optional (default `5`) |

   - `NODE_ENV=production` and `VERCEL=1` are set automatically by Vercel.
   - Do **not** set `EMBEDDING_SERVICE_HOST` on Vercel.
6. Click **Deploy** and wait for the build + deployment to turn **Ready**.

---

## 5. Step 4 — Production Verification Checklist

Replace `<VERCEL_URL>` with your deployed `https://...vercel.app` URL:

### 5a. Public Health Check (Unauthenticated)
```bash
curl -i https://<VERCEL_URL>/api/health
# Expected: HTTP/2 200 and {"status":"ok"}
```

### 5b. Unauthenticated Route Protection
```bash
curl -i https://<VERCEL_URL>/api/auth/me
# Expected: HTTP/2 401 and {"error":"Please sign in."}
```

### 5c. End-to-End Application Flow
1. **Login (`https://<VERCEL_URL>/login`)**:
   - Sign in as Policyholder (`holder.ananya@example.com` / `POLICYHOLDER!Test2026`), confirm redirect to `/my-claims` and `cg_session` cookie has `HttpOnly; Secure; SameSite=Lax`.
2. **Claim Submission + Embedding + pgvector**:
   - Submit a new claim under Ananya's active policy.
   - Verify HTTP `201` and screening completes (`COMPLETED`, not `FAILED`).
3. **Claims Adjuster Workflow**:
   - Sign in as `adjuster.arjun@claimguard.internal` / `CLAIMS_ADJUSTER!Test2026`.
   - Open `/adjuster/queue` and the submitted claim: verify risk indicator, similarity score, and matched reference fraud patterns load from Supabase `pgvector`.
   - Test `INFO_REQUESTED` → Policyholder reply → `APPROVED` / `REJECTED` decision enforcement.
4. **Admin & Audit Log**:
   - Sign in as `admin.priya@claimguard.internal` / `ADMIN!Test2026`.
   - Verify `/admin` reports, `/admin/audit`, `/admin/reference-cases`, `/similar` vector search, and `/admin/policies` work with zero `500`/`503` errors.
