# Supabase note

The brief asks to use the owner's existing Supabase project *if it fits*, and explicitly forbids deleting or changing what is already there without permission.

- No `SUPABASE_URL` or Supabase keys were supplied during the build, so **no Supabase project was contacted, modified, or migrated**.
- Server persistence currently uses MySQL/TiDB (`DATABASE_URL`) via Drizzle ORM with `bzcoyn_`-prefixed tables and non-destructive `CREATE TABLE IF NOT EXISTS` startup bootstrap.
- Admin → Connections includes a read-only Supabase REST test (`GET {SUPABASE_URL}/rest/v1/` with server-side key headers) so connectivity can be checked once keys are added without touching tables.
- Moving persistence to Supabase Postgres requires explicit owner approval plus a Postgres Drizzle dialect port of `db/schema.ts` (new `bzcoyn_*` tables only, never touching existing tables). Ask the owner before doing this.
