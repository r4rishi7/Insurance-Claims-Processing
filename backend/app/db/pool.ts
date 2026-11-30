import { Pool } from "pg";
import { buildPgPoolConfig } from "./ssl.mjs";

// Singleton pool — reused across all API route invocations in the same
// Node.js process. Next.js dev mode hot-reloads modules, so we store the
// pool on the global object to avoid exhausting connections on every edit.
declare global {
  // eslint-disable-next-line no-var
  var __pgPool: Pool | undefined;
}

function createPool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is not set. " +
        "Add it to backend/.env.local before starting the server."
    );
  }
  const { connectionString: resolvedConnectionString, ssl } = buildPgPoolConfig(
    connectionString,
    process.env
  );

  const pool = new Pool({
    connectionString: resolvedConnectionString,
    ...(ssl !== undefined ? { ssl } : {}),
    // Keep per-instance connections low on serverless platforms (Vercel + Supavisor).
    max: process.env.VERCEL === "1" ? 3 : 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    application_name: "claimguard-web",
  });
  pool.on("error", (err) => {
    console.error("[pg pool] Unexpected error on idle client:", err);
  });
  return pool;
}

// Created on first use, not on import, so `next build` works without a database.
function getPool(): Pool {
  return (global.__pgPool ??= createPool());
}

const pool = {
  query: ((...args: unknown[]) =>
    (getPool().query as (...a: unknown[]) => unknown)(...args)) as Pool["query"],
  connect: () => getPool().connect(),
};

export default pool;
