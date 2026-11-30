import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { buildPgPoolConfig } from "../app/db/ssl.mjs";

const require = createRequire(import.meta.url);
const ConnectionParameters = require("pg/lib/connection-parameters");

test("localhost and 127.0.0.1 preserve SSL-free development connections", () => {
  for (const url of [
    "postgresql://claimguard_web:pw@localhost:5433/claimguard_demo",
    "postgresql://claimguard_web:pw@127.0.0.1:5433/claimguard_demo?sslmode=require",
  ]) {
    const cfg = buildPgPoolConfig(url, { VERCEL: "1" }, { silent: true });
    assert.equal(cfg.mode, "disabled");
    assert.equal(cfg.ssl, undefined);
    const cp = new ConnectionParameters({
      connectionString: cfg.connectionString,
      ...(cfg.ssl !== undefined ? { ssl: cfg.ssl } : {}),
    });
    assert.equal(cp.host, url.includes("127.0.0.1") ? "127.0.0.1" : "localhost");
  }
});

test("Supabase sslmode=require without CA strips sslmode so pg does not overwrite rejectUnauthorized=false", () => {
  const url =
    "postgresql://claimguard_web.proj:pw@aws-1-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require";
  const cfg = buildPgPoolConfig(url, { VERCEL: "1" }, { silent: true });
  assert.equal(cfg.mode, "tls-no-verify");
  assert.deepEqual(cfg.ssl, { rejectUnauthorized: false });
  assert.ok(!cfg.connectionString.includes("sslmode="));

  // Verify pg's internal ConnectionParameters honors our ssl object instead of overwriting it.
  const cp = new ConnectionParameters({
    connectionString: cfg.connectionString,
    ssl: cfg.ssl,
  });
  assert.deepEqual(cp.ssl, { rejectUnauthorized: false });
});

test("Supabase connection with inline DATABASE_SSL_CA enforces rejectUnauthorized=true", () => {
  const fakeCa = "-----BEGIN CERTIFICATE-----\\nTESTCA\\n-----END CERTIFICATE-----";
  const url =
    "postgresql://claimguard_web.proj:pw@aws-1-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require";
  const cfg = buildPgPoolConfig(url, { DATABASE_SSL_CA: fakeCa }, { silent: true });
  assert.equal(cfg.mode, "verified-ca");
  assert.equal(cfg.ssl.rejectUnauthorized, true);
  assert.ok(cfg.ssl.ca.includes("\nTESTCA\n"));

  const cp = new ConnectionParameters({
    connectionString: cfg.connectionString,
    ssl: cfg.ssl,
  });
  assert.equal(cp.ssl.rejectUnauthorized, true);
  assert.ok(cp.ssl.ca.includes("TESTCA"));
});

test("Supabase connection with DATABASE_SSL_CA_FILE reads CA and enforces strict verification", () => {
  const tmpFile = path.join(os.tmpdir(), `cg-test-ca-${Date.now()}.crt`);
  fs.writeFileSync(tmpFile, "-----BEGIN CERTIFICATE-----\nFILECA\n-----END CERTIFICATE-----\n");
  try {
    const url =
      "postgresql://claimguard_web.proj:pw@aws-1-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require";
    const cfg = buildPgPoolConfig(url, { DATABASE_SSL_CA_FILE: tmpFile }, { silent: true });
    assert.equal(cfg.mode, "verified-ca");
    assert.equal(cfg.ssl.rejectUnauthorized, true);
    assert.ok(cfg.ssl.ca.includes("FILECA"));
  } finally {
    fs.unlinkSync(tmpFile);
  }
});

test("explicit sslmode=verify-full is never downgraded to rejectUnauthorized=false", () => {
  const url =
    "postgresql://claimguard_web.proj:pw@aws-1-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=verify-full";
  const cfg = buildPgPoolConfig(url, { VERCEL: "1" }, { silent: true });
  assert.equal(cfg.mode, "verify-full");
  assert.equal(cfg.ssl.rejectUnauthorized, true);

  const cp = new ConnectionParameters({
    connectionString: cfg.connectionString,
    ssl: cfg.ssl,
  });
  assert.equal(cp.ssl.rejectUnauthorized, true);
});

test("sslmode=disable turns off SSL even for remote hosts", () => {
  const url = "postgresql://user:pw@example.internal:5432/db?sslmode=disable";
  const cfg = buildPgPoolConfig(url, { RENDER: "true" }, { silent: true });
  assert.equal(cfg.mode, "disabled");
  assert.equal(cfg.ssl, undefined);
});

test("non-cloud unknown hosts do not silently receive rejectUnauthorized=false", () => {
  const url = "postgresql://user:pw@custom-db.example.com:5432/db";
  const cfg = buildPgPoolConfig(url, {}, { silent: true });
  assert.equal(cfg.mode, "default");
  assert.equal(cfg.ssl, undefined);
});
