import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chunkText,
  meanPoolAndNormalize,
  parseCloudflareEmbeddingResponse,
  resolveCloudflarePooling,
  EmbeddingUnavailableError,
} from "../app/lib/embedding_core.mjs";
import {
  parseArgs,
  proposeThresholds,
  runMigration,
} from "../scripts/migrate_cloudflare_bge.mjs";

test("chunkText keeps short descriptions single-chunk and bounds long descriptions with overlap", () => {
  const short = "Minor collision damaged bumper and headlamp.";
  assert.deepEqual(chunkText(short), [short]);

  const long =
    "Vehicle collision at highway junction with workshop invoice discrepancy and missing dashcam logs. ".repeat(
      48
    );
  const chunks = chunkText(long);
  assert.ok(chunks.length >= 3);
  for (const chunk of chunks) {
    assert.ok(chunk.length > 0 && chunk.length <= 1400);
  }
});

test("meanPoolAndNormalize and parseCloudflareEmbeddingResponse produce unit-norm 384-dim vectors", () => {
  const v1 = Array.from({ length: 384 }, (_, i) => (i === 0 ? 10 : 0));
  const v2 = Array.from({ length: 384 }, (_, i) => (i === 1 ? 10 : 0));
  const pooled = meanPoolAndNormalize([v1, v2], "test");
  assert.equal(pooled.length, 384);
  const norm = Math.sqrt(pooled.reduce((s, x) => s + x * x, 0));
  assert.ok(Math.abs(norm - 1) < 1e-9);
  assert.ok(Math.abs(pooled[0] - Math.SQRT1_2) < 1e-9);

  const parsed = parseCloudflareEmbeddingResponse(
    { success: true, result: { shape: [2, 384], data: [v1, v2] } },
    "@cf/baai/bge-small-en-v1.5",
    "cls-normalized-v1",
    2
  );
  assert.equal(parsed.dimension, 384);
  assert.equal(parsed.modelName, "@cf/baai/bge-small-en-v1.5");
  assert.equal(parsed.modelVersion, "cls-normalized-v1");

  assert.throws(
    () => parseCloudflareEmbeddingResponse({ success: false, result: { data: [v1] } }, "m", "v", 1),
    EmbeddingUnavailableError
  );
  assert.throws(
    () =>
      parseCloudflareEmbeddingResponse(
        { success: true, result: { shape: [1, 383], data: [v1.slice(0, 383)] } },
        "m",
        "v",
        1
      ),
    EmbeddingUnavailableError
  );
  assert.throws(
    () =>
      parseCloudflareEmbeddingResponse(
        { success: true, result: { data: [new Array(384).fill(0)] } },
        "m",
        "v",
        1
      ),
    EmbeddingUnavailableError
  );
});

test("resolveCloudflarePooling accepts only cls/mean and parseArgs rejects unsafe ruleVersion", () => {
  assert.equal(resolveCloudflarePooling(undefined), "cls");
  assert.equal(resolveCloudflarePooling("mean"), "mean");
  assert.throws(() => resolveCloudflarePooling("CLS"), EmbeddingUnavailableError);
  assert.throws(() => resolveCloudflarePooling("avg"), EmbeddingUnavailableError);

  assert.throws(() => parseArgs(["--rule-version", "bad'quote"]), /Invalid --rule-version/);
  assert.throws(() => parseArgs(["--rule-version", "has space"]), /Invalid --rule-version/);
});

test("proposeThresholds detects overlap and keeps medium strictly above ordinary.max", () => {
  const clean = proposeThresholds(
    [{ score: 0.78 }, { score: 0.85 }],
    [{ score: 0.42 }, { score: 0.60 }]
  );
  assert.equal(clean.hasOverlap, false);
  assert.equal(clean.separated, true);
  assert.equal(clean.overlapWarning, null);
  assert.ok(clean.mediumSimilarityThreshold > 0.60);
  assert.ok(clean.highSimilarityThreshold >= clean.mediumSimilarityThreshold);

  const overlap = proposeThresholds(
    [{ score: 0.58 }, { score: 0.76 }],
    [{ score: 0.48 }, { score: 0.65 }]
  );
  assert.equal(overlap.hasOverlap, true);
  assert.equal(overlap.separated, false);
  assert.ok(overlap.overlapWarning.includes("overlap"));
  assert.ok(overlap.mediumSimilarityThreshold > 0.65);
  assert.ok(overlap.highSimilarityThreshold >= overlap.mediumSimilarityThreshold);
});

function makeMockDb({ failSecondRevise = false, preExistingRule = null } = {}) {
  const state = {
    modelId: null,
    cases: [
      {
        case_id: "c1",
        title: "Case 1",
        description: "Staged rear end collision",
        is_active: true,
        is_confirmed: true,
        embedding_model_id: 2,
      },
      {
        case_id: "c2",
        title: "Case 2",
        description: "Inflated repair bill",
        is_active: true,
        is_confirmed: true,
        embedding_model_id: 2,
      },
      {
        case_id: "c3",
        title: "Unconfirmed",
        description: "Unconfirmed pattern",
        is_active: true,
        is_confirmed: false,
        embedding_model_id: 2,
      },
    ],
    rules: preExistingRule ? [preExistingRule] : [],
  };
  let txSnapshot = null;
  let inTx = false;
  const sqlLog = [];
  const fetchDuringTx = [];

  const client = {
    async query(sql, params = []) {
      const s = sql.trim();
      const kw = s.split(/\s+/)[0].toUpperCase();
      sqlLog.push({ kw, inTx });
      if (kw === "BEGIN") {
        inTx = true;
        txSnapshot = structuredClone(state);
        return { rows: [] };
      }
      if (kw === "COMMIT") {
        inTx = false;
        txSnapshot = null;
        return { rows: [] };
      }
      if (kw === "ROLLBACK") {
        if (txSnapshot) Object.assign(state, txSnapshot);
        inTx = false;
        txSnapshot = null;
        return { rows: [] };
      }
      if (s.startsWith("INSERT INTO embedding_model")) {
        if (state.modelId === null) state.modelId = 99;
        return { rows: [] };
      }
      if (s.includes("FROM embedding_model")) {
        return { rows: state.modelId ? [{ model_id: state.modelId }] : [] };
      }
      if (s.includes("FROM app_user")) {
        return { rows: [{ user_id: "a1000000-0000-0000-0000-000000000001", email: "admin@test" }] };
      }
      if (s.includes("FROM reference_fraud_case")) {
        assert.ok(s.includes("is_active AND is_confirmed"));
        if (s.includes("<>")) {
          const targetId = params[0];
          return {
            rows: state.cases.filter(
              (c) =>
                c.is_active &&
                c.is_confirmed &&
                (targetId === null || c.embedding_model_id !== targetId)
            ),
          };
        }
        return { rows: state.cases.filter((c) => c.is_active && c.is_confirmed) };
      }
      if (s.startsWith("CALL sp_revise_reference_case")) {
        const [oldId, , title, description, modelId] = params;
        if (failSecondRevise && oldId === "c2") throw new Error("simulated DB failure");
        state.cases.find((c) => c.case_id === oldId).is_active = false;
        const newId = `new-${oldId}`;
        state.cases.push({
          case_id: newId,
          title,
          description,
          is_active: true,
          is_confirmed: true,
          embedding_model_id: modelId,
        });
        return { rows: [{ p_new_case_id: newId }] };
      }
      if (s.includes("FROM risk_rule")) {
        return { rows: state.rules.filter((r) => r.rule_version === params[0]) };
      }
      if (s.startsWith("INSERT INTO risk_rule")) {
        const [rule_version, defJson] = params;
        state.rules.push({ rule_version, definition: JSON.parse(defJson), is_active: false });
        return { rows: [] };
      }
      throw new Error(`Unhandled SQL in mock: ${s}`);
    },
    release() {},
  };

  const mockFetch = async (_url, init) => {
    if (inTx) fetchDuringTx.push(true);
    const parsed = JSON.parse(init.body);
    const data = parsed.text.map((_, idx) =>
      Array.from({ length: 384 }, (__, d) => (d === idx % 384 ? 1 : 0.02))
    );
    return new Response(JSON.stringify({ success: true, result: { data } }), { status: 200 });
  };

  return {
    state,
    sqlLog,
    fetchDuringTx,
    mockFetch,
    poolFactory: () => ({ connect: async () => client, end: async () => {} }),
  };
}

const baseEnv = {
  CLOUDFLARE_ACCOUNT_ID: "acct-test",
  CLOUDFLARE_API_TOKEN: "tok-test",
  DATABASE_URL: "postgresql://user:pw@localhost:5433/fake",
};

test("migration dry-run executes SELECT-only and --apply is transactional, idempotent, and rejects stale rule conflicts", async () => {
  const dryDb = makeMockDb();
  const dryRes = await runMigration({
    opts: parseArgs([]),
    env: baseEnv,
    fetchImpl: dryDb.mockFetch,
    poolFactory: dryDb.poolFactory,
    log: () => {},
  });
  assert.equal(dryRes.casesToRevise, 2);
  assert.ok(dryDb.sqlLog.every((e) => e.kw === "SELECT"));

  const failDb = makeMockDb({ failSecondRevise: true });
  await assert.rejects(
    () =>
      runMigration({
        opts: parseArgs(["--apply"]),
        env: baseEnv,
        fetchImpl: failDb.mockFetch,
        poolFactory: failDb.poolFactory,
        log: () => {},
      }),
    /simulated DB failure/
  );
  assert.equal(failDb.fetchDuringTx.length, 0);
  assert.ok(failDb.sqlLog.some((e) => e.kw === "ROLLBACK"));
  assert.equal(failDb.state.modelId, null);

  const applyDb = makeMockDb();
  const firstRun = await runMigration({
    opts: parseArgs(["--apply"]),
    env: baseEnv,
    fetchImpl: applyDb.mockFetch,
    poolFactory: applyDb.poolFactory,
    log: () => {},
  });
  assert.equal(applyDb.fetchDuringTx.length, 0);
  assert.equal(firstRun.revised.length, 2);
  assert.equal(applyDb.state.rules[0].is_active, false);

  const repeatRun = await runMigration({
    opts: parseArgs(["--apply"]),
    env: baseEnv,
    fetchImpl: applyDb.mockFetch,
    poolFactory: applyDb.poolFactory,
    log: () => {},
  });
  assert.equal(repeatRun.revised.length, 0);
  assert.equal(repeatRun.ruleStatus, "unchanged_matching");

  const conflictDb = makeMockDb({
    preExistingRule: {
      rule_version: "v3.0-bge-small",
      definition: { high_similarity_threshold: 0.11, medium_similarity_threshold: 0.05 },
      is_active: false,
    },
  });
  await assert.rejects(
    () =>
      runMigration({
        opts: parseArgs(["--apply"]),
        env: baseEnv,
        fetchImpl: conflictDb.mockFetch,
        poolFactory: conflictDb.poolFactory,
        log: () => {},
      }),
    /already exists with different thresholds/
  );
  assert.ok(conflictDb.sqlLog.some((e) => e.kw === "ROLLBACK"));
});
