# Alem Pharmacy PostgreSQL schema

`schema.sql` is a schema-only initialization script based on a read-only
inspection of the local PostgreSQL 16 database. It defines the active
application tables and does not contain application records or credentials.
The baseline is compatible with PostgreSQL 16 and 17.

## Initialize a fresh database

Use PostgreSQL 16 and the existing `alem_admin` PostgreSQL role. Create a
**new, empty** database owned by that role, then apply the schema as that role
from the repository root:

```sh
createdb -U alem_admin -O alem_admin alem_pharmacy
psql -v ON_ERROR_STOP=1 -U alem_admin -d alem_pharmacy -f database/schema.sql
```

In PowerShell, the same commands can be run from the project root. Supply
authentication using your local PostgreSQL configuration or prompt; do not put
passwords in command arguments or commit them to the repository. The `alem_admin`
role must already exist and have permission to create the database.

This is an initialization script, not a migration. It uses `CREATE TABLE` and
should only be applied to a newly created empty database. Do **not** run it
against the existing Alem Pharmacy database; it will not update or reconcile an
existing schema.

The script uses PostgreSQL's built-in `gen_random_uuid()` and the built-in
PL/pgSQL language. It includes the compatible `public.complete_pharmacy_order`
function and the append-only audit-log rules. The function definition contains
an `INSERT` used only when the function is called to create a sale; applying
the schema does not execute it or insert records. The function is
`SECURITY DEFINER`; the script revokes `EXECUTE` from `PUBLIC` and grants it
to the role applying the schema. Use the same trusted role for the AletCloud
migration and application connection.

The local baseline does **not** enable row-level security (RLS). The application
must access PostgreSQL only through the trusted Next.js server, which enforces
authentication and authorization. Browser clients must never connect directly
to PostgreSQL or receive database credentials. Do not expose the database to
browser networks.

`user_credentials.password_change_required` defaults to `false` for new
credentials. An administrator password reset sets it to `true`; that account
must change its temporary password before accessing normal application features.

For an already initialized database, use the additive
[password-change migration](../prisma/migrations/20261213_password_change_required/migration.sql)
after verifying the target database and taking a backup. Do not apply this
initialization baseline to an existing database.

The live database has RLS enabled on several active tables, with permissive
policies, but those settings are intentionally not reproduced here. Supabase-
dependent trigger functions and triggers on legacy tables are also omitted.
This script defines no Supabase Auth schemas, roles, or functions and excludes
the legacy `profiles`, `sales_orders`, `medications`, and `inventory_batches`
tables.

Prisma 7 remains the application's database client. For AletCloud, run
`npm run db:deploy` as the release command before starting the new application
version. The command refuses to apply the baseline when it finds existing
application relations without a successfully recorded baseline migration.
This refusal is intentional: inspect and back up an existing database, compare
its schema with the baseline, and only then establish migration history.

For a verified existing schema without migration history, use the explicit
`prisma migrate resolve --applied 20261212_initial_baseline` operation only
after confirming every object in the baseline already exists with the expected
definition. Do not use that command as a shortcut for an incomplete or
uninspected database. Once baseline history is verified, `npm run db:deploy`
applies subsequent migrations.
