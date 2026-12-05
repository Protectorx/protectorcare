# ProtectorCare backend (Rust)

The API that replaces the Supabase platform. Postgres stays the source of truth: the schema, its row-level
security and its SQL regression suites are unchanged, and this service tells the database who is calling.

## Layout

- `db/compat/` — the roles, schemas and functions the schema was written against (`auth`, `storage`, `cron`,
  `net`, `vault`, `pgmq`), rebuilt for plain Postgres 17.
- `db/build.sh` — builds the database from scratch: compat layer, then every file in `supabase/migrations`.
- `db/test.sh` — runs the SQL regression suites in `supabase/tests` against that database.
- `src/` — the Axum service. `db::begin` opens each request's transaction as the caller.
- `tests/` — integration tests against the built database.

## Run

```sh
bash backend/db/build.sh        # Docker must be running; database on 127.0.0.1:55432
bash backend/db/test.sh         # every SQL suite named in .github/workflows/db-regression.yml
cd backend && cargo test
```

To start the service: set `DATABASE_URL` (the `authenticator` login) and `JWT_SECRET` (32+ characters), then
`cargo run`. It listens on `127.0.0.1:8787` unless `BIND_ADDR` says otherwise.

## Database requirements

Postgres 17, database encoding UTF8 with the ICU `en-US` collation (text ordering depends on it; one suite pins
it), `wal_level = logical`, and the `pgcrypto`, `btree_gist` and `uuid-ossp` extensions. No other extension is
needed. The `app.vault_key` setting must be supplied by the deployment.

## Not built yet

Sign-in and token issuing, file storage, the job scheduler that runs `cron.job`, the dispatcher that sends
`net.http_request_queue`, and the change feed for `supabase_realtime`. Until each exists, its tables fill but
nothing acts on them.
