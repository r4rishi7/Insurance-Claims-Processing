/**
 * Embedding provider client for ClaimGuard (server-only).
 *
 * Provider selection:
 *   1. Cloudflare Workers AI REST API (@cf/baai/bge-small-en-v1.5, 384-dim, cls pooling)
 *      when CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are both configured.
 *   2. FastAPI embedding service (embedding-service/, MiniLM fallback) when Cloudflare
 *      credentials are absent, preserving local development and Render compatibility.
 */
import pool from "@/app/db/pool";
import {
  EMBEDDING_DIMENSION,
  DEFAULT_CLOUDFLARE_MODEL,
  DEFAULT_CLOUDFLARE_VERSION,
  DEFAULT_CLOUDFLARE_POOLING,
  CLOUDFLARE_CHUNK_MAX_CHARS,
  CLOUDFLARE_CHUNK_OVERLAP_CHARS,
  EmbeddingUnavailableError,
  resolveCloudflarePooling,
  chunkText,
  validateAndNormalizeVector,
  meanPoolAndNormalize,
  parseCloudflareEmbeddingResponse,
} from "./embedding_core.mjs";

export type CloudflarePooling = "cls" | "mean";

export interface Embedding {
  modelName: string;
  modelVersion: string;
  dimension: number;
  vector: number[];
}

export {
  EMBEDDING_DIMENSION,
  DEFAULT_CLOUDFLARE_MODEL,
  DEFAULT_CLOUDFLARE_VERSION,
  DEFAULT_CLOUDFLARE_POOLING,
  CLOUDFLARE_CHUNK_MAX_CHARS,
  CLOUDFLARE_CHUNK_OVERLAP_CHARS,
  EmbeddingUnavailableError,
  resolveCloudflarePooling,
  chunkText,
  validateAndNormalizeVector,
  meanPoolAndNormalize,
  parseCloudflareEmbeddingResponse,
};

const TIMEOUT_MS = 30_000;

function serviceUrl(): string {
  // Resolution priority (Render-compatible, local-safe):
  //   1. EMBEDDING_SERVICE_URL — explicit full URL, used if set.
  //   2. EMBEDDING_SERVICE_HOST — auto-wired by render.yaml fromService hostport
  //      (returns "hostname:port" with no scheme); we prepend "http://".
  //   3. Local fallback: http://127.0.0.1:8001
  const url =
    process.env.EMBEDDING_SERVICE_URL ??
    (process.env.EMBEDDING_SERVICE_HOST
      ? `http://${process.env.EMBEDDING_SERVICE_HOST}`
      : "http://127.0.0.1:8001");
  return url.replace(/\/+$/, "");
}

async function embedWithCloudflare(
  text: string,
  accountId: string,
  apiToken: string
): Promise<Embedding> {
  const chunks = chunkText(text);
  const modelName = process.env.CLOUDFLARE_EMBEDDING_MODEL?.trim() || DEFAULT_CLOUDFLARE_MODEL;
  const modelVersion = process.env.EMBEDDING_MODEL_VERSION?.trim() || DEFAULT_CLOUDFLARE_VERSION;
  const pooling = resolveCloudflarePooling(process.env.CLOUDFLARE_EMBEDDING_POOLING);

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${modelName}`;

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: chunks, pooling }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (err) {
    const reason =
      err instanceof Error && err.name === "TimeoutError"
        ? `no response within ${TIMEOUT_MS / 1000} s`
        : "connection failed";
    throw new EmbeddingUnavailableError(`Cloudflare Workers AI unavailable (${reason})`);
  }

  if (!res.ok) {
    const suffix = res.status === 429 ? " (daily quota or rate limit exceeded)" : "";
    throw new EmbeddingUnavailableError(`Cloudflare Workers AI returned HTTP ${res.status}${suffix}`);
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new EmbeddingUnavailableError("Cloudflare Workers AI returned invalid JSON");
  }

  return parseCloudflareEmbeddingResponse(body, modelName, modelVersion, chunks.length);
}

async function embedWithFastApi(text: string): Promise<Embedding> {
  let res: Response;
  try {
    res = await fetch(`${serviceUrl()}/embed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (err) {
    const reason =
      err instanceof Error && err.name === "TimeoutError"
        ? `no response within ${TIMEOUT_MS / 1000} s`
        : "connection failed";
    throw new EmbeddingUnavailableError(`embedding service unavailable (${reason})`);
  }
  if (!res.ok) {
    throw new EmbeddingUnavailableError(`embedding service returned HTTP ${res.status}`);
  }
  const body = (await res.json()) as {
    model_name?: unknown;
    model_version?: unknown;
    dimension?: unknown;
    embedding?: unknown;
  };
  if (typeof body.model_name !== "string" || typeof body.model_version !== "string") {
    throw new EmbeddingUnavailableError("embedding service returned an invalid vector");
  }
  const vector = validateAndNormalizeVector(body.embedding, "embedding service");
  return {
    modelName: body.model_name,
    modelVersion: body.model_version,
    dimension: vector.length,
    vector,
  };
}

export async function embedText(text: string): Promise<Embedding> {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();

  if (accountId && apiToken) {
    return embedWithCloudflare(text, accountId, apiToken);
  }
  if (accountId || apiToken) {
    throw new EmbeddingUnavailableError(
      "Cloudflare Workers AI configuration incomplete (set both CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN)"
    );
  }
  if (
    process.env.VERCEL === "1" &&
    !process.env.EMBEDDING_SERVICE_URL?.trim() &&
    !process.env.EMBEDDING_SERVICE_HOST?.trim()
  ) {
    throw new EmbeddingUnavailableError(
      "Cloudflare Workers AI credentials are required in Vercel (set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN)"
    );
  }
  return embedWithFastApi(text);
}

/** pgvector text literal, e.g. "[0.1,0.2,...]"; pass as a parameter and cast with ::vector. */
export function toPgVector(vector: number[]): string {
  return JSON.stringify(vector);
}

/**
 * The embedding_model row for the provider's model. Returns null when it is not registered:
 * screening must then FAIL, because comparing against another model's vectors is meaningless.
 * Models are registered by the reference-case seed or migration script.
 */
export async function findModelId(e: Embedding): Promise<number | null> {
  const { rows } = await pool.query<{ model_id: number }>(
    `SELECT model_id FROM embedding_model
     WHERE model_name = $1 AND model_version = $2 AND dimension = $3`,
    [e.modelName, e.modelVersion, e.dimension]
  );
  return rows[0]?.model_id ?? null;
}
