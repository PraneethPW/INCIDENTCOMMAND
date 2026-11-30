// Check schema metadata in one round trip; never read or join application rows.
export const readinessSql = `
  WITH required_tables(name) AS (
    SELECT unnest(ARRAY['organizations','users','memberships','services','service_checks','incidents','incident_events','ai_analyses','telemetry_events','workspace_invites','runtime_sources','runtime_resources','runtime_connections','runtime_lab_sessions'])
  ), required_columns(table_name,column_name) AS (
    VALUES ('incidents','runtime_resource_id'),('incidents','is_test'),('incidents','ml_evidence'),
      ('runtime_resources','source_id'),('services','is_test'),('services','ml_enabled'),
      ('services','ml_last_result'),('runtime_sources','origin'),('runtime_connections','selector'),
      ('ai_analyses','context_hash'),('workspace_invites','token_hash'),('service_checks','ml_result')
  )
  SELECT NOT EXISTS (
    SELECT 1 FROM required_tables
    WHERE to_regclass(name) IS NULL
      OR has_table_privilege(to_regclass(name),'SELECT') IS NOT TRUE
  ) AND NOT EXISTS (
    SELECT 1 FROM required_columns r
    LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid=to_regclass(r.table_name)
      AND a.attname=r.column_name AND a.attnum>0 AND NOT a.attisdropped
    WHERE a.attname IS NULL
  ) AS ready`;

type ReadinessQuery = (
  sql: string,
) => Promise<{ rows: { ready: boolean }[] }>;

export function createReadinessCheck(query: ReadinessQuery | null) {
  let inFlight: Promise<boolean> | null = null;
  return function databaseReady(): Promise<boolean> {
    if (!query) return Promise.resolve(false);
    if (!inFlight) {
      inFlight = Promise.resolve()
        .then(() => query(readinessSql))
        .then((result) => result.rows[0]?.ready === true)
        .catch(() => false)
        .finally(() => {
          inFlight = null;
        });
    }
    // Only simultaneous callers share work. The next request always checks the
    // live database, so a previous success cannot conceal a later outage.
    return inFlight;
  };
}
