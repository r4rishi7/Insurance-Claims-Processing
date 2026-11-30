import fs from "node:fs";

const CLOUD_HOST_RE = /render\.com|dpg-|supabase\.co|pooler\.supabase\.com/i;
const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|::1|\[::1\])$/i;

let warnedUnverifiedCloudTls = false;

function readCaFromEnv(env, url) {
  const inlineCa = env.DATABASE_SSL_CA?.trim();
  if (inlineCa) {
    return inlineCa.replace(/\\n/g, "\n");
  }
  const caPath =
    env.DATABASE_SSL_CA_FILE?.trim() ||
    env.PGSSLROOTCERT?.trim() ||
    url?.searchParams.get("sslrootcert")?.trim();
  if (caPath) {
    return fs.readFileSync(caPath, "utf8");
  }
  return null;
}

/**
 * Builds a `pg` Pool configuration that:
 *   1. Keeps localhost / 127.0.0.1 / sslmode=disable SSL-free.
 *   2. Uses strict CA verification (`rejectUnauthorized: true`) whenever a CA
 *      certificate (DATABASE_SSL_CA, DATABASE_SSL_CA_FILE, PGSSLROOTCERT, or
 *      sslrootcert) or `sslmode=verify-full` / `verify-ca` is provided.
 *   3. Strips `sslmode=require` / `prefer` / `no-verify` from `connectionString`
 *      before passing to `pg` so `pg-connection-string` (`Object.assign`) does
 *      not overwrite our explicit `ssl` object with `rejectUnauthorized: true`.
 *   4. Only for recognized cloud connections without a CA cert, enables TLS with
 *      `rejectUnauthorized: false` (never globally via NODE_TLS_REJECT_UNAUTHORIZED).
 */
export function buildPgPoolConfig(connectionString, env = process.env, options = {}) {
  if (!connectionString || typeof connectionString !== "string") {
    throw new Error("DATABASE_URL is not set.");
  }

  let parsedUrl = null;
  try {
    parsedUrl = new URL(connectionString);
  } catch {
    throw new Error("DATABASE_URL is not a valid PostgreSQL URL.");
  }

  const hostname = parsedUrl.hostname;
  const sslMode = parsedUrl.searchParams.get("sslmode")?.toLowerCase() ?? null;
  const isLocalHost = LOCAL_HOST_RE.test(hostname);

  if (isLocalHost || sslMode === "disable") {
    return {
      connectionString,
      ssl: undefined,
      mode: "disabled",
    };
  }

  const ca = readCaFromEnv(env, parsedUrl);

  // Respect explicit strict verification modes if requested in URL.
  if (sslMode === "verify-full" || sslMode === "verify-ca") {
    const cleanUrl = new URL(connectionString);
    cleanUrl.searchParams.delete("sslmode");
    cleanUrl.searchParams.delete("uselibpqcompat");
    cleanUrl.searchParams.delete("sslrootcert");
    return {
      connectionString: cleanUrl.toString(),
      ssl: {
        ...(ca ? { ca } : {}),
        rejectUnauthorized: true,
        ...(sslMode === "verify-ca" ? { checkServerIdentity: () => undefined } : {}),
      },
      mode: sslMode,
    };
  }

  const isCloudTarget =
    env.RENDER === "true" ||
    env.VERCEL === "1" ||
    CLOUD_HOST_RE.test(hostname) ||
    sslMode === "require" ||
    sslMode === "prefer" ||
    sslMode === "no-verify";

  if (!isCloudTarget) {
    return {
      connectionString,
      ssl: ca ? { ca, rejectUnauthorized: true } : undefined,
      mode: ca ? "verified-ca" : "default",
    };
  }

  // Strip sslmode so pg-connection-string cannot overwrite `ssl` below.
  const cleanUrl = new URL(connectionString);
  cleanUrl.searchParams.delete("sslmode");
  cleanUrl.searchParams.delete("uselibpqcompat");
  cleanUrl.searchParams.delete("sslrootcert");

  if (ca) {
    return {
      connectionString: cleanUrl.toString(),
      ssl: { ca, rejectUnauthorized: true },
      mode: "verified-ca",
    };
  }

  if (!options.silent && !warnedUnverifiedCloudTls && env.NODE_ENV !== "test") {
    warnedUnverifiedCloudTls = true;
    console.warn(
      "[db ssl] Connecting to cloud PostgreSQL over TLS without a custom CA certificate " +
        "(rejectUnauthorized: false). Set DATABASE_SSL_CA or DATABASE_SSL_CA_FILE (e.g. Supabase prod-ca-2021.crt) " +
        "for strict CA verification."
    );
  }

  return {
    connectionString: cleanUrl.toString(),
    ssl: { rejectUnauthorized: false },
    mode: "tls-no-verify",
  };
}
