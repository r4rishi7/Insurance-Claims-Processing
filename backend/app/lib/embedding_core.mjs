export const EMBEDDING_DIMENSION = 384;
export const DEFAULT_CLOUDFLARE_MODEL = "@cf/baai/bge-small-en-v1.5";
export const DEFAULT_CLOUDFLARE_VERSION = "cls-normalized-v1";
export const DEFAULT_CLOUDFLARE_POOLING = "cls";
export const CLOUDFLARE_CHUNK_MAX_CHARS = 1400;
export const CLOUDFLARE_CHUNK_OVERLAP_CHARS = 150;

export class EmbeddingUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = "EmbeddingUnavailableError";
  }
}

/** Validates Cloudflare pooling strictly; only "cls" and "mean" are accepted. */
export function resolveCloudflarePooling(raw) {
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
  text,
  maxChars = CLOUDFLARE_CHUNK_MAX_CHARS,
  overlapChars = CLOUDFLARE_CHUNK_OVERLAP_CHARS
) {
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

  const chunks = [];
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
    start = Math.max(start + 1, end - overlapChars);
  }
  return chunks;
}

/**
 * Validates a 384-dim finite numeric vector with non-zero L2 norm and returns
 * its unit-length normalized copy so cosine similarity matches dot product.
 */
export function validateAndNormalizeVector(raw, sourceLabel = "embedding provider") {
  if (
    !Array.isArray(raw) ||
    raw.length !== EMBEDDING_DIMENSION ||
    !raw.every((x) => typeof x === "number" && Number.isFinite(x))
  ) {
    throw new EmbeddingUnavailableError(`${sourceLabel} returned an invalid vector`);
  }
  let sumSq = 0;
  for (const x of raw) sumSq += x * x;
  const norm = Math.sqrt(sumSq);
  if (!Number.isFinite(norm) || norm <= 0) {
    throw new EmbeddingUnavailableError(`${sourceLabel} returned a zero-norm vector`);
  }
  return raw.map((x) => x / norm);
}

/** Mean-pools one or more normalized chunk vectors and L2-normalizes the result. */
export function meanPoolAndNormalize(vectors, sourceLabel = "embedding provider") {
  if (vectors.length === 0) {
    throw new EmbeddingUnavailableError(`${sourceLabel} returned no embedding vectors`);
  }
  const normalizedChunks = vectors.map((v) => validateAndNormalizeVector(v, sourceLabel));
  if (normalizedChunks.length === 1) {
    return normalizedChunks[0];
  }
  const pooled = new Array(EMBEDDING_DIMENSION).fill(0);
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
  body,
  modelName,
  modelVersion,
  expectedCount = 1
) {
  if (!body || typeof body !== "object" || body.success === false) {
    throw new EmbeddingUnavailableError("Cloudflare Workers AI returned an unsuccessful response");
  }

  const shape = body.result?.shape;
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

  const data = body.result?.data;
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
