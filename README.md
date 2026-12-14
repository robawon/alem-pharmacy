# Alem Pharmacy PMS

A multi-role pharmacy management system built with Next.js 14, React 18,
TypeScript, PostgreSQL, and Prisma 7. PostgreSQL is the application database;
authentication uses bcrypt password hashes and an HttpOnly JWT session cookie.

## Local setup

1. Start the existing PostgreSQL service and configure `DATABASE_URL`.
2. Set `SESSION_SECRET` to a strong, private value.
3. Install dependencies and generate Prisma Client:

   ```bash
   npm install
   npx prisma generate
   npm run dev
   ```

4. Open http://localhost:3000 and sign in.

Do not run `prisma migrate reset`, `prisma db push`, or destructive SQL against
an existing database. Back up the database and review any migration before
applying it.

## Optional configuration

- Password recovery email requires `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
  `SMTP_PASSWORD`, `SMTP_FROM`, and `APP_URL` (or `NEXT_PUBLIC_APP_URL`).
  Recovery reports a configuration error until these are set.
- Uploaded avatars and prescription files are stored under `DATA_DIR`; if it is
  unset, the default is `data/uploads` in the application directory. Production
  deployments must mount persistent storage there and back it up separately
  from PostgreSQL.

## Roles

| Role | Workspace |
|---|---|
| Admin | `/admin` |
| Pharmacist | `/pharmacist` |
| Cashier | `/pos` |
| Inventory | `/inventory` |
| Customer | `/portal` |

Customer accounts can sign in after registration. Staff accounts require
administrator approval. API routes verify the current account and role against
PostgreSQL rather than trusting browser-supplied role data.

## Data and synchronization

Inventory, staff, catalog, sales, orders, prescriptions, audit events, and
presence use PostgreSQL-backed API routes. Clients refresh state by polling;
uploaded documents use authenticated local-file routes. The old `supabase/`
schema folder, if present, is retained only as historical migration material
and is not part of the running application. In particular,
`supabase/reset_and_seed_admin.sql` and `supabase/production_reset.sql` are
legacy destructive scripts; do not run them against the preserved database.
