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
| `POSTGREST_URL` | where the data API listens: plain `http://` on a private address beside this service; unset, `/rest/v1` is not served |
| `POSTGREST_TIMEOUT_SECONDS` | the longest one call to the data API may take (default 15) |
| `ACCESS_TOKEN_TTL` | seconds an access token lasts (default 3600) |
| `SESSION_IDLE_SECONDS` | a session not refreshed for this long ends (default 7 days) |
| `SESSION_MAX_SECONDS` | a session ends this long after sign-in regardless (default 30 days) |
| `ALLOWED_ORIGINS` | comma-separated browser origins allowed to call the API, each `scheme://host[:port]` with no path or wildcard (default none) |
| `SITE_URL` | the app's own address, `scheme://host[:port]`. Links in emails point here. Unset: sign-up and password reset are not served |
| `TURNSTILE_SECRET_KEY` | the Cloudflare Turnstile secret for the sign-up form. Unset: the spam check is skipped (a warning is logged) |
| `CLIENT_IP_HEADER` | the header in which the hosting layer reports the visitor's address, for example `cf-connecting-ip` or `x-forwarded-for`. Set it only when every request passes through that layer. Unset: the connection's own address is used |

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
- Not built: MFA, Google and SSO sign-in, email change, and the admin calls edge functions make (create,
  invite, list and delete users).

## Accounts: sign-up, emailed links, password reset

The `public-signup` function, `/auth/v1/verify` (GET shows a page, POST uses the link), `POST /auth/v1/recover`
and `PUT /auth/v1/user` (password only). What they guarantee is listed at the top of `src/account.rs` and pinned
by `tests/account.rs`.

An account is created, a link issued or spent, and a password set only by database functions
(`auth.register_account`, `auth.issue_one_time_token`, `auth.redeem_one_time_token`, `auth.set_password` in
`db/compat/10_auth.sql`), which only the sign-in service's login may call. That login has no insert, delete or
password privilege on the accounts table and cannot write a link directly. It does own the session tables, so
this narrows what a mistake in the service can do; it is not a barrier against someone who has taken over that
login.

Emails are not sent by this service. A message is written to the `auth_emails` queue and `email_send_log`, the
same ones the platform's email dispatcher reads. Until that dispatcher is ported and running, queued emails
wait; in development, read the link from the queue:
`select message ->> 'text' from pgmq.q_auth_emails order by msg_id desc limit 1`.

Differences from the hosted auth service this replaces, on purpose:

- Following an emailed link changes nothing. It shows a page naming the account, with one button; pressing the
  button uses the link. A mail scanner that fetches every link no longer confirms an account or spends a link.
- The password typed at sign-up takes effect only when the link is used in the browser that signed up (a
  cookie marks it). Used in any other browser, the link confirms the address and the person lands on the
  "choose a password" page instead. Before, whoever typed an address first chose the password its owner would
  later confirm. The cost: someone who signs up on one device and opens the email on another is asked to choose
  their password again.
- A reset link used on a never-confirmed account removes the password typed at sign-up.
- A link ends on one fixed page per kind (`/dashboard` after sign-up, `/reset-password` after a reset), on the
  app's own address or an allowed origin. The `redirect_to` a request sends contributes its origin only.
- A password change ends every other session of the account, and a sign-in with the old password that was
  under way at that moment gets no session.
- A link carries the session after the `#` of the address. The browser client's code exchange (PKCE) for reset
  links is not used, so a reset link works in any browser, not only the one that asked for it.
- Addresses are accepted in a narrow plain form only (letters, digits and `._%+'-` before the `@`).
- The spam check must say the answer was solved on the sign-up form (`action = signup`).

Known limits:

- Someone can send their own valid link to another person. If that person presses the button they are signed
  in to the sender's account (the page names the account, which is the only warning). Binding reset links to
  the requesting browser would close it and was given up for the any-browser behaviour above.
- The sign-up answer says whether an address already has a confirmed account, as before; the form shows it.
  The spam check and the limits are what stand in the way of using that to test many addresses.
- Five sign-ups or three resets an hour per email address: someone who knows an address can use up its
  allowance, from several networks, and delay that person's own email for up to an hour. One network can do it
  for at most ten addresses an hour. Password reset has no spam check.
- Limits count an IPv4 address or an IPv6 /64. Someone with a larger IPv6 allocation has more allowances.
- With `CLIENT_IP_HEADER` unset behind a proxy, every visitor shares the proxy's address and so one allowance.
  With it set where requests can bypass the proxy, the address can be forged. The last entry of the header is
  used, which is right when exactly one trusted layer writes it; behind two, name a header the outer one sets
  alone (for example `cf-connecting-ip`).
- Accounts that never confirm are not removed, and their rows in `rate_limit_log` are cleaned only by the
  schema's existing job, which nothing runs yet.
- `Settings` changes a password with a live session alone; the current password is not asked for (as before).
  A stolen access token is enough, within its hour, to change the password five times an hour.
- With `TURNSTILE_SECRET_KEY` unset the spam check is skipped, with a warning in the log for each sign-up.
- The session travels in the `Location` header of the redirect: whatever sits in front of this service must
  not log response headers. The link's token is in the query of the request that shows the page, so it can
  appear in access logs; it is spent by the button press, and expires.
- A session begun from a link reports `amr` "password" after its first refresh.
- The HTTPS client checks certificates against the operating system's store: the container image needs
  `ca-certificates`. `tests/account.rs` has a test of the real connection to Cloudflare that runs only with
  `cargo test -- --ignored`.

## The bridge to the data API

While screens still query tables directly, `/rest/v1/*` is passed to PostgREST (open source; the `rest` service
in `db/compose.yaml`), which turns each request into SQL under the caller's role. It is never exposed on its own:
`src/rest.rs` applies the same token and live-session checks first. The bridge shrinks as endpoints move into
this service and is removed when no screen uses it.

Neither side relies on the other alone:

- The service passes on only tokens it accepts, and those always name the `authenticated` role. A signed-out
  caller is sent with no token.
- PostgREST connects as `rest_authenticator`, a login that can become `anon` or `authenticated` and nothing
  else, so no token can make it run as a role that bypasses row-level security.
- PostgREST runs `auth.rest_pre_request` before every request: a signed-in request must carry a live session,
  and each role gets its statement time limit.
- Its schema description is off (`PGRST_OPENAPI_MODE=disabled`), and the bridge serves no bare root.
- Request paths are passed on segment by segment, encoded; only listed headers cross in either direction, and a
  redirect from upstream is never passed back.
- Each call has a time limit. Signed-out and signed-in callers have separate allowances of requests in flight
  (16 and 96), so anonymous traffic cannot use up what signed-in users need; a request waits up to 3 seconds
  for a place. A response is streamed through, not held in memory, and cut off past 32 MB.

A deployment must give PostgREST the same `JWT_SECRET`, `PGRST_JWT_AUD=authenticated`, the `rest_authenticator`
login with its own password, and the settings in `db/compose.yaml`; the passwords and secret in that file are
development values and must never be used elsewhere. The link between the service and PostgREST is plain HTTP,
so they must sit on the same host or a private network.

Known limits:

- Request bodies are buffered (2 MB).
- Nothing limits how often one anonymous caller may use the anonymous allowance, and the service sets no
  connection-level read timeout: per-network limits and slow-connection protection belong to the hosting layer.
- No test proves a place is held until the last byte of a streamed response.
- The link to PostgREST is plain HTTP by design (same host or private network only).
- The API's own login (`authenticator`) can still become `service_role`; no request path can ask for it, but
  the connection string must be guarded accordingly.

## Server-side functions

`/functions/v1/<name>` serves the functions the app calls by name, ported one at a time from
`supabase/functions` with the same request and response shapes. A name not ported yet answers 404.

| Function | Notes |
| --- | --- |
| `rate-limit` | The count the sign-in, sign-up, reset and demo forms ask before submitting. In memory per running service, as before; the limits that protect accounts are enforced in `signin`. |
| `public-signup` | The public sign-up form: spam check, limits, an unconfirmed account and its confirmation email. See "Accounts" above. |
| `atomic-onboard` | A new login creates its organisation. One transaction, so it is all or nothing. Holds no module list or caps: `plan_default_modules` and `plan_max_modules` in the schema decide them. Sample data (`seed_demo_data`) is not ported: the organisation is created and the answer says the sample set was not loaded. |

A function that must act beyond the caller's own rights runs its transaction as `service_role`, after checking
the caller's token and live session itself. That is the only way a request reaches that role.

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

Checked this way on 2026-12-05: the unmodified app signs in, completes its onboarding wizard (creating an
organisation through `atomic-onboard`), records the registration, refreshes its session and loads the
dashboard, all through the service. Anything that calls a function not yet ported, storage or realtime gets a
404 until those are built.

## Database requirements

Postgres 17, database encoding UTF8 with the ICU `en-US` collation (text ordering depends on it; one suite pins
it), `wal_level = logical`, and the `pgcrypto`, `btree_gist` and `uuid-ossp` extensions. No other extension is
needed. The `app.vault_key` setting must be supplied by the deployment.

## Not built yet

File storage, the job scheduler that runs `cron.job`, the dispatcher that sends
`net.http_request_queue`, and the change feed for `supabase_realtime`. Until each exists, its tables fill but
nothing acts on them.
