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

To start the service, set these and `cargo run` (it listens on `127.0.0.1:8787` unless `BIND_ADDR` says otherwise):

| Variable | Meaning |
| --- | --- |
| `DATABASE_URL` | the `authenticator` login; every data request runs through it as the caller |
| `AUTH_DATABASE_URL` | the `supabase_auth_admin` login; only the sign-in routes use it |
| `JWT_SECRET` | signs access tokens (32+ characters). Use a new secret: never one another issuer has used |
| `JWT_ISSUER` | the `iss` of tokens this service signs and accepts (default `protectorcare-api`) |
| `ANON_KEY` | the public key the browser client sends when nobody is signed in; a bearer token equal to it is treated as not signed in |
| `POSTGREST_URL` | where the data API listens, on a private address; unset, `/rest/v1` is not served |
| `ACCESS_TOKEN_TTL` | seconds an access token lasts (default 3600) |
| `SESSION_IDLE_SECONDS` | a session not refreshed for this long ends (default 7 days) |
| `SESSION_MAX_SECONDS` | a session ends this long after sign-in regardless (default 30 days) |
| `ALLOWED_ORIGINS` | comma-separated browser origins allowed to call the API, each `scheme://host[:port]` with no path or wildcard (default none) |

Settings are checked at start-up; an unsafe or meaningless value stops the service with the reason.

## Sign-in

`/auth/v1/token` (password and refresh grants), `/auth/v1/user` and `/auth/v1/logout` speak the paths and JSON the
browser's auth client already uses. What they guarantee is listed at the top of `src/signin.rs` and pinned by
`tests/signin.rs`.

How the schema tells who wrote a row (`public._write_path()`): the sign-in service must connect as
`supabase_auth_admin`; the job runner, when built, must set `application_name = 'pg_cron'`.

Known limits:

- Ten failed passwords for one email in 15 minutes, or fifty in a day, lock that email until they age out.
  Someone who knows a user's email can keep it locked. Lifting that, and stopping a flood of guesses spread
  over many different emails, needs per-network limits, which belong to the hosting in front of this service.
- A wrong password and an unknown email do the same kind of work, but stored hashes with a lower bcrypt cost than
  10 (the demo seed accounts) answer faster than an unknown email does.
- The refresh-token chain is keyed from `JWT_SECRET`. Changing the secret signs everyone out; someone holding
  both the secret and an old refresh token of a live session could compute the current one.
- Two accounts whose emails differ only by letter case: the older one is the one that signs in.
- The 3-second wait for a password-check turn has no test of its own.
- Not built: sign-up, email confirmation, password reset and change, MFA, Google and SSO sign-in, and the admin
  calls edge functions make (create, invite, list and delete users).

## The bridge to the data API

While screens still query tables directly, `/rest/v1/*` is passed to PostgREST (open source; the `rest` service
in `db/compose.yaml`), which turns each request into SQL under the caller's role. It is never exposed on its own:
`src/rest.rs` applies the same token and live-session checks first, forwards only the headers the data API
understands, and sends a signed-out caller with no token. PostgREST must be given the same `JWT_SECRET` and
`PGRST_JWT_AUD=authenticated`. The bridge shrinks as endpoints move into this service and is removed when no
screen uses it.

## Running the frontend against this service

The API is served from the frontend's own origin, as it will be in production, so the page's content security
policy needs no exception and no cross-origin setup is involved. Put this in `.env.rustdev.local` at the repo
root (ignored by git), start this service, then run `npx vite --mode rustdev --port 5180`:

```
VITE_SUPABASE_URL=http://localhost:5180
VITE_SUPABASE_PUBLISHABLE_KEY=<the service's ANON_KEY>
VITE_SUPABASE_PROJECT_ID=local-rust
API_PROXY_TARGET=http://127.0.0.1:8787
```

Checked this way on 2026-12-05: the unmodified app signs in and loads its profile, roles, MFA status and
auditor check through the service. Anything that calls an edge function (`/functions/v1/*`), storage or
realtime gets a 404 until those are built.

## Database requirements

Postgres 17, database encoding UTF8 with the ICU `en-US` collation (text ordering depends on it; one suite pins
it), `wal_level = logical`, and the `pgcrypto`, `btree_gist` and `uuid-ossp` extensions. No other extension is
needed. The `app.vault_key` setting must be supplied by the deployment.

## Not built yet

File storage, the job scheduler that runs `cron.job`, the dispatcher that sends
`net.http_request_queue`, and the change feed for `supabase_realtime`. Until each exists, its tables fill but
nothing acts on them.
