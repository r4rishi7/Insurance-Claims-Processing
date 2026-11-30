export const EMBEDDING_DIMENSION: 384;
export const DEFAULT_CLOUDFLARE_MODEL: string;
export const DEFAULT_CLOUDFLARE_VERSION: string;
export const DEFAULT_CLOUDFLARE_POOLING: "cls";
export const CLOUDFLARE_CHUNK_MAX_CHARS: number;
export const CLOUDFLARE_CHUNK_OVERLAP_CHARS: number;

export type CloudflarePooling = "cls" | "mean";

export interface Embedding {
  modelName: string;
  modelVersion: string;
  dimension: number;
  vector: number[];
}

export class EmbeddingUnavailableError extends Error {
  constructor(message: string);
}

export function resolveCloudflarePooling(raw: string | undefined): CloudflarePooling;
export function chunkText(text: string, maxChars?: number, overlapChars?: number): string[];
export function validateAndNormalizeVector(raw: unknown, sourceLabel?: string): number[];
export function meanPoolAndNormalize(vectors: unknown[], sourceLabel?: string): number[];
export function parseCloudflareEmbeddingResponse(
  body: unknown,
  modelName: string,
  modelVersion: string,
  expectedCount?: number
): Embedding;
