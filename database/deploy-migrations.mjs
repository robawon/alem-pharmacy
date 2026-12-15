import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import pg from "pg";

const prismaCli = fileURLToPath(
  new URL("../node_modules/prisma/build/index.js", import.meta.url),
);
const baselineName = "20261212_initial_baseline";

function resolveCaCert() {
  let raw = process.env.DATABASE_CA_CERT?.trim();
  if (!raw) return undefined;
  raw = raw.replace(/^(['"])([\s\S]*)\1$/, "$2").trim();
  if (raw.includes("-----BEGIN CERTIFICATE-----")) {
    return raw.replace(/\\r\\n|\\n|\r\n/g, "\n");
  }
  try {
    const decoded = Buffer.from(raw, "base64").toString("utf8").trim();
    if (decoded.includes("-----BEGIN CERTIFICATE-----")) {
      return decoded.replace(/\r\n/g, "\n");
    }
  } catch {
    // Ignore invalid base64
  }
  return raw;
}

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

const caCert = resolveCaCert();
console.log(
  caCert
    ? "TLS CA certificate configured from DATABASE_CA_CERT."
    : "No DATABASE_CA_CERT set; using default TLS settings.",
);
let tempCaPath;
const childEnv = { ...process.env };
let poolConnectionString = process.env.DATABASE_URL;

if (caCert) {
  try {
    const parsed = new URL(process.env.DATABASE_URL);
    parsed.searchParams.delete("sslmode");
    parsed.searchParams.delete("sslrootcert");
    poolConnectionString = parsed.toString();
  } catch {
    // Keep original connection string if URL parsing fails
  }

  tempCaPath = path.join(os.tmpdir(), `aletcloud-ca-${process.pid}.pem`);
  fs.writeFileSync(tempCaPath, caCert, { mode: 0o600 });
  if (!childEnv.PGSSLROOTCERT) {
    childEnv.PGSSLROOTCERT = tempCaPath;
  }
  if (!childEnv.NODE_EXTRA_CA_CERTS) {
    childEnv.NODE_EXTRA_CA_CERTS = tempCaPath;
  }
  try {
    const cliUrl = new URL(process.env.DATABASE_URL);
    if (!cliUrl.searchParams.has("sslrootcert")) {
      cliUrl.searchParams.set("sslrootcert", tempCaPath);
    }
    childEnv.DATABASE_URL = cliUrl.toString();
  } catch {
    // Keep original DATABASE_URL
  }
}

const pool = new pg.Pool({
  connectionString: poolConnectionString,
  connectionTimeoutMillis: 5000,
  ...(caCert ? { ssl: { ca: caCert, rejectUnauthorized: true } } : {}),
});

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
} catch (error) {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "UNKNOWN";
  const detail = error instanceof Error ? error.message : "Unknown error";
  console.error(
    `Database preflight failed (${code}: ${detail}); no migration was run. Check database connectivity, TLS CA certificate, and catalog permissions without sharing the connection string.`,
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}

try {
  if (process.exitCode !== 1) {
    console.log("Database preflight passed; running prisma migrate deploy...");
    const result = spawnSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      stdio: "inherit",
      env: childEnv,
    });

    if (result.error) {
      console.error("Could not start Prisma migration deployment.");
      process.exitCode = 1;
    } else if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
    } else {
      console.log("Prisma migrate deploy finished.");
    }
  }

  const rawAdminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const rawAdminPassword = process.env.ADMIN_PASSWORD;
  if (rawAdminEmail && rawAdminPassword) {
    if (
      rawAdminPassword.length < 6 ||
      Buffer.byteLength(rawAdminPassword, "utf8") > 72
    ) {
      console.error(
        "ADMIN_PASSWORD must be between 6 characters and 72 bytes; admin account not updated.",
      );
      process.exitCode = 1;
    } else {
      const adminPool = new pg.Pool({
        connectionString: poolConnectionString,
        connectionTimeoutMillis: 5000,
        ...(caCert ? { ssl: { ca: caCert, rejectUnauthorized: true } } : {}),
      });
      let client;
      try {
        client = await adminPool.connect();
        const tables = await client.query(
          `SELECT
             to_regclass('public.staff_profiles') IS NOT NULL AS has_staff,
             to_regclass('public.user_credentials') IS NOT NULL AS has_creds`,
        );
        if (tables.rows[0]?.has_staff && tables.rows[0]?.has_creds) {
          const passwordHash = await bcrypt.hash(rawAdminPassword, 12);
          const adminName =
            process.env.ADMIN_NAME?.trim() || "System Administrator";

          await client.query("BEGIN");
          let staffId;
          const byEmail = await client.query(
            `SELECT id FROM public.staff_profiles WHERE LOWER(email) = $1 LIMIT 1`,
            [rawAdminEmail],
          );

          if (byEmail.rows[0]?.id) {
            staffId = byEmail.rows[0].id;
            await client.query(
              `UPDATE public.staff_profiles
               SET email = $2,
                   role = 'admin',
                   status = 'active',
                   is_verified = TRUE,
                   is_active = TRUE
               WHERE id = $1`,
              [staffId, rawAdminEmail],
            );
          } else {
            const existingAdmin = await client.query(
              `SELECT id FROM public.staff_profiles WHERE role = 'admin' ORDER BY joined_at ASC LIMIT 1`,
            );
            if (existingAdmin.rows[0]?.id) {
              staffId = existingAdmin.rows[0].id;
              await client.query(
                `UPDATE public.staff_profiles
                 SET email = $2,
                     status = 'active',
                     is_verified = TRUE,
                     is_active = TRUE
                 WHERE id = $1`,
                [staffId, rawAdminEmail],
              );
            } else {
              staffId = randomUUID();
              await client.query(
                `INSERT INTO public.staff_profiles (id, name, email, role, status, is_verified, is_active)
                 VALUES ($1, $2, $3, 'admin', 'active', TRUE, TRUE)`,
                [staffId, adminName, rawAdminEmail],
              );
            }
          }

          await client.query(
            `INSERT INTO public.user_credentials (staff_id, password_hash, password_change_required)
             VALUES ($1, $2, FALSE)
             ON CONFLICT (staff_id) DO UPDATE SET
               password_hash = EXCLUDED.password_hash,
               password_change_required = FALSE,
               updated_at = NOW()`,
            [staffId, passwordHash],
          );
          await client.query("COMMIT");
          console.log(`Admin account synchronized for ${rawAdminEmail}.`);
        }
      } catch (err) {
        if (client) {
          try {
            await client.query("ROLLBACK");
          } catch {
            // Ignore rollback error
          }
        }
        console.error(
          "Failed to synchronize admin account:",
          err instanceof Error ? err.message : String(err),
        );
        process.exitCode = 1;
      } finally {
        if (client) {
          client.release();
        }
        await adminPool.end();
      }
    }
  }
} finally {
  if (tempCaPath) {
    try {
      fs.unlinkSync(tempCaPath);
    } catch {
      // Ignore cleanup failure
    }
  }
}