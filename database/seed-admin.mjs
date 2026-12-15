import "dotenv/config";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import pg from "pg";

const rawAdminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
const rawAdminPassword = process.env.ADMIN_PASSWORD;
const adminName = process.env.ADMIN_NAME?.trim() || "System Administrator";

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required.");
  process.exit(1);
}

if (!rawAdminEmail || !rawAdminPassword) {
  console.error("ADMIN_EMAIL and ADMIN_PASSWORD are required.");
  process.exit(1);
}

if (
  rawAdminPassword.length < 6 ||
  Buffer.byteLength(rawAdminPassword, "utf8") > 72
) {
  console.error(
    "ADMIN_PASSWORD must be between 6 characters and 72 bytes.",
  );
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 5000,
});

let client;
try {
  client = await pool.connect();
  const passwordHash = await bcrypt.hash(rawAdminPassword, 12);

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
  console.log(`Admin account ready for ${rawAdminEmail}.`);
} catch (error) {
  if (client) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Ignore rollback error
    }
  }
  console.error(
    "Failed to update admin account:",
    error instanceof Error ? error.message : String(error),
  );
  process.exitCode = 1;
} finally {
  if (client) {
    client.release();
  }
  await pool.end();
}
