/**
 * ClaimGuard — Cloudflare Workers AI (@cf/baai/bge-small-en-v1.5) Calibration & Reference-Case Migration
 *
 * Safe by default (DRY-RUN): executes NO database writes unless --apply is passed.
 * Never modifies existing claims, screening_assessment, screening_match, review,
 * claim_decision, or prior audit_log rows.
 * Never activates the new risk_rule automatically (inserts with is_active = false).
 *
 * Usage (from backend/ or repo root):
 *   node backend/scripts/migrate_cloudflare_bge.mjs --calibrate-only
 *   node backend/scripts/migrate_cloudflare_bge.mjs                     # dry-run (read-only)
 *   node backend/scripts/migrate_cloudflare_bge.mjs --apply             # register model, revise cases, insert inactive rule
 *
 * Required env vars:
 *   CLOUDFLARE_ACCOUNT_ID
 *   CLOUDFLARE_API_TOKEN
 *   DATABASE_URL                 (required unless --calibrate-only)
 * Optional env vars:
 *   CLAIMGUARD_ADMIN_EMAIL       (defaults to first active ADMIN)
 *   CLOUDFLARE_EMBEDDING_MODEL   (default @cf/baai/bge-small-en-v1.5)
 *   CLOUDFLARE_EMBEDDING_POOLING (default cls; only cls or mean accepted)
 *   EMBEDDING_MODEL_VERSION      (default cls-normalized-v1)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Pool } from "pg";

export const DIMENSION = 384;
export const DEFAULT_MODEL = "@cf/baai/bge-small-en-v1.5";
export const DEFAULT_VERSION = "cls-normalized-v1";
export const DEFAULT_POOLING = "cls";
export const DEFAULT_RULE_VERSION = "v3.0-bge-small";
export const CHUNK_MAX_CHARS = 1400;
export const CHUNK_OVERLAP_CHARS = 150;
const TIMEOUT_MS = 30_000;
const RULE_VERSION_RE = /^[A-Za-z0-9._-]{1,40}$/;

// Reused verbatim from embedding-service/scripts/calibrate_thresholds.py (8 fraud-like + 8 ordinary).
export const FRAUD_LIKE_PROBES = [
  "Minor collision damaged my front bumper and one headlight. The insurer approved that estimate, but the garage (my wife's brother runs it) later billed a new radiator, both airbags and an engine mount as well.",
  "A car in front of me slammed its brakes for no reason on an empty road and I rear-ended it. The other driver turned out to be my cousin and the dashcam card went missing.",
  "Four of my friends were in the car during the small bump and all of them need treatment at the same clinic; the toll booth photo only shows me but they were sitting low.",
  "My SUV was stolen from outside my house last night. I had been planning to scrap it anyway and the tracker stopped near a scrap yard.",
  "My shop caught fire overnight. I had raised the insurance cover last month because business was bad and the stock was not selling.",
  "I had knee surgery at a private hospital; here are the discharge papers and operation notes. The hospital may not have my records on file.",
  "Someone broke my window and took gold jewellery worth four lakh rupees; I got the bills from the jeweller today since the originals were lost.",
  "I reported the same scratch to my other insurer too, but this is a separate claim for the parking incident on a different date.",
];

export const ORDINARY_PROBES = [
  "My daughter's school laptop slipped off the dining table at home and the screen cracked. Service centre quoted a screen replacement.",
  "A tree branch fell on my parked car during the monsoon storm and dented the roof; photos and the municipal report attached.",
  "I was hit from behind at a red light by a delivery van. The driver admitted fault, police report and his insurance details attached.",
  "I slipped on the wet bathroom floor and fractured my wrist; X-ray, hospital bill and orthopaedic notes from the city hospital are attached.",
  "My bicycle was stolen from the railway station stand. FIR filed at the station the same evening, purchase invoice attached.",
  "Water from the upstairs flat leaked through my ceiling after their washing machine hose burst yesterday; the society manager inspected it.",
  "My phone fell into the lake during a boat ride; I have the purchase bill and the boat operator's note.",
  "A stray cow crossed the highway at night and I hit it; the front grille and bonnet are damaged. Towing receipt attached.",
];

export function parseArgs(argv) {
  const opts = {
    apply: false,
    calibrateOnly: false,
    help: false,
    ruleVersion: DEFAULT_RULE_VERSION,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--apply") opts.apply = true;
    else if (arg === "--calibrate-only") opts.calibrateOnly = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--rule-version" && argv[i + 1]) {
      opts.ruleVersion = argv[++i].trim();
    } else if (arg.startsWith("--rule-version=")) {
      opts.ruleVersion = arg.slice("--rule-version=".length).trim();
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (opts.apply && opts.calibrateOnly) {
    throw new Error("--apply cannot be combined with --calibrate-only");
  }
  if (!RULE_VERSION_RE.test(opts.ruleVersion)) {
    throw new Error(
      `Invalid --rule-version "${opts.ruleVersion}": use 1-40 characters matching [A-Za-z0-9._-]`
    );
  }
  return opts;
}

export function resolvePooling(raw) {
  if (raw === undefined || raw.trim() === "") return DEFAULT_POOLING;
  const value = raw.trim();
  if (value === "cls" || value === "mean") return value;
  throw new Error(`Invalid CLOUDFLARE_EMBEDDING_POOLING "${value}" (expected "cls" or "mean")`);
}

export function chunkText(text, maxChars = CHUNK_MAX_CHARS, overlapChars = CHUNK_OVERLAP_CHARS) {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("Cannot embed blank text");
  if (maxChars <= overlapChars || overlapChars < 0) {
    throw new Error("Invalid chunking configuration");
  }
  if (trimmed.length <= maxChars) return [trimmed];

  const chunks = [];
  let start = 0;
  while (start < trimmed.length) {
    let end = Math.min(start + maxChars, trimmed.length);
    if (end < trimmed.length) {
      const minBreak = start + Math.floor(maxChars * 0.75);
      const lastSpace = trimmed.lastIndexOf(" ", end);
      if (lastSpace > minBreak) end = lastSpace;
    }
    const piece = trimmed.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= trimmed.length) break;
    start = Math.max(start + 1, end - overlapChars);
  }
  return chunks;
}

export function validateAndNormalizeVector(raw) {
  if (
    !Array.isArray(raw) ||
    raw.length !== DIMENSION ||
    !raw.every((x) => typeof x === "number" && Number.isFinite(x))
  ) {
    throw new Error("Cloudflare Workers AI returned an invalid 384-dim vector");
  }
  let sumSq = 0;
  for (const x of raw) sumSq += x * x;
  const norm = Math.sqrt(sumSq);
  if (!Number.isFinite(norm) || norm <= 0) {
    throw new Error("Cloudflare Workers AI returned a zero-norm vector");
  }
  return raw.map((x) => x / norm);
}

export function meanPoolAndNormalize(vectors) {
  if (vectors.length === 0) throw new Error("No chunk vectors to pool");
  const normalized = vectors.map(validateAndNormalizeVector);
  if (normalized.length === 1) return normalized[0];
  const pooled = new Array(DIMENSION).fill(0);
  for (const vec of normalized) {
    for (let i = 0; i < DIMENSION; i++) pooled[i] += vec[i];
  }
  for (let i = 0; i < DIMENSION; i++) pooled[i] /= normalized.length;
  return validateAndNormalizeVector(pooled);
}

export async function embedTextsCloudflare(texts, cfg, fetchImpl = fetch) {
  if (texts.length === 0) return [];
  const { accountId, apiToken, modelName, pooling } = cfg;
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${modelName}`;

  // Chunk each input first so no chunk exceeds BGE's 512-token cap, then batch chunk requests.
  const perTextChunkCounts = [];
  const allChunks = [];
  for (const text of texts) {
    const chunks = chunkText(text);
    perTextChunkCounts.push(chunks.length);
    allChunks.push(...chunks);
  }

  const chunkVectors = [];
  const BATCH_SIZE = 16;
  for (let i = 0; i < allChunks.length; i += BATCH_SIZE) {
    const batch = allChunks.slice(i, i + BATCH_SIZE);
    const res = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: batch, pooling }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      const hint = res.status === 429 ? " (daily Neurons quota or rate limit exceeded)" : "";
      throw new Error(`Cloudflare Workers AI HTTP ${res.status}${hint}`);
    }
    const body = await res.json();
    if (!body || body.success === false || !Array.isArray(body.result?.data)) {
      throw new Error("Cloudflare Workers AI returned an unexpected JSON payload");
    }
    if (body.result.data.length !== batch.length) {
      throw new Error(
        `Cloudflare Workers AI returned ${body.result.data.length} vectors for ${batch.length} inputs`
      );
    }
    for (const vec of body.result.data) {
      chunkVectors.push(validateAndNormalizeVector(vec));
    }
  }

  const results = [];
  let offset = 0;
  for (const count of perTextChunkCounts) {
    results.push(meanPoolAndNormalize(chunkVectors.slice(offset, offset + count)));
    offset += count;
  }
  return results;
}

export function cosineDot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export function summarizeDistribution(scores) {
  const vals = scores.map((s) => s.score);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  return { min, max, mean };
}

export function proposeThresholds(fraudScores, ordinaryScores) {
  const fraud = summarizeDistribution(fraudScores);
  const ordinary = summarizeDistribution(ordinaryScores);

  const hasOverlap = ordinary.max >= fraud.min;
  const separated = !hasOverlap;
  const overlapAmount = hasOverlap ? Number((ordinary.max - fraud.min).toFixed(4)) : 0;

  let medium;
  let high;
  if (separated) {
    const gap = fraud.min - ordinary.max;
    medium = Number((ordinary.max + gap * 0.25).toFixed(2));
    if (medium <= ordinary.max && ordinary.max < 0.99) {
      medium = Number(Math.min(0.99, ordinary.max + 0.01).toFixed(2));
    }
    high = Number((ordinary.max + gap * 0.65).toFixed(2));
    if (high < medium) high = medium;
  } else {
    // Distributions overlap: still place medium strictly above ordinary.max (when < 0.99)
    // and flag the overlap explicitly so it is never treated as clean separation.
    medium = Number(Math.min(0.99, Math.max(0.01, ordinary.max + 0.01)).toFixed(2));
    const candidateHigh = Math.max(medium + 0.02, fraud.mean);
    high = Number(Math.min(0.99, candidateHigh).toFixed(2));
    if (high < medium) high = medium;
  }

  medium = Math.max(0.01, Math.min(0.99, medium));
  high = Math.max(medium, Math.min(0.99, high));

  const overlapWarning = hasOverlap
    ? `Ordinary and fraud-like distributions overlap (ordinary.max=${ordinary.max.toFixed(3)} >= fraud.min=${fraud.min.toFixed(3)}, overlap=${overlapAmount.toFixed(4)}). Thresholds do NOT cleanly separate all probes; manual inspection is required before activating any risk_rule.`
    : null;

  return {
    fraud,
    ordinary,
    separated,
    hasOverlap,
    overlapAmount,
    overlapWarning,
    highSimilarityThreshold: high,
    mediumSimilarityThreshold: medium,
  };
}

export function calibrateAgainstRefs(refCases, refVectors, fraudVectors, ordinaryVectors) {
  const topMatch = (vec) => {
    let best = { score: -Infinity, title: "" };
    for (let i = 0; i < refCases.length; i++) {
      const score = cosineDot(vec, refVectors[i]);
      if (score > best.score) best = { score, title: refCases[i].title };
    }
    return best;
  };
  const fraudScores = fraudVectors.map(topMatch);
  const ordinaryScores = ordinaryVectors.map(topMatch);
  return {
    fraudScores,
    ordinaryScores,
    summary: proposeThresholds(fraudScores, ordinaryScores),
  };
}

export function createSslPool(connectionString) {
  const isLocal =
    /^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1)(:|\/|$)/i.test(connectionString) ||
    /sslmode=disable/i.test(connectionString);
  return new Pool({
    connectionString,
    ...(isLocal ? {} : { ssl: { rejectUnauthorized: false } }),
    max: 2,
    connectionTimeoutMillis: 15_000,
    application_name: "claimguard-bge-migrator",
  });
}

function loadFallbackReferenceJson() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const jsonPath = path.resolve(here, "../../embedding-service/data/reference_cases.json");
  return JSON.parse(fs.readFileSync(jsonPath, "utf8"));
}

function thresholdsMatch(existingDef, proposedHigh, proposedMedium) {
  const h = Number(existingDef?.high_similarity_threshold);
  const m = Number(existingDef?.medium_similarity_threshold);
  return (
    Number.isFinite(h) &&
    Number.isFinite(m) &&
    Math.abs(h - proposedHigh) < 1e-6 &&
    Math.abs(m - proposedMedium) < 1e-6
  );
}

export async function runMigration({
  opts,
  env = process.env,
  fetchImpl = fetch,
  poolFactory = createSslPool,
  log = console.log,
}) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const apiToken = env.CLOUDFLARE_API_TOKEN?.trim();
  if (!accountId || !apiToken) {
    throw new Error("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must be set.");
  }

  const cfCfg = {
    accountId,
    apiToken,
    modelName: env.CLOUDFLARE_EMBEDDING_MODEL?.trim() || DEFAULT_MODEL,
    modelVersion: env.EMBEDDING_MODEL_VERSION?.trim() || DEFAULT_VERSION,
    pooling: resolvePooling(env.CLOUDFLARE_EMBEDDING_POOLING),
  };

  if (!opts.calibrateOnly && !env.DATABASE_URL) {
    throw new Error("DATABASE_URL must be set (or pass --calibrate-only for DB-free calibration).");
  }

  const mode = opts.calibrateOnly ? "CALIBRATE-ONLY" : opts.apply ? "APPLY" : "DRY-RUN (read-only)";
  log(`Mode: ${mode}`);
  log(`Model: ${cfCfg.modelName} (${cfCfg.modelVersion}, pooling=${cfCfg.pooling}, dim=${DIMENSION})`);

  if (opts.calibrateOnly) {
    const refs = loadFallbackReferenceJson();
    const [refVecs, fraudVecs, ordVecs] = await Promise.all([
      embedTextsCloudflare(refs.map((r) => r.description), cfCfg, fetchImpl),
      embedTextsCloudflare(FRAUD_LIKE_PROBES, cfCfg, fetchImpl),
      embedTextsCloudflare(ORDINARY_PROBES, cfCfg, fetchImpl),
    ]);
    const cal = calibrateAgainstRefs(refs, refVecs, fraudVecs, ordVecs);
    printCalibration(cal, opts.ruleVersion, log);
    return { mode, casesRevised: 0, calibration: cal };
  }

  const pool = poolFactory(env.DATABASE_URL);
  const client = await pool.connect();
  try {
    // Pre-flight read-only queries (shared by both dry-run and --apply, BEFORE any transaction).
    const modelRes = await client.query(
      `SELECT model_id FROM embedding_model WHERE model_name = $1 AND model_version = $2 AND dimension = $3`,
      [cfCfg.modelName, cfCfg.modelVersion, DIMENSION]
    );
    const existingModelId = modelRes.rows[0]?.model_id ?? null;

    const adminRes = await client.query(
      `SELECT u.user_id, u.email FROM app_user u JOIN app_role r USING (role_id)
       WHERE r.role_name = 'ADMIN' AND u.is_active
         AND ($1::text IS NULL OR lower(u.email) = lower($1::text))
       ORDER BY u.created_at LIMIT 1`,
      [env.CLAIMGUARD_ADMIN_EMAIL ?? null]
    );
    const admin = adminRes.rows[0] ?? null;

    // Consistent filter across dry-run and apply: active AND confirmed reference cases only.
    const toReviseRes = await client.query(
      `SELECT case_id, title, description, embedding_model_id
       FROM reference_fraud_case
       WHERE is_active AND is_confirmed AND ($1::int IS NULL OR embedding_model_id <> $1::int)
       ORDER BY created_at, case_id`,
      [existingModelId]
    );
    const allActiveConfirmedRes = await client.query(
      `SELECT case_id, title, description, embedding_model_id
       FROM reference_fraud_case
       WHERE is_active AND is_confirmed
       ORDER BY created_at, case_id`
    );
    const existingRuleRes = await client.query(
      `SELECT rule_version, definition, is_active FROM risk_rule WHERE rule_version = $1`,
      [opts.ruleVersion]
    );

    if (!opts.apply) {
      const refsForCal =
        allActiveConfirmedRes.rows.length > 0 ? allActiveConfirmedRes.rows : loadFallbackReferenceJson();
      const [refVecs, fraudVecs, ordVecs] = await Promise.all([
        embedTextsCloudflare(refsForCal.map((r) => r.description), cfCfg, fetchImpl),
        embedTextsCloudflare(FRAUD_LIKE_PROBES, cfCfg, fetchImpl),
        embedTextsCloudflare(ORDINARY_PROBES, cfCfg, fetchImpl),
      ]);
      const cal = calibrateAgainstRefs(refsForCal, refVecs, fraudVecs, ordVecs);
      printCalibration(cal, opts.ruleVersion, log);

      log("\n--- DRY-RUN DATABASE PLAN (no changes executed) ---");
      log(`embedding_model: ${existingModelId ? `already registered (model_id=${existingModelId})` : "would INSERT new row"}`);
      log(`acting ADMIN: ${admin ? `${admin.email} (${admin.user_id})` : "MISSING active ADMIN"}`);
      log(`active & confirmed reference cases needing sp_revise_reference_case: ${toReviseRes.rows.length}`);
      for (const r of toReviseRes.rows) {
        log(`  - ${r.case_id} (model_id=${r.embedding_model_id}) ${r.title}`);
      }
      const existingRule = existingRuleRes.rows[0];
      if (!existingRule) {
        log(`risk_rule '${opts.ruleVersion}': would INSERT with is_active=false (NOT activated automatically)`);
      } else if (
        thresholdsMatch(
          existingRule.definition,
          cal.summary.highSimilarityThreshold,
          cal.summary.mediumSimilarityThreshold
        )
      ) {
        log(`risk_rule '${opts.ruleVersion}': already exists with matching thresholds (is_active=${existingRule.is_active})`);
      } else {
        log(
          `risk_rule '${opts.ruleVersion}': CONFLICT — already exists with different thresholds ` +
            `(existing: high=${existingRule.definition?.high_similarity_threshold}, medium=${existingRule.definition?.medium_similarity_threshold}; ` +
            `proposed: high=${cal.summary.highSimilarityThreshold}, medium=${cal.summary.mediumSimilarityThreshold}). ` +
            `Pass a new --rule-version when running --apply.`
        );
      }
      log("Re-run with --apply to commit inside a single transaction.");
      return { mode, casesToRevise: toReviseRes.rows.length, calibration: cal };
    }

    // --apply mode: generate ALL Cloudflare embeddings BEFORE opening the PostgreSQL transaction.
    if (!admin) throw new Error("No matching active ADMIN user found.");

    const refsForCal =
      allActiveConfirmedRes.rows.length > 0 ? allActiveConfirmedRes.rows : loadFallbackReferenceJson();
    const [newVectors, calRefVecs, fraudVecs, ordVecs] = await Promise.all([
      embedTextsCloudflare(toReviseRes.rows.map((r) => r.description), cfCfg, fetchImpl),
      embedTextsCloudflare(refsForCal.map((r) => r.description), cfCfg, fetchImpl),
      embedTextsCloudflare(FRAUD_LIKE_PROBES, cfCfg, fetchImpl),
      embedTextsCloudflare(ORDINARY_PROBES, cfCfg, fetchImpl),
    ]);
    const cal = calibrateAgainstRefs(refsForCal, calRefVecs, fraudVecs, ordVecs);
    printCalibration(cal, opts.ruleVersion, log);

    const ruleDef = {
      high_similarity_threshold: cal.summary.highSimilarityThreshold,
      medium_similarity_threshold: cal.summary.mediumSimilarityThreshold,
      description: `Calibrated for ${cfCfg.modelName} (${cfCfg.modelVersion}) on the 16-probe calibration sample; review before activating`,
    };

    // Single atomic transaction: DB writes only (zero network calls inside BEGIN...COMMIT).
    await client.query("BEGIN");
    try {
      await client.query(
        `INSERT INTO embedding_model (model_name, model_version, dimension)
         VALUES ($1, $2, $3)
         ON CONFLICT (model_name, model_version) DO NOTHING`,
        [cfCfg.modelName, cfCfg.modelVersion, DIMENSION]
      );
      const lockedModelRes = await client.query(
        `SELECT model_id FROM embedding_model WHERE model_name = $1 AND model_version = $2 AND dimension = $3`,
        [cfCfg.modelName, cfCfg.modelVersion, DIMENSION]
      );
      const modelId = lockedModelRes.rows[0]?.model_id;
      if (!modelId) throw new Error("Failed to register or look up embedding_model row.");

      const revised = [];
      for (let i = 0; i < toReviseRes.rows.length; i++) {
        const row = toReviseRes.rows[i];
        const vecLiteral = JSON.stringify(newVectors[i]);
        const callRes = await client.query(
          `CALL sp_revise_reference_case($1::uuid, $2::uuid, $3::varchar, $4::text, $5::integer, $6::vector, NULL)`,
          [row.case_id, admin.user_id, row.title, row.description, modelId, vecLiteral]
        );
        revised.push({ oldId: row.case_id, newId: callRes.rows[0]?.p_new_case_id, title: row.title });
      }

      const lockedRuleRes = await client.query(
        `SELECT rule_version, definition, is_active FROM risk_rule WHERE rule_version = $1 FOR UPDATE`,
        [opts.ruleVersion]
      );
      const existingRule = lockedRuleRes.rows[0];
      let ruleStatus = "inserted_inactive";
      if (!existingRule) {
        await client.query(
          `INSERT INTO risk_rule (rule_version, definition, is_active, created_by)
           VALUES ($1, $2::jsonb, false, $3)`,
          [opts.ruleVersion, JSON.stringify(ruleDef), admin.user_id]
        );
      } else if (
        thresholdsMatch(
          existingRule.definition,
          cal.summary.highSimilarityThreshold,
          cal.summary.mediumSimilarityThreshold
        )
      ) {
        ruleStatus = "unchanged_matching";
      } else {
        throw new Error(
          `risk_rule '${opts.ruleVersion}' already exists with different thresholds ` +
            `(existing: high=${existingRule.definition?.high_similarity_threshold}, medium=${existingRule.definition?.medium_similarity_threshold}; ` +
            `proposed: high=${cal.summary.highSimilarityThreshold}, medium=${cal.summary.mediumSimilarityThreshold}). ` +
            `Re-run with a new --rule-version so existing rule versions are never silently overwritten or retained with stale thresholds.`
        );
      }

      await client.query("COMMIT");
      log(
        `\nCommitted: model_id=${modelId}, revised=${revised.length} case(s), risk_rule='${opts.ruleVersion}' (${ruleStatus}, is_active=false unless previously active).`
      );
      log("To activate after reviewing calibration scores above, run manually as DB owner/admin:");
      log(
        `  BEGIN; UPDATE risk_rule SET is_active = false WHERE is_active; UPDATE risk_rule SET is_active = true WHERE rule_version = '${opts.ruleVersion}'; COMMIT;`
      );
      return { mode, modelId, revised, ruleStatus, calibration: cal };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    }
  } finally {
    client.release();
    await pool.end();
  }
}

function printCalibration(cal, ruleVersion, log) {
  for (const [label, list, dist] of [
    ["FRAUD-LIKE", cal.fraudScores, cal.summary.fraud],
    ["ORDINARY", cal.ordinaryScores, cal.summary.ordinary],
  ]) {
    log(`\n${label}`);
    for (const s of list) {
      log(`  ${s.score.toFixed(3)}  ${s.title.slice(0, 60)}`);
    }
    log(`  min ${dist.min.toFixed(3)}  max ${dist.max.toFixed(3)}  mean ${dist.mean.toFixed(3)}`);
  }
  if (cal.summary.overlapWarning) {
    log(`\n[OVERLAP WARNING] ${cal.summary.overlapWarning}`);
  }
  log(
    `\nProposed '${ruleVersion}' thresholds (separated=${cal.summary.separated}, inactive until reviewed): high=${cal.summary.highSimilarityThreshold}, medium=${cal.summary.mediumSimilarityThreshold}`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      "Usage: node backend/scripts/migrate_cloudflare_bge.mjs [--calibrate-only | --apply] [--rule-version v3.0-bge-small]"
    );
    process.exit(0);
  }
  runMigration({ opts }).catch((err) => {
    console.error("[migrate_cloudflare_bge]", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
