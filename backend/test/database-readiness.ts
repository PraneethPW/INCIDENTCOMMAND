import { test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {
  createReadinessCheck,
  readinessSql,
} from "../src/database-readiness.js";

test("readiness shares simultaneous probes but checks live failure and recovery on later requests", async () => {
  let calls = 0;
  let available = true;
  let release: (() => void) | undefined;
  let gate = new Promise<void>((resolve) => { release = resolve; });
  const ready = createReadinessCheck(async () => {
    calls++;
    await gate;
    if (!available) throw new Error("Database is unavailable");
    return { rows: [{ ready: true }] };
  });
  const pending = [ready(), ready(), ready()];
  await Promise.resolve();
  assert.equal(calls, 1);
  release!();
  assert.deepEqual(await Promise.all(pending), [true, true, true]);
  available = false;
  gate = Promise.resolve();
  assert.equal(await ready(), false);
  assert.equal(calls, 2);
  available = true;
  assert.equal(await ready(), true);
  assert.equal(calls, 3);
});

test("readiness rejects missing metadata and an unconfigured database", async () => {
  assert.equal(await createReadinessCheck(null)(), false);
  assert.equal(await createReadinessCheck(async () => ({ rows: [{ ready: false }] }))(), false);
  assert.equal(await createReadinessCheck(async () => ({ rows: [] }))(), false);
});

const isolated = process.env.NODE_ENV === "test" &&
  process.env.DATABASE_URL?.includes("incident_test");
test("one readiness query detects missing tables and columns in PostgreSQL", { skip: !isolated }, async () => {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query("BEGIN");
    // Session-local temporary fixtures shadow public tables; the transaction
    // rollback leaves the shared test schema and its records unchanged.
    await db.query("SET LOCAL search_path TO pg_temp");
    for (const [table, columns] of Object.entries({
      organizations: "id TEXT", users: "id TEXT", memberships: "id TEXT",
      services: "is_test BOOLEAN,ml_enabled BOOLEAN,ml_last_result JSONB",
      service_checks: "ml_result JSONB",
      incidents: "runtime_resource_id TEXT,is_test BOOLEAN,ml_evidence JSONB",
      incident_events: "id TEXT", ai_analyses: "context_hash TEXT",
      telemetry_events: "id TEXT", workspace_invites: "token_hash TEXT",
      runtime_sources: "origin TEXT", runtime_resources: "source_id TEXT",
      runtime_connections: "selector TEXT", runtime_lab_sessions: "id TEXT",
    })) await db.query(`CREATE TEMP TABLE ${table} (${columns}) ON COMMIT DROP`);
    assert.equal((await db.query(readinessSql)).rows[0].ready, true);
    await db.query("ALTER TABLE services DROP COLUMN ml_enabled");
    assert.equal((await db.query(readinessSql)).rows[0].ready, false);
    await db.query("ALTER TABLE services ADD COLUMN ml_enabled BOOLEAN");
    await db.query("DROP TABLE runtime_lab_sessions");
    assert.equal((await db.query(readinessSql)).rows[0].ready, false);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});
