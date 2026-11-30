# ClaimGuard — Database Migration & BGE Calibration Report

**Target Database:** Supabase `claimguard` (`ap-south-1`, PostgreSQL `17.12`, `pgvector 0.8.2`)  
**Supavisor Host:** `aws-1-ap-south-1.pooler.supabase.com:6543` (`claimguard_web.qfbxkemofpqmirnqdvis`)

---

## 1. Schema, Roles & Existing Migrations Status

- Base schema (`claimguard_schema_v4.sql`), `seed_v1`, migrations `001`–`005`, `demo_passwords_v1`, and `reference_cases_v2` are already applied on Supabase (15 tables, 25 reference fraud cases: 24 active/confirmed + 1 inactive, 1 active risk rule `v2.0-minilm`, role `claimguard_web` inheriting `claimguard_app`).
- **Pending BGE migration:** Switching active reference cases from placeholder/`all-MiniLM-L6-v2` to `@cf/baai/bge-small-en-v1.5` (`cls-normalized-v1`, `pooling=cls`, `384` dims) using [backend/scripts/migrate_cloudflare_bge.mjs](backend/scripts/migrate_cloudflare_bge.mjs).
- **Status:** **BLOCKED — USER ACTION REQUIRED** (`password authentication failed for user "claimguard_web"` when connecting to `aws-1-ap-south-1.pooler.supabase.com:6543`).

---

## 2. Cloudflare BGE 16-Probe Calibration (`--calibrate-only`, 18 `reference_cases.json` Patterns)

### Fraud-Like Probes (8)
| Probe | Top Score | Matched Pattern |
|---|---|---|
| 1 (inflated workshop invoice) | `0.848` | Repair invoice inflated by the workshop after approval |
| 2 (staged rear-end collision) | `0.842` | Staged rear-end collision with a pre-arranged lead vehicle |
| 3 (phantom passengers) | `0.803` | Phantom passengers added to a minor collision |
| 4 (scrap-yard stolen SUV) | `0.825` | Vehicle reported stolen after being sold to a scrap dealer |
| 5 (shop fire after cover increase) | `0.778` | Shop fire set deliberately to clear unsold stock and debt |
| 6 (missing hospital records) | `0.814` | Hospital admission and surgery that never took place |
| 7 (same-day jewellery bills) | `0.729` | Burglary staged to claim jewellery that was never owned |
| 8 (dual-insurer parking claim) | `0.864` | Same incident claimed twice under two policies |
- **Summary:** `min = 0.729`, `max = 0.864`, `mean = 0.813`

### Ordinary Probes (8)
| Probe | Top Score | Closest Pattern |
|---|---|---|
| 1 (cracked laptop screen) | `0.635` | Old dents and rust presented as fresh accident damage |
| 2 (monsoon branch on parked car) | `0.712` | Policy bought after the loss had already happened |
| 3 (delivery van rear-end accident) | `0.725` | Staged rear-end collision with a pre-arranged lead vehicle |
| 4 (bathroom slip wrist fracture) | `0.627` | Hospital admission and surgery that never took place |
| 5 (stolen bicycle with FIR) | `0.697` | Same phone reported lost to several insurers |
| 6 (upstairs pipe leak) | `0.721` | Slow pipe leak reported as a sudden burst |
| 7 (phone dropped in lake) | `0.676` | Same phone reported lost to several insurers |
| 8 (highway stray cow collision) | `0.677` | Policy bought after the loss had already happened |
- **Summary:** `min = 0.627`, `max = 0.725`, `mean = 0.684`

---

## 3. Evaluation of Provisional Thresholds (`medium = 0.73`, `high = 0.77`) & Borderline Risks

- **Separation on 18-case corpus:** Numerically separated (`0.729 > 0.725`), margin = **`0.004`**.
- **Provisional threshold evaluation (`0.73` / `0.77`):**
  - **Ordinary probes (8/8):** All 8 score `<= 0.725` (`LOW` under `0.73`), though **Probe 3 (`0.725`, ordinary rear-end collision)** and **Probe 6 (`0.721`, upstairs pipe leak)** sit only `0.005–0.009` below `0.73` — **moderate false-positive risk (`MEDIUM`)** on real-world motor/water claims if additional active cases shift scores upward.
  - **Fraud-like probes (7/8 `HIGH`, 1/8 `MEDIUM`):** Probes 1–6 and 8 score `0.778–0.864` (`>= 0.77` → `HIGH`, `review_required = true`). **Probe 7 (`0.729`, staged jewellery burglary)** drops to `MEDIUM` (`0.73` boundary — **borderline false-negative for `HIGH` auto-flag** unless adjusters also inspect `MEDIUM` claims).
- **Compared with MiniLM:** MiniLM's active rule `v2.0-minilm` uses `0.65` / `0.55` (calibrated for MiniLM where ordinary claims scored `0.37–0.57` and fraud paraphrases `0.57–0.81`). BGE shifts cosine baselines upward by `~0.15–0.20`, so **keeping `v2.0-minilm` (`0.65`/`0.55`) with BGE vectors would falsely flag 7/8 ordinary claims as `MEDIUM`/`HIGH`**.
- **24-case Supabase verification needed:** Because Supabase also holds 6 active `seed_v1` patterns (`c1000000-...-0001..0006`) not present in `reference_cases.json`, re-run the read-only dry-run against Supabase once the `claimguard_web` password is fixed before running `--apply`.
