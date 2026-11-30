import "./env.js";
import pg from "pg";
import { connectionOptions } from "./connection.js";
import { createReadinessCheck } from "./database-readiness.js";

const { Pool } = pg;
const connectionString = process.env.DATABASE_URL;

export const pool = connectionString
  ? new Pool({
      ...connectionOptions(connectionString),
      max: Math.max(
        1,
        Math.min(20, Number(process.env.DATABASE_POOL_MAX) || 5),
      ),
      idleTimeoutMillis: 60_000,
      connectionTimeoutMillis: 10_000,
      keepAlive: true,
    })
  : null;

pool?.on("error", (error) => {
  // Database providers may retire idle serverless connections. The pool replaces them on the next query.
  console.error("Database idle connection was retired:", error.message);
});

export function requirePool(): pg.Pool {
  if (!pool) {
    const error = new Error(
      "PostgreSQL database is not configured",
    ) as Error & {
      status?: number;
      setup?: string;
    };
    error.status = 503;
    error.setup =
      "Add DATABASE_URL to backend/.env, then run npm run db:setup --prefix backend.";
    throw error;
  }
  return pool;
}

export const databaseReady = createReadinessCheck(
  pool ? (sql) => pool.query(sql) : null,
);

export async function transaction<T>(
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await requirePool().connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
