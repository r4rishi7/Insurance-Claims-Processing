import type { PoolConfig } from "pg";

export interface BuiltPgSslConfig {
  connectionString: string;
  ssl: PoolConfig["ssl"];
  mode: "disabled" | "verified-ca" | "verify-full" | "verify-ca" | "tls-no-verify" | "default";
}

export function buildPgPoolConfig(
  connectionString: string,
  env?: Record<string, string | undefined>,
  options?: { silent?: boolean }
): BuiltPgSslConfig;
