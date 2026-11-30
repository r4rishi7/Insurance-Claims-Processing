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

export const EMBEDDING_DIMENSION = 384;
const TIMEOUT_MS = 30_000;

export const DEFAULT_CLOUDFLARE_MODEL = "@cf/baai/bge-small-en-v1.5";
export const DEFAULT_CLOUDFLARE_VERSION = "cls-normalized-v1";
export const DEFAULT_CLOUDFLARE_POOLING = "cls";
export const CLOUDFLARE_CHUNK_MAX_CHARS = 1400;
export const CLOUDFLARE_CHUNK_OVERLAP_CHARS = 150;

export type CloudflarePooling = "cls" | "mean";

export interface Embedding {
  modelName: string;
  modelVersion: string;
  dimension: number;
  vector: number[];
}

/** Thrown when the embedding provider is down, slow, misconfigured, or returns invalid output. */
export class EmbeddingUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddingUnavailableError";
  }
}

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

/** Validates Cloudflare pooling strictly; only "cls" and "mean" are accepted. */
export function resolveCloudflarePooling(raw: string | undefined): CloudflarePooling {
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_CLOUDFLARE_POOLING;
  }
  const value = raw.trim();
  if (value === "cls" || value === "mean") {
    return value;
  }
  throw new EmbeddingUnavailableError(
    `invalid CLOUDFLARE_EMBEDDING_POOLING "${value}" (expected "cls" or "mean")`
  );
}

/**
 * Splits text into bounded overlapping chunks so no chunk exceeds BGE's 512-token limit.
 * Short texts (<= maxChars) return as a single-element array untouched.
 */
export function chunkText(
  text: string,
  maxChars = CLOUDFLARE_CHUNK_MAX_CHARS,
  overlapChars = CLOUDFLARE_CHUNK_OVERLAP_CHARS
): string[] {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new EmbeddingUnavailableError("embedding text must not be blank");
  }
  if (maxChars <= overlapChars || overlapChars < 0) {
    throw new Error("invalid chunking configuration");
  }
  if (trimmed.length <= maxChars) {
    return [trimmed];
  }

  const chunks: string[] = [];
  let start = 0;
  while (start < trimmed.length) {
    let end = Math.min(start + maxChars, trimmed.length);
    if (end < trimmed.length) {
      const minBreak = start + Math.floor(maxChars * 0.75);
      const lastSpace = trimmed.lastIndexOf(" ", end);
      if (lastSpace > minBreak) {
        end = lastSpace;
      }
    }
    const piece = trimmed.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= trimmed.length) break;
    const nextStart = Math.max(start + 1, end - overlapChars);
    start = nextStart;
  }
  return chunks;
}

/**
 * Validates a 384-dim finite numeric vector with non-zero L2 norm and returns
 * its unit-length normalized copy so cosine similarity matches dot product.
 */
export function validateAndNormalizeVector(raw: unknown, sourceLabel: string): number[] {
  if (
    !Array.isArray(raw) ||
    raw.length !== EMBEDDING_DIMENSION ||
    !raw.every((x) => typeof x === "number" && Number.isFinite(x))
  ) {
    throw new EmbeddingUnavailableError(`${sourceLabel} returned an invalid vector`);
  }
  let sumSq = 0;
  for (const x of raw) {
    sumSq += x * x;
  }
  const norm = Math.sqrt(sumSq);
  if (!Number.isFinite(norm) || norm <= 0) {
    throw new EmbeddingUnavailableError(`${sourceLabel} returned a zero-norm vector`);
  }
  return raw.map((x) => x / norm);
}

/** Mean-pools one or more normalized chunk vectors and L2-normalizes the result. */
export function meanPoolAndNormalize(vectors: unknown[], sourceLabel: string): number[] {
  if (vectors.length === 0) {
    throw new EmbeddingUnavailableError(`${sourceLabel} returned no embedding vectors`);
  }
  const normalizedChunks = vectors.map((v) => validateAndNormalizeVector(v, sourceLabel));
  if (normalizedChunks.length === 1) {
    return normalizedChunks[0];
  }
  const pooled = new Array<number>(EMBEDDING_DIMENSION).fill(0);
  for (const vec of normalizedChunks) {
    for (let i = 0; i < EMBEDDING_DIMENSION; i++) {
      pooled[i] += vec[i];
    }
  }
  for (let i = 0; i < EMBEDDING_DIMENSION; i++) {
    pooled[i] /= normalizedChunks.length;
  }
  return validateAndNormalizeVector(pooled, sourceLabel);
}

/** Validates and extracts a mean-pooled 384-dim normalized vector from Cloudflare Workers AI JSON. */
export function parseCloudflareEmbeddingResponse(
  body: unknown,
  modelName: string,
  modelVersion: string,
  expectedCount = 1
): Embedding {
  const payload = body as {
    success?: unknown;
    result?: { shape?: unknown; data?: unknown };
  } | null;

  if (!payload || typeof payload !== "object" || payload.success === false) {
    throw new EmbeddingUnavailableError("Cloudflare Workers AI returned an unsuccessful response");
  }

  const shape = payload.result?.shape;
  if (shape !== undefined) {
    if (
      !Array.isArray(shape) ||
      shape.length !== 2 ||
      typeof shape[0] !== "number" ||
      shape[0] !== expectedCount ||
      shape[1] !== EMBEDDING_DIMENSION
    ) {
      throw new EmbeddingUnavailableError("Cloudflare Workers AI returned an unexpected shape");
    }
  }

  const data = payload.result?.data;
  if (!Array.isArray(data) || data.length !== expectedCount) {
    throw new EmbeddingUnavailableError("Cloudflare Workers AI returned unexpected embedding count");
  }

  const vector = meanPoolAndNormalize(data, "Cloudflare Workers AI");
  return {
    modelName,
    modelVersion,
    dimension: EMBEDDING_DIMENSION,
    vector,
  };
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
