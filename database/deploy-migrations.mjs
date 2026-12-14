import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";

const prismaCli = fileURLToPath(
  new URL("../node_modules/prisma/build/index.js", import.meta.url),
);
const baselineName = "20261212_initial_baseline";

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required; no database was changed.");
  process.exit(1);
}

let databaseName;
try {
  databaseName = decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.slice(1));
} catch {
  console.error("DATABASE_URL is invalid; no database was changed.");
  process.exit(1);
}

if (databaseName !== "alem_pharmacy_db") {
  console.error(
    "Migration deployment stopped: DATABASE_URL must target the configured production database alem_pharmacy_db; no database was changed.",
  );
  process.exit(1);
}
const expectedDatabaseHost =
  "alem-pharmacy-db-rw.db-1837.svc.cluster.local";

let databaseHost;
try {
  databaseHost = new URL(process.env.DATABASE_URL).hostname;
} catch {
  console.error("DATABASE_URL is invalid; no database was changed.");
  process.exit(1);
}

if (databaseHost !== expectedDatabaseHost) {
  console.error(
    "Migration deployment stopped: DATABASE_URL does not target the approved AletCloud database host; no database was changed.",
  );
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

try {
  const version = await pool.query(
    "SELECT current_setting('server_version_num')::int >= 160000 AS supported",
  );
  if (!version.rows[0].supported) {
    console.error(
      "Migration deployment stopped: PostgreSQL 16 or newer is required; no migration was run.",
    );
    process.exitCode = 1;
  }

  const history = await pool.query(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname = '_prisma_migrations'
         AND c.relkind IN ('r', 'p')
     ) AS migration_table_exists`,
  );

  let baselineApplied = false;
  let migrationHistoryExists = false;
  if (history.rows[0].migration_table_exists) {
    const baseline = await pool.query(
      `SELECT EXISTS (
         SELECT 1 FROM public._prisma_migrations
         WHERE migration_name = $1
           AND finished_at IS NOT NULL
           AND rolled_back_at IS NULL
       ) AS applied`,
      [baselineName],
    );
    baselineApplied = baseline.rows[0].applied;
    const migrations = await pool.query(
      "SELECT EXISTS (SELECT 1 FROM public._prisma_migrations) AS exists",
    );
    migrationHistoryExists = migrations.rows[0].exists;
  }

  if (process.exitCode !== 1 && !baselineApplied) {
    if (migrationHistoryExists) {
      console.error(
        "Migration deployment stopped: migration history exists without a recorded baseline. Verify the database schema and migration history before proceeding; no migration was run.",
      );
      process.exitCode = 1;
    }

    const relations = await pool.query(
      `SELECT count(*)::int AS count
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
         AND n.nspname NOT LIKE 'pg_toast%'
         AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
         AND NOT (n.nspname = 'public' AND c.relname = '_prisma_migrations')`,
    );

    if (process.exitCode !== 1 && relations.rows[0].count > 0) {
      console.error(
        "Migration deployment stopped: application relations exist but the baseline is not recorded. Verify the database schema and migration history before proceeding; no migration was run.",
      );
      process.exitCode = 1;
    }
  }
} catch {
  console.error(
    "Database preflight failed; no migration was run. Check database connectivity and catalog permissions without sharing the connection string.",
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}

if (process.exitCode !== 1) {
  const result = spawnSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    stdio: "inherit",
    env: process.env,
  });

  if (result.error) {
    console.error("Could not start Prisma migration deployment.");
    process.exitCode = 1;
  } else if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
  }
}