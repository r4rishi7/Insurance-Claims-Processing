# ClaimGuard — Rollback Guide

---

## 1. Application Rollback (Vercel / Embedding Provider)

### Option A: Revert Deployment in Vercel Dashboard (Fastest, Zero Code Change)
1. Open **Vercel Dashboard → Project (`claimguard`) → Deployments**.
2. Locate the previous healthy deployment → click **⋯ → Promote to Production**.

### Option B: Revert to FastAPI Embedding Service Without Changing Code
`backend/app/lib/embedding.ts` automatically selects FastAPI whenever `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are removed:
1. In **Vercel → Project Settings → Environment Variables**, delete `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`.
2. Set `EMBEDDING_SERVICE_URL` to your FastAPI service URL (if used).
3. Ensure `risk_rule` in Supabase points back to `v2.0-minilm` (see §2 below).
4. Redeploy Vercel.

### Option C: Git Revert
```bash
git revert <commit-hash>
git push origin main
```
*(Never force-push `main`.)*

---

## 2. Database Rollback (Non-Destructive — Preserves All Claims & Audit History)

ClaimGuard's schema enforces append-only history (`screening_assessment`, `screening_match`, `audit_log`) and versioned `reference_fraud_case` rows (`sp_revise_reference_case`). **Do NOT drop tables or run `reset_db.sql` in production.**

### A. Roll Back Active `risk_rule` Version
To switch back from `v3.0-bge-small` to `v2.0-minilm` (or another prior rule):
```sql
BEGIN;
UPDATE risk_rule SET is_active = false WHERE is_active;
UPDATE risk_rule SET is_active = true  WHERE rule_version = 'v2.0-minilm';
COMMIT;
```

### B. Roll Back Revised `reference_fraud_case` Versions (If Switching Back to MiniLM)
If you ran `migrate_cloudflare_bge.mjs --apply` and need active reference cases on MiniLM (`all-MiniLM-L6-v2`) again:
1. Deactivate the BGE-versioned rows and insert fresh MiniLM-embedded versions via `CALL sp_revise_reference_case(...)` (cannot reactivate old rows directly because `trg_ref_case_immutable` forbids reactivation, preserving audit integrity).
2. Or restore a Supabase point-in-time / daily backup from **Supabase Dashboard → Database → Backups** if you need an exact pre-migration snapshot.

---

## 3. Verification After Rollback

```bash
# 1. Confirm health endpoint
curl -i https://<YOUR_VERCEL_URL>/api/health

# 2. Confirm active risk rule and embedding model in Supabase
SELECT rule_version, is_active, definition FROM risk_rule ORDER BY created_at DESC;
SELECT model_id, model_name, model_version FROM embedding_model ORDER BY model_id;
```
