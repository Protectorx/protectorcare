# ProtectorCare backend (Rust)

The API that replaces the Supabase platform. Postgres stays the source of truth: the schema, its row-level
security and its SQL regression suites are unchanged, and this service tells the database who is calling.

## Layout

- `db/compat/` — the roles, schemas and functions the schema was written against (`auth`, `storage`, `cron`,
  `net`, `vault`, `pgmq`), rebuilt for plain Postgres 17.
- `db/build.sh` — builds the database from scratch: compat layer, then every file in `supabase/migrations`.
- `db/test.sh` — runs the SQL regression suites in `supabase/tests` against that database.
- `src/` — the Axum service. `db::begin` opens each request's transaction as the caller. `storage` serves
  files; `s3` talks to the object store; `scan` is the upload scanner.
- `tests/` — integration tests against the built database. Every file in `tests/api/` is one test program
  (`tests/api/main.rs` lists them), so they build once and share the test threads; the email dispatcher's tests
  empty the shared mail queues and are a program of their own, `tests/email_dispatch.rs`.

## Run

```sh
bash backend/db/build.sh        # Docker must be running; database on 127.0.0.1:55432
bash backend/db/test.sh         # every SQL suite named in .github/workflows/db-regression.yml
cd backend && cargo test
```

One file's tests: `cargo test --test api signin::`. The dispatcher's: `cargo test --test email_dispatch`. Tests run
8 at a time (`.cargo/config.toml`), which keeps them within the database's 100 connections; a `RUST_TEST_THREADS` set
in the environment wins.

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
| `SITE_URL` | the app's own address, `scheme://host[:port]`. Links in emails point here. Unset: sign-up, password reset, worker app invitations (`worker-mobile-issue-invite` answers 503) and the family portal's access emails (`send-family-access` answers 503) are not served |
| `TURNSTILE_SECRET_KEY` | the Cloudflare Turnstile secret for the sign-up form. Unset: the spam check is skipped (a warning is logged) |
| `SES_AWS_ACCESS_KEY_ID`, `SES_AWS_SECRET_ACCESS_KEY` | Amazon SES credentials for outgoing email, set together. Unset: nothing is sent and queued email waits |
| `SES_AWS_REGION` | the region email is sent through (default `ap-southeast-2`) |
| `SES_ENDPOINT` | where SES is reached, instead of the region's own address. For tests: must be HTTPS or a local address |
| `SES_SNS_TOPIC_ARN`, `SES_SNS_URL_KEY` | the one SNS topic bounce and complaint events are accepted from, and the secret (32 or more letters, digits, `-`, `_`) in the address it is subscribed with. Set together. Unset: every event is refused |
| `SES_CONFIGURATION_SET` | the SES configuration set for platform email (it routes bounce and complaint events) |
| `JOBS_DATABASE_URL` | connection string for the login scheduled jobs run as: the owner of the schema's functions. Unset: no scheduled job runs |
| `JOB_TIMEOUT_SECONDS` | the longest one scheduled job may run (default 600) |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | the object store files are kept in: any S3-compatible service, reached as `<endpoint>/<bucket>/<key>` (`https://host[:port]`, or a local address in development). Set together. Unset: `/storage/v1` answers 503 |
| `S3_REGION` | the region requests to the store are signed for (default `ap-southeast-2`) |
| `AV_CLAMAV_URL` | the malware scanner: the address of the ClamAV wrapper in `/clamav` (`https://host[:port]`, or a local address). Unset: nothing is scanned |
| `AV_CLAMAV_TOKEN` | the bearer token that scanner asks for |
| `HOLIDAYS_ENDPOINT` | tests only (refused in a release build): a local stand-in for the public-holiday source |
| `CLIENT_IP_HEADER` | the header in which the hosting layer reports the visitor's address, for example `cf-connecting-ip` or `x-forwarded-for`. Set it only when every request passes through that layer. `direct`: visitors connect to the service itself, and the connection's own address is used. Required in production (the service refuses to start without it, since behind a proxy every visitor would share the proxy's address and so one allowance under every limit); unset elsewhere means `direct` |
| `REQUEST_LIMITS` | `on` (the default) or `off`: the request limits on the whole API (`src/throttle.rs`), by network and by signed-in user. Over a limit a request gets 429 with `Retry-After` (503 for a token refresh, which the browser client retries without signing the user out). A setting `REQUEST_LIMITS_...` that names no class stops the service. A warning is logged, at most once a minute, when requests arrive without the `CLIENT_IP_HEADER` header, or with a proxy's address header while it is `direct` |
| `REQUEST_LIMITS_SCALE` | a number above 0 and at most 1000 that every request limit is multiplied by (default 1) |
| `REQUEST_LIMITS_<CLASS>` | one class's limit as `<burst>/<per minute>`, after the scale: `SIGN_IN` (100/30), `SIGN_OUT` (30/30, by user), `TOKEN_REFRESH` (300/600), `WORKER_APP` (300/600), `INTEGRATION` (600/600), `ANON` (60/60), `USER` (300/300), `USER_NETWORK` (3000/3000). For example `REQUEST_LIMITS_USER_NETWORK=6000/6000` for a large office behind one address |
| `PREVIEW_API_KEY` | the key (32 or more printable characters) internal tooling presents to `preview-transactional-email`. Unset: that function answers 404 |
| `ENVIRONMENT` | the kind of deployment: `production` (the default: unset or empty means production), `staging`, `preview`, `development` or `test`; any other value stops the service. Outside production, `seed-demo-data` may load sample data |
| `ALLOW_DEMO_SEED` | `true` lets `seed-demo-data` load sample data in production too (default `false`; any other value stops the service). It is one switch for the whole deployment: it lets every company or platform administrator of every organisation on it load the sample data into their own organisation, not just a demo organisation. Meant for a deployment that serves only demo organisations |

Settings are checked at start-up; an unsafe or meaningless value stops the service with the reason.

## Sign-in

`/auth/v1/token` (password and refresh grants), `/auth/v1/user` and `/auth/v1/logout` speak the paths and JSON the
browser's auth client already uses. What they guarantee is listed at the top of `src/signin.rs` and pinned by
`tests/api/signin.rs`.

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

The `public-signup` function, `/auth/v1/verify` (GET shows a page, POST uses the link),
`POST /auth/v1/recover`, `POST /auth/v1/token?grant_type=pkce` and `PUT /auth/v1/user` (password only). What they
guarantee is listed at the top of `src/account.rs` and pinned by `tests/api/account.rs`.

How the two flows run:

- **Sign-up.** The form posts to `public-signup`. The browser gets a cookie marking it, and an email goes out.
  The link in the email shows a page naming the account; its button confirms the address and sends the browser
  to `/login`. Nobody is signed in by the link. If the button is pressed in a different browser from the one
  that signed up, the address is still confirmed, but the account keeps nothing that was typed (no password,
  name, company or terms acceptance) and the browser goes to `/forgot-password`.
- **Password reset.** The app's auth client sends a challenge with the request and keeps the matching secret.
  The emailed link shows the same kind of page; its button sends the browser to `/reset-password?code=...`.
  The auth client exchanges that code, with its secret, for a session, and the page then sets the password.
  In any other browser the code is worth nothing, and the page says the link is invalid.

An account is created, a link issued or spent, a code exchanged and a password set only by database functions
(`auth.register_account`, `auth.issue_one_time_token`, `auth.redeem_one_time_token`, `auth.exchange_code`,
`auth.set_password` in `db/compat/10_auth.sql`), which only the sign-in service's login may call. That login has
no insert, delete or password privilege on the accounts table and cannot write a link directly. It does own the
session tables, so this narrows what a mistake in the service can do; it is not a barrier against someone who
has taken over that login.

An account email is written to the `auth_emails` queue and `email_send_log`; the dispatcher (below) sends it.
In development, with no SES credentials, read the link from the queue:
`select message ->> 'text' from pgmq.q_auth_emails order by msg_id desc limit 1`.

Differences from the hosted auth service this replaces, on purpose:

- Following an emailed link changes nothing; a button on the page it shows uses it. A mail scanner that fetches
  every link no longer confirms an account or spends a link.
- A sign-up link signs nobody in, and no session ever travels in an address. (The hosted service put a session
  after the `#`, which the app's auth client, set to PKCE, refuses anyway.)
- What is typed at sign-up takes effect only in the browser that signed up. Before, whoever typed an address
  first chose the password its owner would later confirm. The cost: someone who signs up on one device and
  opens the email on another is sent to ask for a password reset, and the onboarding wizard asks for their name
  and company again; their terms acceptance at sign-up is not kept.
- A reset link used on a never-confirmed account removes what was typed at sign-up.
- A link ends on a fixed page, on the app's own address or an allowed origin. The `redirect_to` a request sends
  contributes its origin only.
- A password change ends every other session of the account, and a sign-in with the old password that was
  under way at that moment gets no session.
- New accounts are accepted only with an address in a narrow plain form (letters, digits and `._%+'-` before
  the `@`). Existing accounts with other addresses can still sign in and reset.
- The spam check must say the answer was solved on the sign-up form (`action = signup`).
- A reset request without an S256 challenge is refused.

Known limits:

- The sign-up cookie is stored only when the sign-up request goes to the same origin as `SITE_URL` (the API is
  served from the app's origin). Signing up from another allowed origin, such as a preview deployment, always
  takes the "different browser" path. Over plain HTTP (development) the cookie has no `__Host-` protection.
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
- A link's token is in the query of the request that shows its page, and a reset code is in the query of the
  app page it lands on, so both can appear in access logs. The token is spent by the button and expires; the
  code lasts five minutes, works once and needs the browser's secret.
- A session begun from a reset reports `amr` "password" after its first refresh.
- The HTTPS client checks certificates against the operating system's store: the container image needs
  `ca-certificates`. `tests/api/account.rs` has a test of the real connection to Cloudflare that runs only with
  `cargo test -- --ignored`.

## Email

`src/email_dispatch.rs` sends what is queued in `auth_emails` and `transactional_emails`, through Amazon SES
(API v2, signed in `src/sigv4.rs`). It is ported from the `process-email-queue` edge function. Its rules are
listed at the top of the file and pinned by `tests/email_dispatch.rs`. It runs inside the service every ten
seconds; there is no endpoint that triggers it. Several instances of the service can run it at once: each
message is handled under a lock of its own, so two workers never send the same one.

`/functions/v1/handle-email-unsubscribe` is the link and one-click header in ordinary mail. `GET` only checks
the token; `POST` unsubscribes.

`/functions/v1/ses-sns-events` (`src/functions/ses_feedback.rs`, `src/sns.rs`) is where Amazon SES reports,
through an SNS topic, that a message bounced or was reported as spam. A permanent bounce or a complaint puts
the message's recipient on the suppression list and records the feedback against the tenant that sent it
(which is what pauses a tenant's sending domain when too much of its mail bounces). Anyone can post to it, so:

- the address SNS is subscribed with carries a secret (`?key=<SES_SNS_URL_KEY>`). Without it the endpoint
  answers 404 before reading or fetching anything;
- a message is believed only when it names the configured topic and its signature (SHA-256) verifies against
  a certificate fetched over HTTPS from that topic's own SNS host (`sns.<the topic's region>.amazonaws.com`,
  at the path SNS keeps certificates under). The host is derived from `SES_SNS_TOPIC_ARN`, never matched by
  pattern: other names under `amazonaws.com` serve whatever their owner puts there;
- an event is acted on only for a message we have a record of sending (SES's id for it, kept when it was
  sent), and it suppresses the address that record says the message went to. The address an event names is
  not used, and the tenant is the one our record names, not one the event names.

Set-up on the AWS side, all of it required:

1. An SNS topic in the same account and region as SES, with `SignatureVersion` set to 2 (a topic signs with
   SHA-1 until it is; such messages are refused, with a warning in the log).
2. A topic policy that lets SES publish only for this account (`Principal: ses.amazonaws.com` with
   `aws:SourceAccount`, and `aws:SourceArn` where possible), and no other publisher. The account's own
   administrators can always publish; nobody else should be able to.
3. An HTTPS subscription to `https://<the app's address>/functions/v1/ses-sns-events?key=<SES_SNS_URL_KEY>`,
   with raw message delivery off, a delivery policy with more retries than the default (which gives up after
   about a minute), and a dead-letter queue, so that an event that arrives during a restart is not lost.
4. SES bounce and complaint events published to the topic (a configuration-set event destination, named in
   `SES_CONFIGURATION_SET`, or identity notifications). Turn on SES's own account-level suppression list too.
5. `SES_SNS_TOPIC_ARN` and `SES_SNS_URL_KEY` set here. Until then the endpoint answers 503.

Pinned by `tests/api/ses_feedback.rs`, whose signing keys are made when the tests run.

Differences from the edge function, on purpose:

- The secret in the subscribed address is new.
- The certificate host is the topic's own, derived from its ARN, with a fixed path and no query. The function
  accepted any `sns.<label>.amazonaws.com`, which includes a storage bucket named `sns`.
- An event only affects the address our send log says that message went to, and the tenant comes from that
  log alone. The function suppressed whoever an event named and, for a message it had no record of, believed
  the tenant tag the event carried.
- SHA-1 signatures are refused. The function accepted them.
- A reason on the suppression list is only made stronger (unsubscribe, then bounce, then complaint). The
  function let a later bounce replace a complaint.
- What an event stores besides addresses is cut to short strings.
- A certificate that could not be fetched or read is not asked for again for ten seconds, and at most two are
  fetched at a time.
- A redirect from SNS is not a success, for a certificate or a confirmation.
- A fresh event (up to five minutes old) about a message we have no record of sending answers 503, so SNS
  brings it back: SES can report a bounce before our record of sending is written. An older one is ignored.
- The suppression is committed before the feedback is recorded. If recording fails on malformed data, the
  answer is 200 (the address is already suppressed); on anything else it is 500 and SNS tries again.
- No endpoint and no service token. The old function was called over HTTP by a database job every two minutes;
  this runs every ten seconds.
- Trouble on SES's side pauses all sending and costs no message anything. Unreachable, a server error or "slow
  down": 60 seconds. The account refused, the day's quota used up, or the platform's own set-up wrong (a
  configuration set that does not exist, a mail-from domain not verified): 10 minutes. A 403 means wrong or
  rotated credentials, a missing permission or a clock far off, and pauses too. Before, a server error counted
  against each message, and a 403 moved a message to the dead-letter queue on every run. Only a message SES
  rejects as itself unacceptable is counted as failed, and it is set aside after five failures.
- Three platform messages rejected one after another, with none accepted in between, also pause sending for 10
  minutes: that pattern is a set-up fault (the platform's address not verified where mail is sent from), not
  three bad messages.
- A refusal that is about one tenant's own domain (no permission for it, its sending switched off) counts
  against that message alone.
- A message that was in front the last five times sending paused goes to the back of its batch, so that if it
  is what SES chokes on, the others are not stuck behind it. Each pause is noted against the message in front
  (`rate_limited` in the send log), never as a failure.
- What kind of error SES returned is read from its error type, not searched for in the text of the answer.
- Each message is handled under locks on its place in the queue, its id and its idempotency key, held while
  SES is called. "Sent" is logged and the message removed from its queue in that same transaction, retried
  there if it fails; an unsubscribe (token used, address suppressed) is one transaction too. Before, each was
  two separate writes and nothing stopped two runs sending the same message.
- A display name is cut at 60 characters and cannot contain `@` or an encoded word.
- The `From` of a platform message is always rebuilt from one address and a display name, never passed through
  as the message wrote it, and a reply-to must be one plain address.
- A message whose recipient is not a single plain address, or that has no subject or no body, goes to the
  dead-letter queue with the reason instead of being handed to SES. Line breaks in a subject become spaces.
- A message that came without an id is logged under its place in the queue (`auth_emails#123`).
- Unsubscribing does not replace a stronger reason already on the suppression list (a bounce or a complaint).
  Before, it overwrote it, after which account emails to a bounced address were sent again.
- The unsubscribe link points at `SITE_URL`, not at the Supabase project. A token is only ever letters,
  digits, `-` and `_`; anything else in a message's `unsubscribe_token` means no unsubscribe header.

Known limits:

- If SES accepts a message and the answer never arrives (a timeout), or the service is killed before "sent" is
  recorded, or recording fails repeatedly, the message is sent again later. The idempotency key does not help
  here, because nothing was recorded. When asked to stop (Ctrl-C or a termination signal) the dispatcher
  finishes the message in hand, within 15 seconds.
- A rejected message is tried again as soon as its claim runs out (about 30 seconds), five times, so within
  about three minutes. There is no growing wait: the service's database role cannot change a queued message's
  visibility, and adding that would need a migration.
- A message that makes SES fail every time (rather than reject it) is never counted and never set aside. It
  goes to the back of its batch after five pauses, but each time its turn comes sending pauses again, until
  its time limit passes. A message with no `queued_at` has no time limit.
- A pause is global even when its cause might not be. A 403 on one platform message, or a quota error on one
  oversized message, pauses everything; so does a pause set by one instance for the others.
- Two messages for the same new recipient handled at the same moment: the second waits for the first one's
  unsubscribe token for up to three seconds, then is left for the next pass.
- If the database ends transactions that sit idle for under about ten seconds (`idle_in_transaction_session_
  timeout`), a slow call to SES loses its locks and its record: do not set that below 15 seconds for this
  service's role.
- A message that came without an id is logged under its place in the queue. If a queue is ever dropped and
  recreated, those places start again and such a message could match an old record and be dropped.
- Which error type SES returns for a tenant whose sending is switched off, and for an exhausted daily quota,
  is from the documentation, not from a run against SES.
- The trust sits with whoever writes to the queues: a message's `tenant_id` selects that tenant's verified
  domain, its `reply_to` can be any single address, its display name is free text, and idempotency keys are
  shared across tenants. The dispatcher checks shapes, not intentions.
- Up to 600 characters of an SES error are kept in `email_send_log.error_message`; that can include an
  address or identity name. Nothing secret is in it.
- A long non-ASCII display name is encoded as one word, longer than the 75 characters the standard allows.
- An SNS message is not checked for age: a captured genuine event can be posted again later by someone who
  also has the key. Its feedback is not counted twice, but an address taken off the suppression list by hand
  would be put back by replaying its old bounce.
- The signing certificate is trusted because of where it was fetched from (the topic's SNS host, over HTTPS);
  its own chain and dates are not checked. Keys are kept in memory (up to eight) until restart.
- A bounce is ignored, with a warning in the log, when our send log has no matching record: mail sent before
  SES ids were recorded or by anything that does not write the send log, a send SES answered without an id, a
  send that could not be recorded, or an event older than five minutes that arrived before the record. SES's
  account-level suppression list is the backstop for these.
- With the key, a caller can make the service fetch certificate paths from Amazon, two at a time. Without it,
  nothing.
- Nothing here has received a real event from Amazon: the tests sign with their own key and use a certificate
  built by hand. Before relying on it, run one bounce and one complaint from the SES mailbox simulator through
  a real topic, and check the certificate address, the signature, and that the id the dispatcher stored is the
  id the event carries.
- `SNS_ENDPOINT` (tests only: where SNS is reached instead of Amazon) is refused in a release build.
- The tenant-domain refresh job and the email preview function are not ported.
- The stand-in for SES in the tests checks the shape of the signature, not its value; the signing itself is
  checked against AWS's published test vectors. Nothing here has sent through the real SES: do that, with one
  message, before relying on it.
- The schema's `drain_email_queue` job still names the old function; it does nothing here and should be
  dropped at cut-over.

## Scheduled jobs

`src/jobs.rs` runs what the schema has scheduled in `cron.job`, in place of the `pg_cron` extension: once a
minute it starts each command that is due and records the run in `cron.job_run_details`. Schedules are read by
`src/schedule.rs`. Its rules are at the top of `jobs.rs` and pinned by `tests/api/jobs.rs`.

- Jobs run as the login in `JOBS_DATABASE_URL`, on connections named `pg_cron` (which is how the schema
  recognises a scheduled job's writes). That login must own the schema's functions, as the `postgres` role did
  under `pg_cron`. It must be a role of its own, different from the API's and the sign-in service's: start-up
  refuses the same connection string, but only you can make sure it is not the same role under another one.
  It should not be a database superuser: with one, anything in `cron.job` could read files and run programs on
  the database host. The service logs an error at start-up if it is.
- Whatever is in `cron.job` is run as written, with that login's full rights. The `username` on a job is a
  label and nothing more. Only the schema's owner can write to that table, or use the `cron` schema at all:
  the compat layer takes it away from PUBLIC outright and grants it to nobody, and a test checks the catalogue
  for any role that holds any right there. Never grant one.
- The connection must be a direct one, or a pooler in session mode. Through a pooler in transaction mode the
  per-job locks and settings would not hold.
- Several instances can run. A job runs once for each minute it is due (the run history holds each job and
  minute once, so this does not depend on anyone's clock) and never overlaps itself.
- A pass starts what is due and does not wait for it. Four jobs run at a time; the rest wait their turn, and one
  that has waited more than five minutes is not started.
- Each job is stopped at the time limit.
- At start-up the runner goes back over the last five minutes, so a restart that spans 02:00 does not cost the
  jobs due at 02:00.
- Times are UTC, as `pg_cron`'s were.

Before switching it on:

- 12 of the schema's 46 jobs are a single call to an edge function over HTTP (`net.http_post`). The post is
  never sent. When the function it names has been ported into this service (`src/scheduled.rs`), the runner
  calls that in this process in place of the post, under the same claim and recorded outcome as any job; the
  ported function has no HTTP address at all, so there is no caller to check.
  - A job is read as "a post to function X" only if the post is all it is: one `select net.http_post(...)`
    (optionally `as <name>`), whose first argument is `url := ...` ending in the literal
    `/functions/v1/<name>`, with nothing called in its arguments but `coalesce`, `jsonb_build_object` and
    `now`, no subquery but the vault look-up, and no comments or dollar quoting. Anything more (a second
    statement, a `from` or `where`, a function called in the body) would silently not happen when the post is
    replaced by a call, so such a job is not run at all, with a warning in the log once. Eleven of the twelve
    are read; `refresh-tenant-email-domains` posts only when a condition holds and is not.
  - What the job would have posted as a body is not passed on (none of the ported ones read it).
  - **A ported function is not SQL on the job's connection, so the database cannot be asked to cancel it.**
    Past the job's time limit, or when the service stops, its task is stopped where it stands. Each one does
    its work in small transactions and takes up on its next run what it did not get to. A panic inside one is
    that run's failure and nothing more.
  - **Ported:**
    - `compliance-expiry-reminders`: emails to workers 90, 60 and 30 days before a compliance document
      expires and on the day. Changed from the edge function, each deliberately: the day is counted in the
      organisation's own time zone (the job runs at 20:00 UTC, already the next morning in Australia, so
      "expires today" used to arrive the day after); a reminder missed on its day is still sent up to three
      days late, worded as it then stands, and a document is marked in the same transaction that queues its
      reminder so no tier is sent twice (before, a run that was cut short lost that day's reminders for
      good); former workers, and organisations that are not active, are not emailed; a document filed under
      another organisation's worker is not emailed; what people typed is escaped in the email; and a run in
      which any reminder could not be queued is recorded as failed, not as a success.
    - `qualification-expiry-reminders`: all of it is the database's `run_qualification_expiry_reminders()`;
      its summary goes to the log.
    - `drain_email_queue`: one more pass of the email dispatcher (which also runs on its own timer), where
      SES is configured; recorded as failed when SES is refusing the account, so the job's history shows
      whether mail is going out.
    - `deliver-webhooks`: see "Customer webhooks" below.
    - `load-public-holidays` (`src/holidays.rs`): loads Australian public holidays for last year to two years
      ahead from Nager.Date into `public_holidays`.
      - What the source says is checked before it is used: only dates in the year asked for, known
        jurisdictions, names of sane length. An answer that is too large, not a list, has more than 400
        entries, or would give any one jurisdiction more than 30 holidays in a year is not used at all, so a
        wrong or compromised source cannot make every day a holiday.
      - Nothing is ever removed.
      - Changed from the edge function: **a row a person entered is never overwritten**; only rows this
        loader wrote are updated (it used to overwrite the name and source of whatever was there). That is
        as far as the protection goes: **a holiday the source lists that an administrator deleted comes back
        at the next load**, because nothing records that it was removed on purpose; and a name edited in
        place on a row the loader wrote is overwritten again. Keeping a deletion needs the schema to record
        it, which it does not.
      - The run is recorded as failed when this year or next could not be loaded, or has no holidays at all
        after the load. A later year not being published yet is normal.
      - The job runs once a quarter and nothing retries a failed run, so within a run a source that fails is
        asked up to three times, a few seconds apart.
    - `check_rate_updates_daily` (`check-rate-updates`, `src/rate_watch.rs`): the daily watch for new NDIS
      price limits and the yearly SCHADS award and home care subsidy reviews. Each source is logged once for
      everyone and once for each active subscription of an active organisation (`rate_update_check_log`), and
      `rate_update_subscriptions` keeps when it was checked and the version last known. Changed from the edge
      function, each deliberately:
      - **The NDIS page watched is the support catalogue's own** (`/providers/pricing-and-payments/pricing/
        what-support-catalogue`, the page `scripts/load-ndis-price-guide.mjs` cites). Both pages were fetched on
        2026-12-17: the edge function's `/providers/pricing-arrangements/pricing-updates` now redirects (301) to
        the pricing arrangements page, which lists PDF and Word pricing schedules, and the site's links no longer
        carry a file name (`/media/<n>/download?attachment`), so the edge function's pattern found nothing on
        either page. A link counts when its title or text (or address) names a support catalogue, pricing
        schedule, PAPL or price guide and a financial year (`2026-27`); drafts, SDA schedules and PDF or Word
        files are not counted.
      - **The newest financial year's file is chosen, the same one whatever order the page lists them in**
        (of several for that year, the one with the greatest address, numbers compared as numbers). The edge
        function took the first match, so a reordered page flipped the fingerprint and notified everyone again.
        The fingerprint is still `<year>|<address>`, so a new upload for the same year is told once.
      - **The SCHADS (25 June to 8 July) and home care (1 to 14 July) reminders name the financial year that
        starts on that 1 July, in June and July alike**, so each is told once a year (the edge function named
        the year then ending in June and the new one in July: two notices, the first naming the wrong year).
        The day is Sydney's, not UTC's (the job runs at 19:00 UTC, already the next morning there).
      - **A new version is told to each subscribed organisation's administrators (`company_admin`) as a
        notification**, in the same transaction that records it as known, so it is neither lost nor repeated.
        The edge function only raised a `rate_update_available` system event, read by nothing but the AI
        billing agent, which is not on this stack. No system event is raised: nothing in the schema reads one,
        an unprocessed one stays `pending` in the monitoring counts, and its insert trigger queues a call to
        that agent carrying the service key.
      - **A broken watch is not silent.** When the page cannot be read (any status but 200, a redirect to an
        address that is not public, too large, too slow) or nothing on it is a catalogue for a financial year,
        the outcome is `fetch_failed` (with `reason` `fetch_failed` or `no_link_found`; the edge function logged
        a missing link as `no_change`), the platform's administrators are told (in the platform organisation,
        as the edge functions told them; at most once a Sydney day), what the subscribers knew stands, and the
        run is recorded as failed.
      - Subscriptions of organisations that are not active are not checked; every database step is checked
        (the edge function ignored their errors, and a failed read of the subscriptions reported success with
        none processed); the page is fetched as a webhook is sent (see "Customer webhooks"), at most 2 MB within
        20 seconds; the service-key and `X-Cron-Secret` checks are gone with the HTTP address.
      - The NDIS page's layout is the watch's weak point: if the site changes again, the platform's
        administrators hear of it the next morning, and the pattern needs changing here.
      - `rate_update_check_log` reads differently (nothing in `src/` reads it, so no screen changes): a
        subscription that already knows the version found is logged `no_change` (the edge function logged
        `new_version_detected` every day); a failed fetch's `detail` is `{ reason, why, page }` (it was
        `{ status }` or `{ error }`); rows also carry `fy`, `page`, `checked_for` and `alerted_on`, and a
        catalogue's `mime_hint` is `xlsx` for an `.xls` address too.
      - **Owner question: the first notice.** A subscription whose `last_known_version` is blank is told of
        whatever catalogue is current as new. That is every subscription today (in the development database
        all 34 `ndis_papl` ones), and every organisation the day after it signs up
        (`tg_auto_subscribe_rate_sources` subscribes it): its administrators are told the NDIS "has published a
        support catalogue for <year>", which may be months old. The edge function raised only a system event
        nothing on this stack reads. Left as it is until the owner decides: record the version quietly the
        first time, or word the first notice as "current" rather than "new".
    - `refresh-provider-register-quarterly` (`refresh-provider-register`, `src/provider_register.rs`): the
      official provider registers, also run by the Admin page's button; see "Server-side functions". A source
      that fails makes the run a failure, with the reasons recorded.
    - `dispatch-workflow-events` (`execute-workflow`, `src/workflows.rs`): tenant workflows. Migration
      `20261224000700_workflow_events_run_by_the_service` (applied to the development database; production
      apply is the owner's step, with the switch to this service) makes the job's command a single post to
      `/functions/v1/execute-workflow` that carries no key, which this runner never sends but replaces with
      the call here, and makes `dispatch_workflow_events()` bookkeeping only: it settles events the old
      dispatcher left behind, queues `invoice_overdue` for unpaid invoices past due, and removes finished
      events after 30 days, reading no vault secret and posting nothing. Every two minutes the service runs
      that, then claims due events in batches (`for update skip locked`; 20 a batch, at most 5 of one
      organisation, the organisations taken in turn rather than oldest first), runs each organisation's
      active workflows for the trigger, and settles each event through `_workflow_outbox_settle` (a failure
      waits 5, 10, 15 ... minutes and the fifth gives up, telling the workflows' authors, as before). It
      claims batch after batch while the run's 90 seconds last, up to 500 events a run, so one organisation's
      backlog empties about as fast as under the old dispatcher (50 events every two minutes, posted at
      once). An event may take 30 seconds; no new event is started after 90, and those claimed but not
      started are put back.
      - **One organisation's slow receivers take one place, for at most 30 seconds.** Four organisations'
        events run side by side, each organisation's in order, as a work queue: when one organisation's
        claimed events are done its place goes straight to the next one's, and more events are claimed as
        soon as none are waiting (never of an organisation whose events are running or waiting), so a slow
        organisation never makes the others wait for it to finish. Each organisation may use at most 30
        seconds of a run: its first event of the run has an event's 30 seconds, each one after it only
        what is left of the organisation's, and no event goes on past the run's 90 seconds; an event cut
        short by either is put back without counting as a try (its finished actions are recorded and not
        done again), and the organisation is not claimed from again in that run. The worst case: several
        organisations with slow receivers each hold one of the four places for up to 30 seconds, so with
        four or more of them the others wait for those seconds, and a run's other organisations get the
        remaining places and time. (Under the edge function each event was its own request; run one after
        another here, a single organisation with slow or dead receivers would otherwise take every run.)
      - **Only what `save_workflow` would have saved runs.** Migration
        `20261224000800_workflows_built_only_by_managers` lets only a manager, a company_admin or a
        platform_admin write `workflows` and `workflow_actions` (before it, any member, an employee, a viewer
        or a family login included, could write them through the data API, around `save_workflow`'s rule).
        A manager can still write them directly, so the engine also checks, at every event: a workflow runs
        only while its author is a member of the organisation holding one of those three roles (otherwise it
        is logged `error`, "not run: its author is no longer a manager or administrator ...", and nothing of
        it is done; so a workflow whose author has left or been demoted stops running); at most 25 active
        workflows a trigger are run, the oldest first (`save_workflow` sets no such limit: each one past
        the 25th is logged `error`, "not run: only the first 25 active workflows of a trigger are run ...",
        at every event), and the first 10 actions of each are read; of an action's settings only `url` (at most
        2,048 characters) and `to` (at most 320) are read, and of a workflow's name its first 200
        characters; and one event queues at most 20 emails (the rest are recorded as not sent, and the
        workflow's log is `partial`).
      - **Each action is done once.** Every action that has its outcome is recorded on the event
        (`workflow_event_outbox.action_results`, added by the migration), in the same transaction as its own
        writes, so an event tried again after a failure, a crash or a time-out runs only the actions not yet
        done (the edge function ran the whole workflow again unless its log row had been written). A webhook
        is recorded once its receiver has answered; a crash between the two sends it again, with the same
        `X-Delivery-Id`. An action that cannot succeed (no recipient, an invalid address, an address that is
        not allowed, a 4xx or a redirect) is recorded as failed and not tried again, and the workflow's log is
        `partial` with the reasons; one that may (a 5xx, 408, 425 or 429, no answer, a database failure) makes
        the event wait and try again for it. A database failure is the one action's alone: the event's other
        actions and workflows still run (the edge function's behaviour), and the failed one is tried again.
      - **A receiver that stays down now fails the event.** A webhook that cannot be delivered is tried
        again with the event; after the fifth attempt (about 50 minutes) the event is `failed`, the
        workflow's log is `error` ("gave up after 5 attempts: ..."), and the authors get the schema's "Workflow
        did not run" notification, even though the workflow's other actions (an email, a task) were done on
        the first attempt. The edge function logged such a run `partial` and the event `done`. The Workflows
        page's failed count rises accordingly.
      - `send_notification` and `create_task` go to the record's assignee, else its creator, else whoever
        caused the event, else the workflow's author: **the first of them who belongs to the organisation**
        (the edge function took the first one named, whoever's it was). `create_task` goes through
        `workflow_create_task` with the event's chain depth, as before.
      - `send_email` is queued with `message_id` `workflow-<event>-<workflow>-<place>`, the same for every
        try (the edge function's included the action's id, or a random one for the browser), from the
        organisation's name made safe for a sender's name.
      - `call_webhook` is a POST whatever the action says (the edge function used any method the stored
        configuration named), through the same safeguards as customer webhooks (resolved once, every address
        public, pinned; no redirect followed), within 5 seconds. **It is signed as `deliver-webhooks` signs**
        (`X-Signature`, `X-Webhook-Event`, `X-Delivery-Id`) **when the organisation has an active webhook
        endpoint at the same address with a signing secret and the workflow's author may manage webhook
        endpoints** (company_admin or platform_admin, the roles that may see the secret), and sent unsigned
        otherwise. (The edge function signed with an endpoint's secret even when the endpoint was switched
        off, and whoever wrote the workflow.)
      - Small differences: `workflow_logs.trigger_data.record_id` is JSON `null` when the record has no id
        (the key used to be absent), and the email's subject is cut to 200 characters.
      - No error text from the database, the HTTP client or a receiver is stored or told: each reason is in
        the service's own words.
      - Kept, and the owner's: `send_email` goes to any address a workflow's builder types, with no allow-list
        and no limit per organisation (only the 20 an event), under the organisation's name on the platform's sending domain; and a
        receiver cannot tell an unsigned workflow webhook from anyone else's post.
  - **Not yet, so this does not happen on this stack:** `proda-refresh-keys` (PRODA device keys lapse and
    claims stop), `dlq-processor` (failed automation events are not retried; it calls the `agent-trigger`
    function, which is not ported), `refresh-tenant-email-domains`.
  - **Gone with its segment:** `childcare-compliance-daily-checks`. The childcare (early learning) segment
    was removed from the product on 2026-12-07; migration `20261207090000` unschedules the job and switches
    the segment off for every organisation, and `20261207100000` removes its tables, its functions, its
    columns on shared tables and its settings (irreversible once applied: the data goes with the tables).
    Onboarding no longer accepts `care.childcare`.
  - **Deliberately not ported as it stands:** `run-scheduled-reports`. It reads any table a saved report
    names, with the service's rights and only a tenant filter (and the column list is passed through as
    written, which lets it reach related tables with no filter at all), and emails the rows to whatever
    addresses the schedule lists. Any member of an organisation, a worker included, can create or change a
    report definition; a manager can schedule one. So a manager can mail data their own access would not show
    them to any address, and a worker can re-point a report a manager has already scheduled. Who may define
    such a report and what it may read needs deciding before it runs here.
  - Compliance reminders still go out for a document whatever its `status`, as before, and are still
    subject to the email dispatcher's suppression list (someone who has unsubscribed gets none, though the
    document is marked as reminded).
- Three jobs that do run post from inside their functions: `sweep-unscanned-uploads` (uploads stay pending
  their scan), `shift-swap-sms` and `billing-grace-notices`. (`dispatch-workflow-events` did too, until
  migration `20261224000700`.) Several triggers post too. Each such post is a row in
  `net.http_request_queue` that nothing sends, and each row carries the service key in its headers. Keep the
  vault's `supabase_url` and `service_role_key` unset on this stack (most of these then do nothing), and empty
  that table before anything is ever pointed at it.
- Decide what the login is. In the development database it is `postgres`, a superuser.

Known limits:

- A minute is caught up only within five minutes. If the service is down from 01:55 to 02:10, a job due at
  02:00 does not run that day. (`pg_cron` did not catch up at all.)
- A job whose previous run is still going when it comes due again is skipped that time, with a line in the log
  and no row in the run history. (`pg_cron` ran it when the previous one finished.)
- Jobs that are not run (the 12 above, a schedule not understood, a job that waited too long for a turn) leave
  no row in the run history either: the monitoring that reads it does not show them. They are in the log.
- If four long jobs are all waiting on locks, nothing else starts until one ends or reaches the time limit.
- Only five-field schedules of numbers, ranges, lists and steps are understood. Names (`jan`, `mon`),
  `@daily`, intervals in seconds, `$` and a step on a single number (`5/15`) are refused; such a job is
  reported once in the log and never run.
- A command that begins a transaction, changes something and does not end it is rolled back and recorded as
  failed. One that only reads, or only sends a notification, inside an unfinished transaction is recorded as
  succeeded (the notification is lost).
- When the service is asked to stop, no job begins after that; running jobs get about four seconds and are
  then cancelled, so each ends rolled back and recorded as failed. (That is a job that is SQL. A ported
  function cannot be cancelled by the database: it watches for the stop itself and ends as failed, or is
  stopped with the process; either way its next run takes up what was left. See below.) A command that commits part-way through
  keeps what it committed. If the process is killed outright instead, the database lets a running statement
  finish; that run stays recorded as running and is closed as failed later by the next runner, even though its
  work may have been kept. The job is not run twice for that minute either way.
- The database's time limit applies to each statement of a command. The runner's own limit (the same, plus
  half a minute) applies to the command as a whole; past it the runner asks the database to cancel the job and
  drops its connection. For a ported function only the runner's limit applies to the whole; each of its own
  statements has a limit of five minutes.
- A job's `database` and `nodename` are ignored: every job runs in the one database.
- What happens when the database is away for a minute, and when the job queue is full, have no tests of their
  own. A database built before this change needs rebuilding (`db/build.sh`): the run history has a new column.

## Customer webhooks

Events an organisation asked to be sent to an address of its own (`webhook_endpoints`, `webhook_deliveries`).
Every five minutes the scheduled job sends those that are due (`src/webhooks.rs`). The contract with receivers
is the edge function's:

- a JSON body, with `X-Webhook-Event`, `X-Delivery-Id` and
  `X-Signature: t=<epoch>,n=<nonce>,v1=<hex>`, where `v1` is HMAC-SHA256 of `<t>.<n>.<body>` under the
  endpoint's secret (receivers should refuse anything older than five minutes);
- delivered at least once (a run cut short between sending and recording sends again; `X-Delivery-Id` lets a
  receiver drop the repeat);
- a failure waits 2, 4, 8 ... minutes, at most a day, and the twelfth is the last;
- ten failures in a row switch the endpoint off and tell the organisation's managers; redelivering from the
  API console switches it back on.

One thing about the body differs: it is the event exactly as the database holds it (`payload::text`, which
writes `{"a": 1}` with a space after each colon and comma), where the edge function sent JavaScript's
`JSON.stringify` of it. The signature is over the bytes that are sent, as before, so a receiver that checks
the signature against the raw body is unaffected; one that compared the body to a string it built itself
would not be.

**This is where the service calls wherever a customer tells it to**, and the same safeguards
(`webhooks::fetch_public`, `webhooks::post_public`) serve the other addresses it is given rather than ones fixed
in its code: a workflow's webhook, a provider register's file, and the NDIS pricing page (a `GET` follows at most
three redirects, each checked, resolved and pinned like the first, and reads at most the size it is allowed). So:

- only `https://`, no credentials in the address, no internal names (`localhost`, `.local`, `.internal`,
  `.corp` and the like), no address that is private, loopback, link-local or a cloud metadata address, in
  any spelling. An IPv6 address must be in the space given out for the public internet and not in a part of
  it set aside (or be an IPv4 address written as IPv6, itself public);
- **the host name is resolved once, here, as a full name; every address it resolves to must be public; and
  the request is made to exactly those addresses.** The edge function checked the name and then let the
  request resolve it again, so a name that answered "public" to the check and "internal" to the request got
  through. If the name cannot be resolved nothing is sent and the delivery is retried (the edge function sent
  on the name alone when it could not resolve at all). A name that does not resolve is not counted against
  the endpoint's ten failures: it may be this side's resolver that is in trouble;
- no proxy from the environment; a redirect is a failure and is never followed; the HTTP client retries
  nothing on its own; at most five seconds to resolve and ten to send;
- nothing of the service's own (no token, no cookie) is sent, and the receiver's answer is not read beyond
  its status;
- a delivery to an address that is not allowed is parked and its endpoint switched off. **The customer is
  told that the address is not allowed, not which internal address a name led to** (that is in the service's
  log): otherwise an endpoint would be a way to map the inside of the network one name at a time. Redelivering
  does not switch such an endpoint back on (migration `20261206110000`: redelivery re-arms an endpoint only
  when the breaker switched it off, and only when a delivery was actually put back in the queue; before, any
  member of staff could switch on an endpoint an administrator had switched off, by redelivering anything).
  An administrator can still switch any endpoint back on from the console.

**One organisation cannot hold up another's deliveries.** A run takes at most 25 deliveries, at most 5 for
one endpoint and 10 for one organisation. Everything waiting for an endpoint that is off is parked in one
step at the start of a run and takes none of those places (before, each took one, so a switched-off endpoint
with ten thousand queued held everyone up for a day and more). The body is never parsed here, so no payload
(one nested hundreds deep, say) can make a run fail. An event larger than 256 KB is parked, not sent. One
delivery's trouble with the database is that delivery's alone. Each delivery follows its endpoint as it is at
that moment (switched off, re-pointed or given a new secret since the run began).

What to know:

- Any port is allowed on a public address, as before, and the check is on addresses, not on who owns them:
  an organisation can point a webhook at any public address. What it learns back is only "delivered",
  "could not connect", "timed out", "request failed" or the status code.
- An endpoint's `is_active`, `consecutive_failures` and `disabled_reason` can be written directly by the
  organisation's administrators (the schema's policy allows every column). So an administrator can re-arm
  an endpoint the service switched off. That is the schema as it stands.
- While the old edge function could still be running against the same database (during cut-over), both
  would send. Switch the old schedule off first.
- Not tested against a receiver on the public internet, only one standing in on this machine with names
  resolved as each test says; TLS to a receiver, and the system resolver, are therefore not exercised by the
  tests.

## File storage

`/storage/v1` speaks what the browser's storage client speaks, for the five things the app does with files:
upload, download, make a link (`createSignedUrl`), remove, and list a folder.

A file is a row in `storage.objects` and its bytes in an S3-compatible object store. **Who may do what is
decided by the schema's policies on `storage.objects`, unchanged**: each route does its work on that table as
the caller, and touches the bytes only once the database has agreed.

- **Upload** (`POST /object/<bucket>/<name>`, the client's form or the bare bytes; `x-upsert: true` to
  replace). Before a byte is read, the row is written as the caller and undone again: a caller the policies
  refuse costs nothing and stores nothing. Then the bucket's size limit (never more than 32 MB) and allowed
  types are applied, the bytes go to the store under a fresh random key (`<bucket>/<uuid>`, recorded in the
  row's `version`; never anything of the file's name), and the row is written for real. If that fails, the
  bytes are taken out again. At most 8 uploads are held in memory at once; further ones wait 5 seconds and are
  then asked to retry, and a file that has not fully arrived within 2 minutes gives its place up. Large
  `participant-reports` and `fetch-ndis-price-guide` requests share these 8 places; the public forms
  (`submit-form`) have 4 of their own and never take one of these. Once the
  file has arrived the rest is finished whether or not the caller is still there, so hanging up cannot leave
  bytes without a record.
- **Replace** needs the right to change the existing file. Only `avatars` gives it (to the owner); in every
  other bucket an upload to a name that is taken answers 409, with or without `x-upsert`.
- **Download** (`GET /object/<bucket>/<name>`): the row is read as the caller; no row, no bytes.
- **Link** (`POST /object/sign/<bucket>/<name>` with `{ "expiresIn": seconds }`, up to ten years): made only
  for a file the caller can read at that moment. The link names exactly that bucket, name and stored file (the
  row's id) and its expiry, under a signature made with a key derived from `JWT_SECRET` (so a link is never a
  sign-in token, nor the reverse; changing `JWT_SECRET` ends every link). When a link is used there is no
  caller, so two things are asked of the database again: that very file still exists (a different file later
  put under the same name is not opened by an old link; a file *replaced* in place keeps its links), and the
  upload scan is not holding it back (not yet clean in a bucket whose scan mode is `enforce`, or found
  infected in any bucket). Files are served with `Referrer-Policy: no-referrer`, and request logs record
  paths without their query, so a link's token is not written to them.
  **A link cannot be taken back** short of removing the file or changing `JWT_SECRET`: it keeps working after
  its maker signs out, leaves or loses access, for as long as it was made for. That is how Supabase's links
  behave too; it is an open decision whether to cap lifetimes per bucket or re-check the maker's access.
- **Remove** (`DELETE /object/<bucket>` with `{ "prefixes": [names] }`, at most 100): whole names only, and
  only those the caller may remove; the rest are passed over. Rows go first, then the bytes (finished even if
  the caller hangs up).
- **List** (`POST /object/list/<bucket>`): what is directly inside a folder, of what the caller can read.
  Signed-in callers only (the app never lists signed out, and the avatars bucket would otherwise give anyone
  the id of every user).
- Only an upload may be large; every other request body is limited to 64 KB.
- **Functions that store or link files for someone else** (`src/storage.rs`, "For server-side functions"):
  some functions hand out or file documents for a caller the bucket's policies do not admit (an auditor, a
  portal user, a subcontractor filing into another organisation's record). The function decides whether its
  caller may, then makes the link or stores the file as the service. A link made this way is the same signed
  link, served by the same route, so the checks made when a link is used still apply; it is also refused at
  once for a file the upload scan is holding back. It is given as an absolute address at `SITE_URL`
  (`<SITE_URL>/storage/v1/object/sign/...`), as Supabase's were, so it opens from a page on any allowed origin;
  this service must therefore be served at `SITE_URL` (the app's own address, which the unsubscribe link
  already uses for it). Without `SITE_URL` it is the path alone, which the browser reads against the page's own
  address. A file stored this way gets the bucket's size limit and allowed types, is entered for the upload
  scan, and is recorded in one transaction with the function's own rows (the document record, the audit
  entry): if any of it fails, nothing is kept and the bytes are removed.
- **Signed uploads** (`PUT /object/upload/sign/<bucket>/<name>?token=...`, Supabase's `createSignedUploadUrl`
  shape): a server-side function that has decided its caller may put one file somewhere hands out an address to
  `PUT` it to, with no sign-in (`compliance-business-profile`'s logo). The token names the bucket and the file's
  name, the types it may be declared as, the most bytes it may have, its expiry (at most a day) and its holder
  (whom it is for: a key the function chooses, of which the token, whose claims whoever has it can read, carries
  only a keyed hash, made with a key of its own derived from `JWT_SECRET`; for a logo, the holder is the buyer's
  email key, the plain hash the buyer's rate limits count under), signed with another key derived from
  `JWT_SECRET`. It is good once: the file is stored as the service (the bucket's limits apply, and it
  is entered for the upload scan) under a name that must not be taken, and the token's use is recorded in the
  same transaction (`rate_limit_log`, under the token's random id, looked for under a lock however long ago it was
  made), so it cannot be used again even after the file is removed. A failed try does not use a token up, but it
  may be tried at most 5 times (429 `too_many_attempts`), and a try is counted only once it holds a place: a
  request refused before that (503 `busy`, 409 `in_progress`) costs the token nothing, and a token used or tried
  out is refused at once (409 `duplicate`, 429), without waiting for a place. A token is tried once at a
  time (a second try while one is in progress is 409 `in_progress`), and so is a holder (a try of another of its
  tokens while one is in progress is 409 `in_progress`, from any network), so one holder never holds more than one
  place; no more is read of a request than the bytes the token allows and 64 KB for the form around them,
  announced or not (a chunked body is cut off as it arrives); files arriving this way hold at most 2 of the 8
  places uploads share, so they cannot keep signed-in uploads waiting (503 `busy` unless one of those 2 and one of
  the 8 have both come free within 5 seconds, one wait for the two), and the files of one network (an IPv4
  address, an IPv6 /48: the network the hosting layer reports) at most one of those 2 (503 `busy` at once beyond
  it), so no one network can hold them all; and once it has a place a request must arrive within 5 seconds and a
  second for every 85 KB it may carry (the 2 MB logo: 30 seconds), not the 120 seconds a signed-in upload has (408
  `too_slow`). A file whose first bytes say it is not the PNG, JPEG, GIF, WebP or PDF it was declared as is
  refused. Answers `{ "Key": "<bucket>/<name>" }`, as Supabase did.
  The places, and the tokens, holders and networks in progress, are counted in each process's memory: with more
  than one replica of the service, each has its own, so every one of these limits is multiplied by the number of
  replicas. Open, an owner question: one person can still hold both places. A holder holds at most one and a
  network at most one, but a dual-stack line is two networks (its IPv4 address and its IPv6 /48), and holders cost
  nothing to whoever can sign in (any confirmed login but an auditor's is a buyer): with two logins on such a line
  one person can stall a try in each place for its full time (about 30 seconds for a 2 MB logo; 5 tries a token,
  10 tokens an hour a buyer), over and over, and every other signed upload is then 503 `busy`. Everyone behind one
  IPv4 address (office or carrier NAT) or inside one IPv6 /48 shares one share, so a second upload from there at
  the same moment is `busy` at once. The options are more places, or a wait for the network's own share (as
  submit-form's turns wait) instead of 503 at once. The time allowed assumes about 0.7 Mbit/s up: a 1.9 MB logo on
  a slower uplink is cut off (408, and the try is counted); allowing longer would hold places longer. And a holder
  whose try stalls (a phone that moves from Wi-Fi to its mobile network mid-upload, leaving the old connection open)
  has every other token refused (409 `in_progress`) until that try's time is up (about 30 seconds for a 2 MB logo),
  and the form says only that the upload failed: a newer try could take the stalled one's place, or the form could
  try the same address again after a pause on 409 `in_progress` and 503 `busy`.
- A link that asks for the file to be saved under a name (`&download=<name>`) has that name used with each
  `/`, `\`, control character and character that changes how a name reads (text direction, zero width) made
  `_`; when nothing usable is left, the file's own name is used. (Supabase passed the name on as it was, for
  the browser to make safe; before this, a name with a `/` in it was saved as its last part only.)

**Files are served so they cannot act as a page of this site.** The API shares the app's address, so an
uploaded HTML or SVG file opened in a tab would otherwise run with the signed-in user's rights. Every file is
sent with `X-Content-Type-Options: nosniff`; only PNG, JPEG, GIF, WebP, SVG and PDF are shown in place, the
images under `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`; everything
else is a download.

What to know:

- The declared type of an upload is the browser's word; it is checked against the bucket's list but the
  bytes are not inspected (a signed upload's first bytes are). Reading the bytes is the upload scanner's job.
- A failure between storing bytes and recording them (or between removing a row and its bytes) can leave
  bytes in the store that no row points to. They cannot be reached through the API; nothing sweeps them yet.
- Rows written by Supabase's storage answer 404 here: their bytes are not in this store. Existing files need
  copying across at cut-over (each to `<bucket>/<the row's version>`), which is not built.
- Names that could mislead are refused: control characters, backslashes, `.` and `..` folders, and invisible
  characters that change how a name reads (text direction, zero width).
- Not served: image resizing, resumable uploads, moving and copying, public buckets (there are none), and
  bucket management.
- A link is opened in a tab of the app's own address (`SITE_URL`), so the app's service worker must let it through: its
  navigation fallback (which answers other addresses with the app's page) skips `/auth/v1`, `/rest/v1`,
  `/functions/v1` and `/storage/v1` (`navigateFallbackDenylist` in `vite.config.ts`).
- Local development: any S3-compatible server on this machine, for example MinIO, with `S3_ENDPOINT` set to
  its `http://127.0.0.1:<port>`. The tests use a stand-in inside the test process. **The request signing has
  not been run against a real S3 service yet** (it is the same signing code as email, which matches AWS's
  published vectors).

## Upload scanning

Every stored file in a bucket whose scan mode (`upload_scan_policy`) is not `off` is checked for malware, and
the verdict is written to `upload_scans`. What a verdict *does* is the schema's business, unchanged: the read
gate on buckets in `enforce` mode, the buckets' own policies, and the check a link makes when it is used. This
replaces the `scan-upload` edge function and the HTTP call the schema queued to reach it.

Every 15 seconds the service takes the newest files still `pending` (up to 20) and, for each: fetches the
bytes from the store, works out what kind of file they really are from their first bytes, records their
SHA-256 and size, and sends them to the scanner.

- **The scanner is ClamAV behind the wrapper in `/clamav`**, the operator's own, in region. No file goes to a
  third party; the file's name and owner are not sent, only its bytes. The scanner has an HTTP client of its
  own that takes no proxy from the environment and follows no redirect.
- **Only an explicit clean answer is clean**: status 200 and `"Status":"OK"`. (The edge function matched the
  answer loosely, so `"NOT OK"` would have read as clean.)
- **Every file goes to the scanner, whatever it is called.** If the scanner finds something, the file is
  `infected`. If it finds nothing but the bytes are not what the name's extension says (a `.pdf` that is not
  a PDF), the file is `error` (`type_mismatch`), not clean. (The edge function did not scan such a file at
  all, so in most buckets, where `error` blocks nothing, renaming malware kept it from ever being marked
  infected.) As before, an extension outside the list the upload forms take (pdf, jpg, jpeg, png, webp, gif,
  doc, docx) counts as a mismatch; a name with no extension promises nothing.
- **No answer is not a verdict.** Scanner down, store down, bytes not in the store, an answer not understood,
  a refusal, a time-out: the file stays `pending`. It is tried again after a wait that doubles each time (1
  minute up to 30), and meanwhile the rest of the queue goes ahead of it, so files the scanner cannot get
  through do not stand in front of the others. Three such failures in a row end a pass (an outage costs three
  calls per pass, not one per file).
- **A file is given up on only when the scanner is plainly working.** After 5 attempts without a verdict a
  file is recorded as `error` (`no verdict after 5 attempts: <the last reason>`), but only if some other file
  got a verdict since its first attempt. While the scanner answers nobody, nothing is given up, however long
  that lasts. (The edge function recorded a scanner outage as `error` straight away, and nothing retried.)
- **A verdict is for the bytes that were scanned.** It is written only if the file still has the version that
  was read, under a lock on the file's row. A verdict arriving late does not overwrite one set meanwhile (by
  an administrator, say), except `infected`, which always stands.
- **New bytes under a name put its entry back to `pending`.** The schema's trigger now does this itself
  (migration `20261206100000_upload_scan_follows_the_bytes`): on a new row, and on a row given a new version,
  an existing entry's verdict and scan details are cleared (who the file belongs to is kept). Before, a file
  removed and stored again kept its old `clean`, and one replaced in place was never entered for a scan. The
  upload route does the same in its own transaction, so this also holds on a database that has not had the
  migration yet; anything else that writes files relies on the migration.
- **One scanner at a time**, however many instances run (an advisory lock held for the pass).
- Files stored with no entry at all (before their bucket was scanned) are given one on the first pass after
  start-up and then every 10 minutes, 500 at a time.

What to know:

- **To scan a file again**, set its entry back to waiting:
  `update public.upload_scans set scan_status = 'pending' where bucket = '...' and path = '...'`
  (or by `scan_status = 'error'` and `scan_detail`, for many at once after an incident).
- **Copy existing files into the store before switching the scanner on at cut-over.** A file whose bytes are
  not there is tried five times over about fifteen minutes and then recorded as `error`.
- What is remembered about failed attempts is in the memory of the instance: after a restart every waiting
  file is tried afresh.
- Only ClamAV is ported. The edge function could also use Cloudmersive or Scanii (`AV_PROVIDER`); those are
  third parties and are not carried over.
- `/clamav/clamd.conf` now has `AlertExceedsMax yes`: an archive too large or too deep for ClamAV to look
  through is reported as found, not passed as clean. It takes effect when the scanner is next deployed.
  Encrypted archives and password-protected documents still pass as clean (ClamAV cannot look inside them);
  whether to hold those back (`AlertEncrypted yes`) is a decision about how password-protected documents from
  participants should be treated, and is left as it was.
- Infected files' bytes are not removed (the schema removes an infected file's row only in a public bucket,
  of which there are none).
- A signed-in download (not a link) is governed by the bucket's own policy; in several buckets that policy
  does not look at the verdict. That is the schema as it stands.
- `pm-onboarding` and `sub-onboarding` have no scan mode set and are not scanned, as before.
- The logs name a file by bucket and version, not by its name (names contain organisation ids and may contain
  a person's name).
- The schema's `sweep-unscanned-uploads` job and its triggers still queue HTTP calls to the old function in
  `net.http_request_queue`. Nothing sends them. They must be removed before anything is built that does.
- Not tested against a real ClamAV wrapper, only a stand-in that reads the form and answers as it does.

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
| `ses-sns-events` | Bounce and complaint events from Amazon SES via SNS. See "Email" above. |
| `handle-email-unsubscribe` | The unsubscribe link and one-click header. See "Email" above. |
| `atomic-onboard` | A new login creates its organisation. One transaction, so it is all or nothing. Holds no module list or caps: `plan_default_modules` and `plan_max_modules` in the schema decide them. Sample data (`seed_demo_data`) is loaded once the organisation is made and committed, in a transaction of its own and all or nothing (the seed of `seed-demo-data`, below; as before, not subject to its production setting, so a new organisation that asks for a demo workspace gets one in production too); a failed load never undoes the organisation. The answer has the edge function's `demo_seeded`, `seed_status`, `seed_error` and `seed_failed`, changed as follows: `seed_status` is `complete` or `failed`, never `partial`; `seed_error` is a plain sentence naming the table and a plain reason, never the database's words; `seed_failed` is `{ table: reason }`, or `{ _seed: reason }` when what failed was outside the seed itself (the checks, recording the outcome, the commit), which is then also recorded for the demo banner, as the edge function recorded a seed that threw. On the free plan's one care programme the sample incidents are no longer reported to a regulator (see `seed-demo-data`). |
| `provider-portal` | What a subcontractor or referrer provider's login sees: its provider, the participants allocated to it (masked NDIS numbers) and its remittances, from `ndis_provider_portal_data`. |
| `ndis-admin` | The platform's administrators (`platform_admin`) manage NDIS providers: `overview`, `create_provider`, `link_user` (an existing login, by email; nobody is invited), `allocate`, `end_allocation`, `allocatable_clients`, `oversight`. Changed: `allocate` takes only a participant of the caller's own organisation (the list `allocatable_clients` gives), and not an archived one; the edge function took any participant id. Malformed ids, an unknown provider kind or supplier type, and an empty name answer 400; a subcontractor not cleared to deliver care is 409 `subcontractor_not_onboarded` and an unknown provider 404 `provider_not_found` (all were 500). `overview`, `oversight` and `end_allocation` still cover every organisation: they are the platform operator's view. |
| `integration-health` | The Integrations Status page, for organisation administrators: whether outbound email can be sent (this service's SES credentials), the email backlog, and public plans with no Stripe price. Changed: SMS, Stripe, bank feeds and the accounting connections are reported as not configured, because nothing on this stack sends a text, takes a payment or connects to them (the page words Stripe's as a missing API key); and "stuck" counts messages queued over an hour ago (within 30 days) that are still to be sent, where the edge function counted every message ever queued over an hour ago, sent or not. |
| `security-scan` | An organisation's last week of security events, summarised, for its administrators. Read as the caller, so the schema's policies on `security_logs` decide what is counted. |
| `sitemap-xml` | `GET`, no sign-in: the public pages and every published public knowledge article. Built at most once every ten minutes, by one request at a time. Changed: an article's `changefreq` and `priority` are used only when they are values the sitemap format allows (the edge function wrote them into the XML unescaped); only addresses on the site itself are listed (a canonical address elsewhere, or a path not starting with `/`, falls back to the article's own); an article with no slug and no path is left out instead of listed as `/knowledge/null`. At cut-over, the `/sitemap.xml` rewrite in `vercel.json` must point here instead of at the Supabase function. |
| `ndis-price-catalogue` | New, no edge function. `GET`, no sign-in, for the public NDIS price search and plan budget calculator pages (`/ndis/price-search`, `/ndis/plan-budget-calculator`): the national NDIS Support Catalogue (`ndis.papl_catalogue`) as in effect on today's date in Sydney, one row per item number (the newest version in effect, as `ndis_price_cap` picks it), with each version's source document and start date. Reads that table only, and only its item number, name, registration group, category, unit, quotable flag, three prices, start date and version, as the service in a read-only transaction: nothing any organisation keeps, so the table needs no policy or grant for anonymous callers. Built at most once every ten minutes, one build at a time, in a task of its own (a visitor who leaves does not cancel it); other requests get the last document built, also while a new one is built and after a build fails (tried again after 30 seconds). Only before the first build succeeds does a request wait, and a failure then is 503 `price_list_unavailable`. `Cache-Control: public, max-age=600`. About 130 KB for the 2026-27 catalogue's 976 items. |
| `generate-payslip` | A payslip to view or print, for an administrator or manager of the entry's organisation or the employee whose pay it is (signed in, or through the mobile app's PIN session). Finalised runs only. The slip is built by `src/payslip.rs`, the same HTML as the edge function's builder, pinned by golden output from it. Changed: administrators and managers can generate payslips again (the edge function's role check read a column `user_roles` does not have, so only an employee's own payslip worked); who is asking is checked before the entry is looked up, and an entry the caller may not have is answered as one that does not exist (404, was 403); each view is recorded in `audit_logs` in the same transaction, and no slip is given if it cannot be; "issued on" is the organisation's own date. |
| `deliver-payslips` | Payslips emailed for an approved run, by an administrator or manager: automatically (one email per entry, ever) or as a Resend of named entries. Queued as tracked email (`src/tracked_email.rs`), so the Payroll page shows each one's status. Changed: the check for an earlier send and the queueing are one transaction under a lock on the entry, so two deliveries at the same moment (automatic or Resend) cannot both queue a payslip; and a Resend to a corrected address goes at once (the "moments ago" check is per address). As before, the payment date shown is the UTC date of the run's approval. |
| `mportal-statement-resend` | A participant, or a family member with full access, asks in the care app for a month's statement by email. Filed as the caller by `mportal_request_statement_resend` (the schema's consent rules), queued as tracked email to their login address (`src/statement_email.rs`, the same email as the edge function's, pinned by golden output), and the request completed by `statement_resend_outcome` only where sending is set up; otherwise it stays with the care team. Changed: a month that is not a real date is `invalid_month` (was 500). |
| `send-transactional-email` | One of the app's templated emails, queued (`src/templates.rs`). Only the templates something on this stack sends: the demo invitation (anyone; answers a demo request from the last 30 minutes that is not a sales enquiry, to its own address, with nothing the requester typed; 5 an hour per network and 3 a day per address), a staff member's plain message and the invoice notification (signed-in `platform_admin`, `company_admin` or `manager` of an organisation; plain messages 30 an hour per person and 200 a day per organisation). Changed, each to stop the function being a relay on the platform's sending domain: the worker and subcontractor invitations, the compliance access code and purchase receipt and the trial notice cannot be sent (the edge function let any member of staff send any of them anywhere with any content; the worker invitation, which carries a sign-in link, is sent only by `worker-mobile-issue-invite` and the compliance access code only by `compliance-verify-email`, each in-process, and the senders of the others are not ported); an invoice notice goes only to one of the sender's own customers (a partner or participant whose email the organisation holds), at most 300 an hour per person and 2,000 a day per organisation, with its request fields cut to 100 characters (before, anyone who signed up a trial organisation could send it to anyone, without limit); the organisation named in a plain message or an invoice notice, and the notice's contact email and phone, are the sender's own; staff whose login belongs to no organisation are refused (platform administrators excepted); a recipient that is not one plain address is refused before anything is counted; the demo limit counts the network the hosting layer reports (`CLIENT_IP_HEADER`), not a forwarded-for header the request carries; idempotency keys are per organisation, and a message with the same key still on its way (within a day) is reported instead of queued again. Unsubscribe tokens are left to the dispatcher. The templates are written out by hand from the React Email ones: same words and look, not byte for byte. |
| `preview-transactional-email` | Every template rendered with sample data, for checking how they look. Only where `PREVIEW_API_KEY` is set, and only for a request that presents it; otherwise 404. |
| `public-api` | The API integrations call: `/functions/v1/public-api/v1/...`. OAuth2 client credentials (`POST /v1/oauth/token`, tokens for an hour, scoped), then `GET /v1/provider`, `/v1/shifts`, `/v1/claims`, `/v1/participants` (cursor-paged) and `POST /v1/bookings` (an `Idempotency-Key` required; a sandbox client's writes are simulated). RFC 7807 problem documents; 60 requests a minute per client. Changed: the per-client limit is exact (counted under a lock before serving) and every request is logged with its outcome; the token endpoint takes at most 30 requests a minute per network; a booking and its idempotency key are one transaction (one booking per key, however many requests arrive at once); a booking's times, text fields and `booking_url` (`http`/`https` only: the app opens it) are checked (422, where most reached the database and answered 500); a failure never carries the database's own error text; text with a NUL is refused; appointment times must carry their time zone (the edge function read a time without one as UTC); claims with no creation time come last, and paging through them ends; browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed any origin, but the API is for servers); list rows come exactly as the database writes them, while problem documents and `/v1/provider` have their keys in alphabetical order; `/v1/provider` reads the registration number and ABN from the organisation's own records (the edge function read a table kept per email address, so both were always null and credentials never showed as verified). |
| `auto-reorder` | Draft purchase orders (`PO-AUTO-0001`, ...) for each of the caller's organisation's products at or below its reorder rule's minimum that has no order still open (draft, sent or confirmed). Changed: managers and administrators only (the edge function let any member run it, family-portal logins included), and run as the caller so the schema's policies also apply (a write they refuse is 403, not "nothing due"); signed-out sessions refused; one run at a time per organisation (409 `already_running` meanwhile); each order made whole or not at all, with any that could not be counted in `failed`; a deleted order neither blocks a product nor causes a duplicate number; a deleted vendor is not ordered from; the order records who made it. Nothing schedules it and nothing in the app calls it yet; a dashboard-made hourly job, if one existed, was always refused, so reordering has never run on a timer. |
| `seed-demo-data` | A company or platform administrator (signed in, live session) loads the sample data into their own organisation (`{ action: "load" }`, the default) or clears it (`{ action: "clear" }`): the Settings page's Demo Data card and the demo banner's "Clear demo data". `load` is offered only outside production or where `ALLOW_DEMO_SEED=true` (otherwise 404 `not_found`, decided before the caller as before); `clear` everywhere. The sample set (`src/functions/demo_seed.rs`) is the edge function's: the same tables, rows and values, Australian, dated in the organisation's time zone, every row marked `is_demo_data` where the table has the column. `clear` is `clear_demo_data`: every demo row, the seed's three notifications and the recorded outcome in one transaction, or nothing and the reason (409 with a sentence the app shows). Changed: a load is one transaction, all or nothing (it went table by table and kept what had landed, reported as `partial`, which can no longer happen); a load into an organisation that already holds demo data (a demo row in any table that carries the demo flag, which is what `clear` removes, or a recorded complete load) is 409 `already_loaded`, and one while another load for it is running 409 `already_running`, each with a sentence the Settings page shows and nothing changed (a second load used to write the partners, workers, products and the rest again, then fail on the participants and invoices); the outcome is written to `tenant_settings.settings.demo_seed` by one statement that changes only that key, under the row's lock (the whole document was read and written back, so a settings change saved meanwhile was lost); dates and times are worked out by Postgres from `tenants.timezone`; a failed load names the table and a plain reason, and a refused clear the step and a plain reason, never the database's words (the edge function passed both on, and stored the load's in the settings the demo banner shows); a failure outside the seed itself (the checks, recording the outcome, the commit) undoes the whole load, is answered 500 with the failure body (`seed_failed` `{ _seed: reason }`) and is recorded for the demo banner unless another load is under way or demo data is there after all (the edge function kept the rows and answered 200 when only recording the outcome failed); a clear that fails outright (not refused by `clear_demo_data` but failed, as on a statement timeout) is 500 with a plain sentence; the request may be at most 4 KB (413); `POST` only (405 otherwise); browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed any origin); `ENVIRONMENT` takes only the five names above, and an empty one is production (the edge function also read Deno's `DENO_DEPLOYMENT_ENV`, took any other spelling, `prod` included, as not production, and took an empty `ENVIRONMENT` as not production, so `load` was open there); `ALLOW_DEMO_SEED` is, as before, one switch for the whole deployment (see Settings). With migration `20261217120000_demo_incidents_never_reported`, a demo incident is never routed to a regulator: before it, in an organisation with one care programme switched on (every free-plan onboarding with sample data, whose wizard starts on NDIS), the sample "behaviour" incident (high severity) had a pending NDIS Commission notification filed, chased as it fell due, the managers were told "Reportable incident - notify NDIS_COMMISSION", and since that notification is kept for its retention period every later `clear` failed (409, `step` `incidents`); in one with no single programme the managers were told "Reportable incident needs triage", which `clear` left behind. The edge function did the same. A demo incident routed before the migration keeps its notification, and `clear` stays refused for that organisation until the retention job removes it. Kept as the schema has them, and each needs a schema change: `clear` removes every notification in the organisation that has one of the seed's three titles, whoever it is for (only the seed writes these titles, but any member may write a notification); and `clear_demo_data` refuses only when a real record is linked to a demo one in a table that itself carries the demo flag, so real records in the 74 other tables that refer to demo rows with `ON DELETE CASCADE` (a medication, eMAR entry, behaviour support plan, service agreement or family portal login on a demo participant, shift notes on a demo shift, timesheets, leave or screening on a demo worker) are removed with them, unreported, although the banner says real data is not affected; real records in the 38 tables that refer to demo rows with `ON DELETE SET NULL` (a message thread or form submission on a demo participant, a service agreement on a demo plan) are kept but quietly lose that link, also unreported; only `NO ACTION` or `RESTRICT` references make the clear refuse (409). |
| `qualification-signed-url` | The Auditor Portal's View button on a worker's qualification: a 15-minute link to its document. For a signed-in auditor whose live assignment covers the worker's organisation, asked as the caller of `list_employee_qualifications_for_auditor` (so View opens exactly what the list shows); the stored path must be in the qualification's own `{tenant}/{employee}/` folder. Changed: the branch for the organisation's administrators and managers is gone (it read a `tenant_id` column `user_roles` does not have, so it never admitted anyone, and staff open these documents through storage); the auditor's gate is the list's, so an assignment in `result_submitted` can open what it sees, and nothing can be opened once the Auditor Portal or Compliance Docs module is off (an auditor holding an id could still get links); a database failure is 500, not 403; nothing about a qualification is said to a caller whose list would not show it, not even whether it exists: no such qualification, a deleted one, and one whose worker is missing or in another organisation are 403 `Forbidden`, like one the caller may not see (the edge function answered 404 `Qualification not found` to anyone signed in), and whether it has a document is said only to a caller who may see it; every open is recorded in `audit_logs` as `auditor_document_opened` (with the assignment, worker, bucket and qualification type), as the schema records an auditor's open of any other worker document (`auditor_open_worker_document`), in the transaction that makes the link, so only opens that were given a link are recorded (the edge function recorded none); a file the upload scan holds back gets no link; the link is at `SITE_URL` (see "File storage"); the request is read only once the caller has been checked, and may be at most 4 KB (413 `Request too large`); browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed any). |
| `mportal-document-url` | The care app's Documents screen: a 5-minute link that saves a document the provider has shared, for the participant or a family member with full access. `mportal_document_access` decides, as the caller, and records the open. Changed: the access check, its audit entry and the link are one transaction, so an open is recorded only if a link is given (the edge function logged opens that failed); a file the upload scan holds back (not yet clean where required, or infected) is `file_unavailable` (the edge function signed it without asking the scan); a session that has ended, and an access token that is invalid or has expired, are `unauthenticated` (the edge function sent such a token on to the database and answered its refusal as 500 `access_check_failed`); the file is saved under the document's name with `/`, `\`, control characters and characters that change how a name reads made `_` (see "File storage"); the link is at `SITE_URL`; the request is read only once the caller has been checked, and may be at most 4 KB (413 `payload_too_large`); browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed any). Not checked: the screen moves its own window to the link (`location.assign`). Supabase's link was on another site, so an iPhone that has the care app on its home screen opened it in a browser view over the app; this one is at the app's own address, inside the app's scope, so there it may open inside the app itself, without a way back. Worth trying on an iPhone before cut-over. |
| `participant-reports` | A subcontractor or provider field worker engaged with a participant files an external report (OT, physio, GP, specialist) into the participant's record in the participant's own organisation, lists their entity's reports and opens one. Engagement by `_caller_delivery_entity`, as the caller; the rest as the service. Changed: an upload that worked answers `{ ok: true, document_id }` (the edge function stored the file and its record and then failed on a coding error, so every upload answered 500, the audit entry was never written, and retries filed duplicates); the file, its document record and the audit entry are one transaction, and the bytes are removed if it fails; only the screen's file types are taken (PDF, Word, JPEG, PNG: the name's extension, and a declared type that matches it or none; 415 otherwise), recorded as the extension's type (the edge function took any file with any declared type); a plan-management entity cannot upload (the narrowing `log_participant_note` already has, migration `20260804102000`; listing and opening are unchanged); requests up to 22 MB (a 15 MB file as base64), with the caller's token and session checked before the body is read; a request that may be large (over 64 KB, or of unstated length) waits up to 5 seconds for one of the 8 upload places it shares with storage (then 503), one user may hold at most 2 of them, counted together with their `fetch-ndis-price-guide` imports (a third request is 429), and one that takes more than 2 minutes to arrive is 408 (a 20 MB request needs about 1.4 Mbit/s); every field but the file is read only if it is a string, and anything else is skipped as it is read, never built in memory; a file name over 200 characters keeps its extension (the edge function cut it off; with the type check that would be 415); a title with a NUL character is 400 (it failed after the file was stored); no error carries the database's or the store's own words; a failure of the engagement check is 500, not "not engaged", and a `participant_id` that is not an id is 400 (it was 403 "not engaged"); links are at `SITE_URL`; browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed any). Kept, and open: `_caller_delivery_entity` picks one entity with `LIMIT 1` and no order, so a user in two entities engaged with the same participant may get either, call to call. |
| `family-portal-data` | What the web family portal shows a family contact: the participant (masked NDIS number), the last 30 completed visits and the next 7 days' with the worker's name, the care plans' dates and status once the participant has made their sharing choice, and the contact's own last 20 ratings. Attendance fields only, as before. The contact is a signed-in family login (live session, linked to an active, approved, unrevoked, unexpired record; the newest if several) or, failing that, a legacy `access_token` in the body (at least 10 characters, checked by `family_portal_user_from_token`); the app's public key is anonymous (`src/functions/family.rs`, shared by the three family portal functions). Changed: a record with no participant is 404 `Portal user has no subject` (was 500), and `last_login` is stamped only after that check (it was stamped first); visits on the same day come in time order; at most 20 loads a minute per contact (429; there was no limit, though the Admin page's security checklist says 20 a minute; the page loads once per visit, and again on returning to its tab after 30 seconds, and like any failure a 429 makes it forget a saved access token); an access token that names no contact is counted against the network it came from, and after 60 in a minute that network's wrong tokens get 429 `Too many attempts — please try again in a minute.` instead of 401 until the minute has passed (the same count for all three family portal functions; every token is still looked up, so a valid token is never refused for its network; valid tokens and signed-in logins are not counted); origins are `ALLOWED_ORIGINS` (it allowed any). Kept: the participant's own row is returned whatever their sharing choice (only care plans wait for it), and consent is not looked up again on each read. |
| `family-portal-chat` | The family portal's live chat: `open` (the contact's chat that has not ended), `send` (starts a chat on the first message) and `poll`, each with the chat's messages. A chat is only ever its contact's. Laya's assessment of a family message is still the database trigger's. Changed: the newest 200 messages, oldest first (it was the oldest 200, so a long chat stopped showing replies); a send without `session_id` goes to the contact's open chat, and a contact's sends are decided one at a time, so two first messages at once start one chat (each used to start another); 12 sends a minute and 100 an hour per contact (429), whether or not the send names its chat, so one contact cannot flood the care team or use up the organisation's Laya allowance; `message` must be text with no NUL; wrong access tokens are counted per network (see `family-portal-data`). Origins are `ALLOWED_ORIGINS` (it allowed any). The widget shows none of the new refusals' words (it reads `error` only from a successful answer): a 400 or 429 appears as a generic failure, and the message stays in the box. Not limited: `open` and `poll` (the widget polls every 5 seconds). |
| `family-portal-feedback` | A family contact rates a visit (`positive` or `issue`; an issue also notes the care team's timeline) or refers someone (`action: "referral"`). Changed: `shift_id` must be one of the participant's visits in the contact's organisation (404 `Shift not found`; the edge function wrote any id as the service, past the schema's rule that a rating's visit is in its organisation); the timeline note names the new rating (`entity_id` was the participant's id, which the reference map says it is not) and is written with the rating, both or neither (its failure was ignored); every field is checked (text only, trimmed; comment and notes 2,000 characters, name 2 to 200, phone 50, address 500; `care_type` `ndis` or `aged_care`, the two the form offers, `ndis` when absent), 400 saying what is wrong; 30 submissions an hour and 100 a day per contact (429); a record with no participant cannot rate a visit (404, was 500); wrong access tokens are counted per network (see `family-portal-data`); origins are `ALLOWED_ORIGINS` (it allowed any). The portal shows none of these refusals' words (it reads `error` only from a successful answer): a 400 or 429 appears as a generic failure, and its form fields have no length limits of their own. Kept: a referral's `submitted_by` is the family record's id; a `shift_id` of 0, like an empty one, is general feedback. |
| `send-family-access` | Staff (`platform_admin`, `company_admin`, `manager`, of the record's organisation) email a family contact their portal link and access code: automatically once when the record is created, or as Resend (a new link every time, except moments after another request to the same address). Each send issues a new 90-day token, stored only as its hash. Tracked email (`ref_type` family_portal_user), so the page shows its status; the email's words are the edge function's (`src/templates.rs` `family_access`, not sendable by name through `send-transactional-email`). Changed: the check for an earlier send, the new token and the queued email are one transaction under the tracked-email lock on the record, so two sends at once change the token once, and an email that cannot be queued leaves the old link working (the token used to be changed first); a record whose request is not approved is refused (409 with a sentence the page shows, `code` `access_not_approved`; its token would not have opened the portal); a record whose participant has not consented to share their information with that contact is refused (409 with a sentence the page shows, `code` `consent_required`), asked again at each send because each is a new 90-day link (it also renews a lapsed one). Consent is either record the schema keeps: a current consent to share with family (`has_active_consent(participant, 'share_information', null, 'family', null)`, the question the staff page and `family-verify` ask before access is granted), or the participant's current choice for that contact (`family_portal_access`, `evidence_ref` the record's id, written by `mportal_set_family_access` when they choose in the app or staff record it on the contact's sharing setting). Before, a resend after a withdrawal emailed a fresh link. Now refused where the edge function emailed: a contact the participant nominated in the app, once approved, until the participant has chosen what to share with them (the schema says nothing is shared until they do), and a contact staff added for a participant with neither record (made before the staff page asked for consent, or whose consent was withdrawn or has expired); a record with no participant is not asked about; the link is built on `SITE_URL`, and with none set nothing is sent (503 `site_url_not_configured`; it sent a relative link); no database error text in answers; the body is read only once the caller has been checked, and may be at most 64 KB (413 `Request too large`); origins are `ALLOWED_ORIGINS` (it allowed any, so that hosts other than production could call it). Kept on purpose: the token is in the link's query string, as before; the portal page removes it from the address bar and history as soon as it has read it. |
| `trial-set-plan` | During the 30-day trial with no card, an organisation's administrator (`company_admin` or `platform_admin`) switches its plan (free, starter, professional, business) and billing cycle, with no Stripe call: `tenants.plan` (the schema's plan trigger reallocates the modules) and the organisation's platform billing row (the oldest), kept in status `trialing`. Only while `tenant_trial_status` says `trial`. Changed: one transaction, with the organisation's row and its platform billing rows locked before the trial is checked, so the plan and the billing row change together (the edge function changed the plan first, and a failure between left them disagreeing) and two switches at once cannot each add a billing row; a billing row that carries a Stripe subscription (one that is not paid, such as cancelled or incomplete, since a paid one ends the trial) is never made `trialing`: it takes the plan and cycle and keeps its status, dates and Stripe ids as Stripe left them, so the switch still works (making it `trialing` with its Stripe id in place made the organisation read as paid, on the chosen tier, with nothing charged); the caller is checked before the request is read, in a transaction closed before the read, and again where the change is made, so nothing is held while a request arrives; the request may be at most 16 KB (larger is 400 `Invalid JSON`) and must arrive within 10 seconds (408 `too_slow`); an ended session is refused; a database failure is not described to the caller; browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed any). |
| `submit-super-batch` | Records a super clearing-house batch for one of the organisation's pay runs (Finance and Payroll pages): `manual_pending` with a `MANUAL-<milliseconds>` reference, once per pay run and provider (a repeat answers the same batch, `replayed`). Nothing is lodged with a fund: the Beam clearing house is not built, as before. Changed: run as the caller, so the restrictive staff-only write policies on `super_batches` apply: managers and administrators only (403 `forbidden`; the edge function wrote with the service key, so any member who was not an auditor could record a batch), auditors refused as before (403 `auditor_read_only`), both said before the request is read, in a transaction closed before the read (nothing is held while the request arrives), and checked again where the batch is written; a draft pay run is refused (409 `payroll_run_not_approved`; a batch on a draft made `discard_payroll_run_draft` refuse with `super_already_batched`, so anyone could stop a draft being discarded); a batch holds the run's super records not yet lodged (in no batch and not paid, the ones `correct_payroll_entry` still changes): its total and employee count are those records (each amount to the cent, as before), not the request's figures (the screen sends the run's records, so for a run batched once nothing it shows changes), and they are linked to it in the same transaction (the screen still links the run's records itself afterwards, to the same batch on a replay); a run whose records are all lodged is 409 `super_already_batched` (the edge function recorded a second batch for the other provider or for another key, with the same total, and the screen then moved every record to it, so the run's super was counted twice and the first batch kept none of its records), and so is a run any of whose records is already in a batch, even one with a record added later (`correct_payroll_entry` adds one for an entry that had none), because the screen links every one of the run's records to the batch it has just recorded, which would take the earlier batch's records from it; the pay run is locked while the batch is recorded, so a correction of one of its entries under way (`correct_payroll_entry` locks the run) is waited for and its new amount counted, or comes after and finds the record batched, and two batches for one run are made one after the other; `provider` is `beam` or `manual`, the two the screen offers (400 `invalid_provider`; any text was stored); a caller's own `idempotency_key` is at most 200 characters with no NUL (400 `invalid_idempotency_key`) and cannot answer another run's batch (409 `idempotency_key_reused`); the default key is `<run>:<provider>` with the run id as the app writes it, however the request wrote it (capitals, braces); a record's `superAmount` may be 0 (a worker with no super for the period has a record of 0, and the edge function's rule that it be over 0 stopped the whole run being batched; a negative one is still 400 `invalid_records`); a run with no super records is 409 `no_super_records`; a run id that is not a UUID is 404 (was 500); the request may be at most 3 MB (413 `payload_too_large`; 5,000 records as the screen sends them are about 1.8 MB) and must arrive within 30 seconds (408 `too_slow`), and it is read without building what is not used (the records are checked one at a time as they are read and none is kept, and every field but `provider`, `payrollRunId`, `records` and `idempotency_key` is skipped as it is read), so a request takes no more memory than its own size (as JSON values, 3 MB of list took about 100 MB); an ended session is refused; browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed any). |
| `fetch-ndis-price-guide` | Managers and administrators import the NDIS Support Catalogue (CSV; the screen converts an XLSX first) into the organisation's `ndis_price_guide`, columns found by header name as before. "Sync from NDIA" (no CSV) answers, as before, with where to download the catalogue: **nothing is fetched from any outside address** (the NDIA publishes no API). Changed: managers and administrators only and never auditors, checked before the request is read (in a transaction closed before the read), and the import is written as the caller so the restrictive `staff_write_*` and `auditor_no_*` policies apply (the edge function let any member, a Tier 1 auditor included, overwrite the guide with the service key); the CSV is parsed properly, one row at a time, keeping only the items (a quoted field may hold commas, doubled quotes and line breaks; one quoted line break broke every row after it), a quote never closed or a NUL is 400, and so is a row with anything past its 256th column; of the request only `csv_data` is kept: every other field, and a `csv_data` that is a list or an object (400, as before), is skipped as it is read and never built in memory (as JSON values, a 10 MB request of list took about 400 MB); rows whose first cell starts with `#` are left out, as the repository's own template (`supabase/seed-templates/ndis_price_guide_template.csv`) says (the edge function imported its comment lines as items priced 0); a price cell that is not a number (`N/A`, `-5`, `'-`, `12abc`) skips its row, counted in `skipped` and listed in `skipped_rows` (first 50), never stored as 0 (a blank price cell is still 0, and so is a bare `-` or `$ -`, a spreadsheet's accounting-format 0, as before); formula characters at the start of a name, group or unit are removed, and an item number starting with one skips its row, so no apostrophe is ever stored; a blank unit leaves an existing item's unit as it is (writing `Hour` changed `Each` and `Day` items and reset their staged claim legs); a new item is effective from today (UTC) with source `csv_import` (it was left with no `effective_from`, which the bulk claim file and SIL claims never read, so imported items had no price cap there); an existing item keeps its dates, and one with none gets today's, which, as a change of unit does, makes the claim-legs trigger reset or re-check that item's staged claim legs, even where its prices are unchanged (once: after that it has a date); one the import changes is marked `csv_import`, no longer reading as an untouched `papl_catalogue` copy; items already as the file has them are not rewritten; `total_items` counts items written (it counted the file's rows, duplicates included) and the answer adds `inserted`, `updated`, `unchanged`, `skipped` and `skipped_rows`; a file that changes nothing says "The NDIS price guide is already up to date: all N items match the file" (the screen shows `message`); all of the file or none of it (written 200 items to a statement, each under the caller's own time limit), one import at a time per organisation (409 `import_in_progress`); the 5 MB limit is in bytes (it was UTF-16 units), and a request over twice that plus 64 KB is 413 before it is read; a request that may be large (over 64 KB, or of unstated length) takes one of its user's 2 shares of large requests (shared with `participant-reports`; a third is 429 `too_many_uploads`) and waits up to 5 seconds for one of the 8 upload places it shares with storage (503 `busy`), gives both back once the file is read, before anything is written, and one that takes over a minute to arrive is 408; an ended session is refused; a database failure is not described to the caller; browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed any). Kept: the unit is stored as the file gives it (the NDIA's own file says `H`, `E`, `D`, where the guide's seeded copies say `Hour`, `Each`, `Day`, so a first import changes those units and the claim-legs trigger resets those items' staged claim legs, as the edge function's import did); a blank group clears the item's group, as before; an existing item's prices are replaced in place, for every date (one row per item: no new version and no `pending_review` step), and its `review_status` (`dismissed` included) and `effective_to` are left as they are. |
| `submit-demo-request` | The public "Book a demo" form and the Pricing page's "Contact sales", anonymous: the form's fields checked as the form checks them, the Turnstile answer verified (action `demo_request`), 10 requests an hour per network, and the request stored in `demo_requests` as the service; the schema's triggers still apply (a limit per email address, and the lead made in the platform organisation's CRM with its operators notified; with no platform organisation it is 500 `routing_unavailable`, as before). Changed: the answer is `{ ok, id }` (the form reads only `id`; the lead's id and the number of operators notified are no longer told to an anonymous caller); the network is the one the hosting layer reports (`CLIENT_IP_HEADER`), counted for IPv6 by its /64 (the edge function believed the first `X-Forwarded-For` entry and counted each IPv6 address alone); as before only requests that pass the spam check count against the 10 an hour, so failed attempts cannot use that up; attempts of any kind are also counted, at most 600 an hour per network, before Cloudflare is asked (429 `rate_limited`), so no one network can make the service ask Cloudflare without end (someone sending hundreds of failed requests an hour can therefore still lock a shared address out for the hour; the number is generous on purpose); a name needs at least 2 characters once trimmed, as the database's own check does (a 1-character name reached that check and read "Please check your details"; it is now `invalid_name`, "Full name is required.", as an empty one was); a body that is `null` or not an object is 400 `invalid_json` (`null` was 500); text with a NUL is refused; the request may be at most 32 KB (413 `payload_too_large`) and must arrive within 10 seconds (408 `too_slow`); as for sign-up, a Turnstile answer must name this form's action; browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed any). |
| `worker-mobile-issue-invite` | Staff invite a worker to the phone app: a 7-day link (`<SITE_URL>/m/setup/<token>`, a random token in `worker_mobile_invites`) emailed to the address on the worker's record. A manager, company administrator or platform administrator of the worker's own organisation, or for a subcontractor's worker in a PRTCAS-managed space an active owner or administrator of that subcontractor (an activated space of the worker's organisation that it has not left). The email (`templates::worker_mobile_invite`, written out by hand from the React Email one, names escaped) is queued in-process as tracked email (`src/tracked_email.rs`, key `wmi-{invite id}`) from the platform's address, as before; `send-transactional-email` still refuses it by name. It names the subcontractor (trading name, else legal name) or, when it has no name, the organisation, as before. Changed: `setup_url` (the link itself, which sets the worker's PIN and opens a session) is returned to an administrator of the organisation, the callers the schema lets read invite tokens (`wmi_admin_all`), and, as the edge function had it, to the subcontractor's owner or administrator (no policy lets them read invites); a manager can still invite but gets `setup_url: null`, so the invite button offers no "Copy link", and where the email is not delivered (no SES credentials, or a suppressed address) a manager cannot onboard the worker at all although the screens tell them to copy the link (the invite button's warning; in Bulk invite each such row reads "email not configured — copy link" with no link, and the closing message points to a "Copy setup links" button that does not appear); withholding the link does not stop a manager taking over a worker's app access, in either of two ways: change the worker's email on the employee record (audited) and invite again, or link the employee record's `user_id` to a login of their own, open a worker session from it (`worker_mobile_session_from_login`) and set a new PIN (`worker-mobile-setup` `/set-pin`); closing both needs the schema to stop managers changing `email` and `user_id` on a worker who has a PIN; a new invite expires the worker's earlier unused ones (as Portals -> Remove does), so only the newest link works; at most 5 invites per worker in 24 hours, 50 per caller in an hour and 200 per inviting organisation (the subcontractor, for its workers) in 24 hours (429, which the screens show as "We couldn't send the invite"; in Bulk invite the rows past a limit read "record created, invite failed"), counted with the invite in one transaction under a lock on the worker, so a refused invite is not counted; a worker who is not active is 409 (a deleted one is 404, as before); with no `SITE_URL` nothing is issued (503; the edge function fell back to a hard-coded address); `delivery_configured` is whether this service has SES credentials; a suppressed address is not queued (`email_queued: false`, `email_error: "email not queued: email_suppressed"`), and an address that is not one plain address is 400 before anything is issued; the request is read only once the caller's token has been checked and their session found live, at most 4 KB; browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed any). Kept, and open: company and platform administrators can still insert, read and change invites, their tokens included (stored as they are), through the data API (`wmi_admin_all`), so the link's 7 days, "only the newest link works" and the limits bind this function only, and an administrator can make a working link for any worker of the organisation with no email and no record beyond the row; the email shows the organisation's name as its staff wrote it, also for an organisation the platform has not verified (the invite page shows "ProtectorCare" for those), and the worker's name as staff typed it in the subject. |
| `worker-mobile-setup` | Anonymous; the invite token or the PIN session in the body is the credential. `POST /complete` uses an invite once, sets the PIN and opens a 30-day PIN session; `/send-code` and `/verify-code` are the onboarding text-message check; `/set-pin` sets the PIN for a live PIN session (after an email and password sign-in, and Profile's "Change PIN"). The PIN is hashed as the edge functions did (`src/worker_auth.rs`: PBKDF2-HMAC-SHA256, 200,000 rounds, salt `pc-worker-pin-v1:{employee id}`, stored `pbkdf2$200000$<hex>`; a test pins it to values computed with node's `crypto.pbkdf2Sync`), so stored PINs still verify. Changed: nothing sends texts on this stack, so `/send-code` answers `{ ok: true, sent: false, reason: "sms_unavailable" }` for any token and issues no code, and the app lets the worker go on (the edge function did the same when Twilio was not set up; the number conversion, with a `00` international prefix read correctly, is ready in `worker_auth::to_e164`); an invite can be used once however many requests bring it at the same moment (its row is locked before `worker_mobile_complete_setup` runs, in the same transaction; two could both succeed before); an invite for a worker who is no longer an active employee is answered as expired and sets nothing up (it gave a working session); a suspended worker's setup is 403 `suspended`; `/complete` with a usable invite is limited to 30 per network in 15 minutes, and `/set-pin` to 5 PIN changes per worker in an hour (429, counted before the PIN is hashed; nothing limited how often either hashed before; the setup screen shows a `/complete` 429 as "Couldn't finish setup — try again", with no hint to wait); PINs are hashed in a pool of their own (as many at once as the machine has cores), apart from staff password checks, and a request that gets no turn within 3 seconds is 503 (`/complete`: `busy`, which the app shows as "Couldn't finish setup"; `/set-pin`: "Busy right now. Try again in a moment.", which it shows as written); `/set-pin` refuses a session whose worker is no longer active (401 `invalid_session`); `used_ip` and the audit address are the network the hosting layer reports (`CLIENT_IP_HEADER`; none when it is unknown), and the session's device details are the service's own (`user_agent` cut to 500 characters, the app's `screen` cut to 40, `ip`, `via: "invite"`), not whatever keys the request sent; no error carries the database's own words (`/complete` passed them on); the unused `GET /validate` is gone (404 like every other path); requests are at most 4 KB; browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed any). Kept, and open: any live PIN session may replace the PIN and so clear its lockout, as `worker_mobile_set_pin` allows and Profile's "Change PIN" needs, so a stolen session can still become lasting PIN access; `/complete` replaces a PIN the worker already had, so whoever holds an unused invite link can take over the worker's app access; and `/complete` does not require the texted code (`mobile_verified_at`), so the text check adds nothing on the server. |
| `worker-mobile-pin-verify` | A worker signs in to the phone app, or unlocks it, with their email and 4-digit PIN, and gets a 30-day PIN session (`{ ok, reason, remaining_attempts, locked_until, session }`). `worker_mobile_verify_pin` keeps its lockout (5 wrong PINs lock the worker for 15 minutes). Changed: the per-network limit (20 failed attempts in 15 minutes, then 429 `rate_limited`) counts the network the hosting layer reports, not the first `X-Forwarded-For` entry, which the sender writes; it is exact (counted and recorded under a lock on the network, so a burst cannot get past it), counts failed attempts only (a right PIN is not held against a facility's shared Wi-Fi), and removes rows over a day old as it goes; an email with no worker behind it (none, a former or deleted employee, one who has not set a PIN) answers in the same shape and sequence as a worker's wrong PINs, with the same work, counting down and locking for 15 minutes after five, per address (a hash of it in `rate_limit_log`), where the edge function answered `invalid_credentials` at once and so told anyone which addresses were workers' (Login shows both as "Email or password isn't right", then the lock time; the lock screen, which showed "Wrong PIN — 0 attempts left" for `invalid_credentials`, now shows the same); not exactly as a worker, though: a worker's count is kept until their next right PIN, which the stand-in cannot know of, so it forgets its failures after a day, as for a worker who signs in daily, and a first try at a worker who has mistyped since their last sign-in, or tries spread over days, can still tell the two apart; an email on more than one active employee's record with a PIN is answered as an email with no worker behind it, and no PIN is checked, unless the request names one of those records as the worker the phone last signed in as (`last_employee_id`: the app keeps the id of the worker whose session it last held, through sign-out, and Login and the lock screen send it; then only that record's PIN is checked, against its own lockout), where `worker_mobile_lookup_by_email` took either record. Emails are not unique, not even within an organisation (`idx_employees_tenant_email` is a plain index), and anyone can put an address on a record of their own: staff on their organisation's records, and any worker on their own, from the app's profile (`worker_mobile_update_details`, which refuses only an address on another record of the worker's own organisation) or, with a login, by updating their employee record directly (`employees_worker_field_guard` lets workers edit their email). So any choice made from the records could be steered by whoever wrote the other one; what the worker's own phone remembers cannot be. Open: the rule for an address on two records lets a PIN-enrolled worker learn whether an address belongs to a PIN-enrolled worker anywhere on the platform (put it on their own record, then sign in without naming their record: their own PIN works only if no one else holds the address); closing it needs worker emails with a PIN to be unique across organisations, or the app always to name its worker. Also open: on a phone that does not remember them (a new phone, or the app's storage cleared), a worker whose address someone else has put on a record with a PIN cannot sign in with their PIN until that record goes or an invite sets the app up on that phone (Login shows "Email or password isn't right", then the lock text), and their organisation cannot see or remove a record in another one; a worker employed by two organisations signs in with a PIN to the one their phone last held; wrong PINs for one worker sent at the same moment are decided one at a time, so a burst tests no more than the five the lockout allows; the `employee_id` form is gone (the app never used it; it salted with the id as typed, so an uppercase id only used up the worker's attempts, and it let anyone holding an employee id lock that worker out or learn whether they had set a PIN), and an email is always required (`last_employee_id` only chooses between records that hold it; the edge function ignores it, so the app can send it to either); PINs are hashed in a pool of their own (as many at once as the machine has cores), apart from staff password checks, and a sign-in that gets no turn within 3 seconds is 503 `busy` and not counted against the network; one worker (or one address that is no worker's, counted the same way) gets at most 30 PIN checks in 15 minutes, right or wrong, counted before hashing (then 429 `rate_limited`, not counted against the network), since the network's limit counts failures only and a single known PIN could otherwise keep the hashing pool full and add a 30-day session each time (the screens show "Couldn't sign you in. Try again."); browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed any). Kept: `suspended` (403) is said only once the PIN is right; each sign-in issues a new session and leaves the worker's others as they are. |
| `compliance-verify-email` | Anonymous, from the success page after a compliance-template purchase: `{ action: "request", email }` emails a 6-digit code (10 minutes, one use) when the email holds an active entitlement and answers `{ ok: true, message }` either way, so nobody can tell who is a customer; `{ action: "verify", email, code }` answers `{ ok: true, token, email, expires_at, documents }` (a 24-hour session for `compliance-doc-download` and `compliance-business-profile`, stored only as its SHA-256; the active documents the email's entitlements cover) or `{ ok: false, reason }` (`invalid_code`, `no_code`, `expired`, `locked` 429, `wrong_code` with `remaining_attempts`); five wrong codes lock the code for 15 minutes. Codes and tokens are hashed exactly as the edge function hashed them (PBKDF2-HMAC-SHA256, 200,000 rounds, salt `pc-compliance-otp-v1:{email}`, pinned to the vectors of `src/test/compliance-access-tokens.test.ts`'s own hashing), so codes and sessions it issued still work. Changed: emails are matched by equality on the lower-cased address (the edge function's `ilike` let `_` stand for any character, so `j_mith@x.com` was sent a code for `jsmith@x.com`'s purchases and saw their document list); entitlements count only while `active`, for the code and for the documents; requests for a code are limited to 5 an hour per network, 3 an hour per email from one network and 10 an hour per email in all (any email, customer or not), and the limit of 3 per email from one network keeps one network from using up an address's 10 and so keeping its owner from asking for a code: that takes four networks (the edge function limited only the network, by a client-supplied `X-Forwarded-For`, so anyone could flood an address with codes), 429 `{ error }` as before; checks are limited to 20 an hour per network (there was no limit), 429 `{ ok: false, reason: "rate_limited" }`; the limits are counted on the network the hosting layer reports (`CLIENT_IP_HEADER`, an IPv6 /64 as one), and an IPv6 network also as part of its /56 and its /48 (one subscriber may hold a /56 or a whole /48): requests 10 an hour per /56 and 40 per /48, checks 40 per /56 and 160 per /48, so a /56 gets two /64s' worth and, where each household has its own /56, it takes four of them to use up a /48 (where one subscriber can be given /64s in several /56s of a /48, as on some mobile carriers, one can alone); a request's limits are counted all or nothing: looked at in one transaction, each exactly, under the lock `check_rate_limit_window` takes for it (the same lock key, `worker_auth::RATE_LIMIT_LOCK`, pinned by a test to the function's definition in the migrations, so the two cannot drift apart), narrowest first (the network, its /56, its /48, then the email's), and the request is counted under all of them only when every one has room: one refused by any limit is counted by none, so a household retrying while its /48 is used up does not also use up its own /64's and /56's allowance and stay refused past the /48's hour, and one refused for the address (3 from one network, or 10 in all) is counted against no network; limits and answers are the same for any address, customer or not; every check is recorded with its real outcome (the edge function recorded all as failed), in one transaction with the code's count and the session, and a code's checks are decided one at a time; hashes are compared in constant time; a code is hashed for a non-customer too, and the email is queued after the answer, so the time an answer takes does not tell them apart; with no turn at hashing within 3 seconds the answer is 503 `{ error: "busy" }`; old rows are removed as it runs, a bounded batch each time (codes a day after they expired, sessions 7 days after they expired, attempt records of every action after 7 days, so the `download` records `compliance-doc-download` writes too; nothing pruned them); the code is queued in-process as tracked platform mail (template `compliance-access-code`, which `send-transactional-email` does not send by name), not through another function with the service's key; an email longer than 320 characters or with a control character is 400 `invalid email` before anything is counted (a NUL was a 500); requests are at most 4 KB, arriving within 10 seconds (413 `Request too large`, 408 `Request too slow`); browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed `PUBLIC_SITE_ORIGIN`). Kept: a code that cannot be emailed is answered exactly as one that was (logged). Open: the network limits count networks, not people, so whoever has many (IPv4 addresses from a pool, IPv6 space beyond one /48) gets each one's allowance, and the households of one /48 share its allowance (four busy ones can use it up for the hour, or one subscriber who can get /64s in four of its /56s; the rest are then refused, with the same answer); the per-email limits hold whatever the network (at most 10 codes an hour to an address). Open, as before (owner decisions): anyone can still lock a buyer's newest code for 15 minutes with five wrong guesses, from any network (the limits make it cost a request and five checks, and the buyer may ask for a new code, which is not locked, unless four networks have used up the address's requests for the hour); closing it means counting a check against a code only when it comes from the browser that asked for that code (a random id returned with the request and quoted with the check), which changes what the page sends. After a request, a guessed code answers `wrong_code` for a customer's address and `no_code` for anyone else's, so request-then-guess still tells who has bought (within the limits); closing it needs a decoy code or count for non-customers. |
| `compliance-business-profile` | A compliance-template buyer's business details, which `compliance-doc-download` stamps into personalised documents. The buyer is the session token in the body (`compliance-verify-email`), or else a signed-in login whose session is live, by the email on that login (confirmed; not an auditor's); a token that is present but not good is refused, never passed over for the login, and an email in the body is never used (401 `{ error: "unauthorized" }`). `get` (the default): `{ profile }`; `upsert`: the fields checked as the edge function's schema checked them (trimmed text of a set length, or `null`; `prefill_enabled` true or false; left-out fields kept), `{ profile }`; `upload-logo` `{ contentType, sizeBytes }`: `{ path, token, signedUrl, sizeBytes }`, a signed upload the browser `PUT`s the logo to (see "File storage"); `attach-logo` `{ path }`: `{ ok: true }`. Changed: an auditor login is no buyer (401): `create-auditor` makes auditor logins already confirmed for any address a company administrator types, so the email on one proves nothing about who holds the mailbox, and auditor logins are read-only (`trg_auditor_read_only` refuses their writes to this table, but this function writes as the service); an auditor who has bought templates uses the emailed code, as a guest does (the edge function served them); the data API refuses them the same way: migration `20261223181600_auditor_logins_do_not_read_buyer_profiles` adds a restrictive read policy on `compliance_business_profiles` (see below); `upsert` no longer checks the buyer's own verified email as an address (the edge function's schema did, with zod's `email()` and 255 characters, so a buyer whose address passed `compliance-verify-email` but not zod, such as one with `!` or `#` in it or a non-ASCII domain, could never save); logos are PNG or JPEG only (what `compliance-doc-download` embeds and the form's file picker offers; SVG and WebP were accepted and never embedded); the signed upload is bound to the declared type and size (2 MB at most), 10 minutes and one use, and its bytes must be what they are declared as (the edge function's took any type or size the bucket allowed); it may be tried 5 times (a try refused for want of a place, 503 `busy`, is not one of them), once at a time, and its holder is the buyer's email key (never the email; the token carries only a keyed hash of it), so a buyer's tokens are tried one at a time (409 `in_progress`, from any network) and one buyer, like one network, holds at most one of the two places signed uploads share (counted per process: see "File storage", which also has the owner question of two logins on a dual-stack line holding both), and the logo has 5 seconds and a second per 85 KB of its size to arrive (2 MB: 30 seconds); with no object store set up `upload-logo` is 503 `Logo upload is unavailable`; at most 10 logo uploads an hour per buyer; `attach-logo` takes only a path `upload-logo` issued to the same buyer (the file name carries a signature over their email, so it is `logo-<24 hex>-<32 hex>.<ext>`, which the form shows truncated after "Current:", where it was `logo-<milliseconds>.<ext>`; the logo folder alone is not one-to-one with emails, so a buyer could attach another's logo), and only once the logo is uploaded; a logo added before the details are first saved is kept for that save: `attach-logo` answers `{ ok: true }` and creates no profile (so `get` stays `null` and the form keeps what the buyer has typed), and the first save takes the newest logo the buyer uploaded within the day (`attach-logo` removes their other waiting ones; the edge function changed nothing, answered `ok`, and the logo was lost); logos are not left behind: the logo `attach-logo` replaces is removed from storage if it is in the buyer's own folder and no other profile names it (the edge function left every replaced logo behind), each `upload-logo` removes the buyer's uploads that no profile names but the newest before it answers, and asks for a batch (20) of any logo in the bucket that no profile names and that is more than a day old to be removed in the background (nobody waits for it, one such sweep runs at a time in a process, each replica of the service running its own and their batches never overlapping, since each passes by the logos another has locked (`skip locked`), one asked for while another runs follows it, a logo it has locked is looked at again in a statement of its own so one a profile started naming meanwhile stays, none starts once the service is stopping, and the service waits up to 15 seconds for one in progress when it stops, together with the email dispatcher and the job runner), each with its upload scan entry; requests about one buyer are decided one at a time under a lock on their logo folder and then on their email, always in that order, so the buyers whose emails share a folder take turns (two of them acting at once could each lock logos the other was waiting for, and one was refused with a database deadlock); the unused `logo-url` action is gone; a bad `contentType`, `sizeBytes` or `path`, and text with a NUL character in it, are 400 (they were 500); failures never carry the database's or the store's words; requests are at most 16 KB, arriving within 10 seconds (413 `Request too large`, 408 `Request too slow`); browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed any unless `PUBLIC_SITE_ORIGIN` was set). Kept: any signed-in login but an auditor's may keep a profile under its own email; profiles belong to an email, not an organisation (the table has no `tenant_id`). The data API, too: the table's read policy (`Users view their own business profile`) gives any signed-in login the row whose email is the `email` in its token, so an auditor login made for a buyer's address (by `create-auditor`, which still runs on the Supabase stack and is not ported; the logins it made stay) read that buyer's details, ABN, ACN, address, phone and contact person included, with `GET /rest/v1/compliance_business_profiles` (its writes were already refused by `auditor_no_insert`, `auditor_no_update` and `auditor_no_delete`), and `compliance_doc_entitlements`' read policy (`Users see their own entitlements`, by `user_id` or the same token email) gave it that buyer's purchases (scope, document, amount, Paddle transaction and customer ids, invoice email, prefill, tenant and the guest download token). Migration `20261223181600_auditor_logins_do_not_read_buyer_profiles` adds a restrictive `SELECT` policy for `authenticated` on each, `using (not (select public._caller_is_auditor_login()))` (on the purchases `user_id = (select auth.uid()) or` that, so a purchase made under the auditor login's own id stays its own): `_is_auditor_login`'s role, assignment and `auditor_accounts` mark, and `account_type` `external_auditor` on the login, the rule this function applies (`_is_auditor_login` is closed to clients, so the policies call a SECURITY DEFINER wrapper that answers only about the caller; evaluated once per query). Production needs this migration applied (the owner's step). The frontend's one direct read of the profiles (`loadProviderProfile` in `src/lib/ndis-claim-repo.ts`) filters on `tenant_id`, a column the table does not have, so it fails as it is; the templates page (`ComplianceDocs.tsx`) no longer shows an auditor login the purchases of the address it was made for. `compliance-doc-download` (an edge function, not ported) reads both tables as the service and stamps the profile and logo into the PDFs it returns: its resolver (`resolveComplianceEmail`, through `supabase/functions/_shared/compliance-buyer-claims.ts`, pinned by `src/test/compliance-buyer-claims.test.ts`) now refuses a signed-in auditor login by the same rule (`account_type` in the token, or `_is_auditor_login` asked as the service, refused if the database cannot answer), as it does for the edge `compliance-business-profile`; production needs those edge functions deployed (the owner's step). Open, an owner question about `create-auditor` (not ported; the logins it made stay): it makes auditor logins already confirmed for any address a company administrator types, and the rule knows them by the `auditor` role, an assignment, the `auditor_accounts` mark or `account_type` `external_auditor` in the login's metadata; only the metadata marks a login whose role insert and clean-up delete both failed (the edge function ignores both failures), and while sign-in is Supabase's (GoTrue) a user can change their own metadata with `auth.updateUser` (this service's `PUT /auth/v1/user` changes only the password), so such a login can remove it and is then a buyer of the address it was made for, here, in the data API and in the edge resolver; closing it means the lasting mark for every login with that metadata (a backfill into `auditor_accounts`, and `create-auditor` writing the mark), or porting `create-auditor` so that a login is never made without its role. The migration also grants `_is_auditor_login` to `service_role` by name, which this function's auditor check and the edge resolver call it as (it worked only through default privileges), and its wrapper runs with an empty `search_path`. |
| `print-document` | The Print buttons (Finance, Care Plans, Clients, Incidents, Schedule, Documents, Compliance, Employee Documents, and the Auditor Portal's worker documents): an A4 page `{ html, title }` for `invoice`, `care_plan`, `incident_report`, `shift_report` and `client_profile` (`src/print_html.rs`, the edge function's own HTML, pinned by golden output from its builders), or a 10-minute link `{ url, title }` to a stored `client_document` or `document_compliance` file. One transaction as the caller, so the row-level policies decide who prints what. By type: staff (`manager`, `company_admin`, `platform_admin`) print every record of their organisation; any other member prints invoices, care plans, client profiles and client documents (the schema lets every member read those); a support worker (a member with an employee record) prints only incidents they reported or are assigned to and their own shifts, while a member without one (`viewer`) reads every incident, shift and compliance row (the policies narrow only members with an employee record); a shift report printed by anyone the `employees` policies show no worker's record (auditors, members without an employee record) says the worker is "Unassigned" (no screen offers them one). A stored file opens only if the caller may read the file itself, not only its row (any member can write a client document's path, and a worker their own compliance rows): a client document's file must be in the organisation's part of the files bucket and pass that bucket's read rule as the caller (`file_belongs_to_my_tenant`: a worker's `{tenant}/employee-docs/{employee}/` folder is staff's and that worker's alone); a compliance document's file (`compliance-docs` or `worker-documents`) opens for staff and a live auditor anywhere in the organisation's folder, for the worker the row belongs to only in their own `{tenant}/{employee}/` folder (where their uploads go; the rule of `worker_documents_read`), and for no one else (the compliance-docs bucket gives members no read of worker files, only of the purchased templates, which print-document never serves); a file outside the caller's folders is 404 `file_not_found`, a caller none of these allow 404 `not_found`. A Tier 1 auditor (`current_user_is_auditor`: the `auditor` role or a login in `auditor_accounts`) prints any type, but only while their assignment with the organisation is live (`_auditor_live_assignment`), each print an `auditor_export` audit entry written in the transaction before the answer, and the page watermarked; portal and family logins have no organisation (403 `no_tenant`, as before). Changed: every read was made with the service's rights and filtered by organisation alone, so any member could print any record and have any client or compliance file linked, including a row they wrote themselves naming a colleague's file; a member without an employee record no longer opens compliance files (no screen offered them one); NDIS and aged-care numbers are decrypted by `decrypt_client_pii` as the caller (staff only, and the decryption is recorded against the person, as `decrypt_client_pii` records it: `entity_type` `clients`, no `entity_id`, the participant in `new_data.client_id`; `svc_client_pii` put the participant in `entity_id`), so everyone else, auditors included, gets the masked number the rest of the app shows (the edge function decrypted them for anyone with `svc_client_pii`, recording no person); an auditor's live assignment was checked only for compliance documents, and an ended assignment can leave the auditor's profile stamped with the organisation, which the policies read; the edge function knew an auditor by the `auditor` role alone; dates and times are in the organisation's zone (`tenants.timezone`; Australia/Sydney if unset or unknown; the zone names the database knows are read once per process, as `pg_timezone_names` reads the whole time-zone database each time), written by the database exactly as `toLocaleString("en-AU")` / `toLocaleDateString("en-AU")` write them (they were in UTC, 10 or 11 hours off, the "Printed" date too); the shift report's Progress Note is the latest note recorded for that shift (`client_notes.shift_id`), not the participant's latest note from any shift, and with several attendance records the latest check-in is shown (none was); each HTML print's `print_jobs` row is written in the same transaction and nothing is printed without it (500 `print_not_recorded`; the edge function meant to record every print but ignored a failed write), except an auditor's, which the schema refuses and which its `auditor_export` entry records; stored files are not in `print_jobs` (its `document_type` check takes only the HTML types, so every such write failed), so each open is recorded in `audit_logs` as `print_document_opened`, an action only the server may write (migration `20261217100000` adds it to `audit_server_only_actions()`; production apply is the owner's step), and an auditor's by its `auditor_export` entry and, for a compliance document, `auditor_open_worker_document`'s own `auditor_document_opened`, with the link; a file the upload scan holds back is 409 `file_unavailable`, a missing file or one outside the caller's folders 404 `file_not_found`, and a record the caller cannot read, or an id that is not one, 404 `not_found` (all were 500 `internal_error`); the request is checked before the caller's organisation is looked up, so an unknown type (400) or an id that is not one (404) is answered so even for a login with no organisation (the edge function said 403 `no_tenant` first), and a method other than POST is a bare 405 (it was `{ error: "method_not_allowed" }`; the app always POSTs a valid request); a participant the organisation has removed is hidden by `clients_select`, so their own profile is 404 (no screen lists them); line items are in their sort order and goals, supports, contacts and plans in the order they were added (no order before); the request may be at most 4 KB (413 `payload_too_large`), read only once the caller has been checked; the link is at `SITE_URL`; browsers on other origins are not served. Kept: the HTML itself; the auditor watermark's lines, except that its email is the one in the caller's token (it was read from `auth.users`) and "Exported at" is its audit entry's time, the transaction's start; a removed participant is still named, with their numbers as above, on their care plans, incidents and shift reports (read as the service, in the organisation alone, for a record the caller can read); an unknown type is 400 `unknown document type: <type>`. |
| `submit-form` | The platform's public front door, anonymous: every public intake, complaint, whistleblower, referral, reimbursement, plan-review, provider and careers application form (`src/lib/submitForm.ts`, `IntakePage`, `PlanReviewRequestPage`, `ReimbursementPage`), as JSON or as a form with the document in `file`, with the same twelve form types and the same answers (`{ ok, id, attachment }`, `{ ok, id }` for a job application, `{ ok }` for feedback and the honeypot, `{ ok, deduped }` for a repeat, `{ error }` with the edge function's codes). Feedback goes to `feedback_submissions`, the rest to `form_submissions` with a `received` event, in the platform organisation, except a job application, which goes to the organisation that published the position (`svc_careers_position_tenant`, then `svc_careers_apply`). A document (NDIS plan or claim evidence) is stored as the service in the private `intake-uploads` bucket (`storage::store_as_service`), so the quarantine trigger holds it for the upload scan, and is attributed to the organisation and submission in `upload_scans`; a reimbursement makes its `submitted` claim. Changed: a request that carries none of the headers the app's client always sends (`apikey`, `authorization`, `x-client-info`) is 403 `forbidden` before anything is read, so a page on another site cannot post a form (a plain form or text post needs no CORS preflight; any of those headers does, and only `ALLOWED_ORIGINS` pass it; the edge function took a post from anywhere); the network is the one the hosting layer reports (`CLIENT_IP_HEADER`, IPv6 by its /64; the edge function believed the first `X-Forwarded-For` entry and had no limit at all with no address), an unknown address counts under one shared `unknown` network, and the 10 an hour per network is counted atomically with `check_rate_limit_window` (the edge function counted stored rows and then stored, so a burst passed), after the checks that need no database and after the organisation is found, whether or not the request is then stored; feedback has its own 10 and, as before, is refused once the network has used up the forms' 10 (without using any of them); a count that cannot be made is 503 `rate_limit_unavailable`; at most 4 forms at once, across every network, are having their organisation found and being counted, the database work a request does before it has used any allowance (a fifth waits up to 5 seconds, then 503 `busy`, uncounted), so requests over their limit, or for a closed position, cannot keep the connection pool busy, and, counted in memory by each running service before a request waits for a turn, a network that has asked for one more than 30 times this minute (an IPv4 address or IPv6 /64; an IPv6 /56 as a whole, 60; an IPv6 /48 as a whole, 240) is refused, 429 `rate_limited`, a /56 or /48 being charged only for the attempts its narrower network was allowed and a full one entering none of its networks in the count, and a network (an IPv4 address or an IPv6 /48) holds at most 2 of the 4 turns, its other forms first waiting up to 5 seconds for one of its own (so up to 10 seconds in all before 503 `busy`), so one network cannot keep taking the turns from everyone else; counted submissions of any kind are also counted for an IPv6 network's /56 (60 an hour, `submit-form:ip56`: what an ISP commonly gives one household) and /48 (300 an hour, `submit-form:ip48`), in the same transaction as the network's own 10 (refused at any of them, nothing is counted), so moving between /64s gets a household no more than 60 an hour, and it takes five households of an ISP's /48 between them to shut the rest of it out for the hour, much as people behind one IPv4 address share theirs; JSON is read only up to 60 KB within 10 seconds (20,000 characters as before; 413 `payload_too_large`, 408 `too_slow`), a form only up to the 10 MB document plus 125,536 bytes (about 123 KiB: the payload's 60,000 and 64 KiB of framing), with the document read only once the payload has passed its checks and the request is counted, and refused the moment it passes 10 MB, while it is still arriving (413 `file_too_large`; a stated length over either limit is refused before anything is read; the edge function read the whole request into memory first); until it has been counted a form is taken in no further than its payload and the headers of the part after it (about 123 KiB), whatever the sender has sent, and a form whose payload, or the headers of the part after it, do not arrive within 10 seconds is 408 `too_slow`; a form that may be large (over 64 KiB, or of unstated length) takes one of its network's 2 shares of large requests (429 `too_many_uploads`), and only once it has been counted, and only if it carries a document, waits up to 5 seconds for one of 4 places of the forms' own for documents (503 `busy`), never one of the 8 upload places that signed-in uploads, `participant-reports` and `fetch-ndis-price-guide` wait for, so anonymous visitors, from however many networks, cannot keep those waiting (visitors who between them keep 4 documents trickling in can still keep other forms' documents waiting, 503 `busy`); the place is held for as long as the document is in memory: while it arrives (up to 2 minutes, then 408 `too_slow`), while the participant and article are looked up (15 seconds a statement), and until it and the submission are saved; the document is the part right after `payload` (a file before it is 400 `bad_form`); the submission, its events, the file's row and scan attribution, the claim and the job applicant are one transaction, so a failure anywhere keeps nothing and removes the stored bytes (500 `server_error`; the edge function answered `ok` with the claim, an event or the attribution lost, and left a failed job application's submission behind), while a store that is down still saves the submission with an `attachment_failed` event and `attachment: "failed"`, as before; a repeat is recognised only from the same network for the same form (and position): the browser's `idempotencyKey` is stored hashed with them (`sf1:` and SHA-256, no migration), so a reused or guessed key no longer drops someone else's submission (the key was one global namespace); a signed-in participant's own client record is looked for in every organisation, as before (a participant's record is usually their provider's while their claims and plan reviews go to the platform, and the participant portal's "Claims & reviews" and the provider's participant view read the link), but taken from one organisation only: the receiving one if they have a record there, otherwise the only organisation that holds their current (`active` or `pending`) records, so a provider they have left (`inactive`) does not see what they send next and one they moved to does (a current record there also comes before a receiving organisation's record that is not current), and within the organisation an active record first, then the oldest, never a deleted one; a participant with current records in several other organisations and none in the receiving one is linked to none, since linking one would show the submission to that provider (the edge function linked their only record whatever its status, none whenever it found two, and could take a deleted one); `get_my_participant_submissions` reads one of the user's live records in no set order, so a participant with more than one live record may not see the link in their portal; a job application is linked to no participant (the edge function linked the applicant's own client record, from any organisation, which nothing reads); an ended session is no one, and a session check that fails is no one, as before; the NDIS-number lookup, which the database records in `audit_logs`, runs in a transaction of its own before anything is written, so its record stays when the submission turns out to be a repeat or fails, as before, and an article lookup that fails credits no article, as before; the submission's rows are written under the service's own time limits (15 seconds a statement, 5 waiting for a lock) also when a document is stored with them; only the fields each form type sends (and the schema reads) are kept, long text to 5,000 characters and the rest to 1,000, without NUL characters (any field name the sender chose was stored); a privacy complaint's `what_happened`, which the privacy complaints page sends, counts as its substance (the edge function refused every one of them as `empty_submission`); a `.docx` must be a ZIP with a `word/` part, a `.doc` and a `.png` must have their whole signatures (the upload scan stays the real check, every 15 seconds; no separate scan call is made); a claim amount over 10^15 cents is 400 `invalid_amount` and a claim date that is not a real date is left empty (both lost the claim row); a one-character name on a job application is 400 `name_and_email_required` (it was 500); a body that is JSON but not an object is 400 `bad_json` (an array, a string or a number was 400 `invalid_form_type`, and `null` 500); the forms show their own words for `invalid_amount` and for `too_slow`, `busy`, `too_many_uploads` and `rate_limit_unavailable` (`src/lib/submitForm.ts`; they showed the generic "Sorry, something went wrong"). Kept, and the owner's: anyone who knows a participant's NDIS number can file a reimbursement, plan review or provider invoice linked to that participant, and a reimbursement row is made against them (still only `submitted`); a signed-in participant's submission is linked to their client record in another organisation; every submission (whistleblower and incident reports included) stores the visitor's address and user agent, which platform managers and company administrators can read, and a whistleblower report sent while signed in as a participant is linked to their record, although the whistleblower page says the form alone does not identify them (the limit no longer reads the stored address). Known: inserting feedback fires `trg_laya_feedback`, which for an organisation with Laya on queues a call to the old `laya-engine` edge function in `net.http_request_queue` that nothing on this stack sends; the trigger is unchanged. |
| `refresh-provider-register` | The Admin page's "Refresh registers now" (`RegistrationWorkflowPanel`, body `{}`), and the quarterly job (see "Scheduled jobs"): each active `provider_register_sources` row's file is fetched, read as CSV or XLSX (columns by header name), staged and swapped into `provider_register` in one transaction (`provider_register_swap`), and every declaration re-validated (`auto_validate_provider_registrations`). Same answer as before: `{ ran, results: [{ program, source, ok, rows \| error }], revalidated, revalidate_error, status }`, 207 when anything failed, or `status: "skipped"` with `reason: "no_active_source"`; a loaded source's result also says what was left out (`skipped: { unknown_status, unreadable_date, duplicate }`). A failed source keeps its rows, records why (`last_status`, `last_error`) and tells the platform's administrators, as before. Changed: a platform administrator (`platform_admin`) with a live session only (anyone else signed in is 403 `forbidden`, it was 401; an ended session 401); **the request takes no options**: anything but an empty body or `{}` is 400 `unsupported_request`, read only once the caller has been checked, at most 4 KB (the edge function's API-only `{ program, url }` loaded a file from an address the caller chose straight into the live register under a label the caller chose, taking over the official source's registration numbers, or replacing them outright under the official label; `{ source_id }` ran a source that was switched off); **a status counts only if it is one of a list of words** (registered: `registered`, `registered provider`, `active`, `current`, `approved`, `approved provider`; suspended: `suspended`, `registration suspended`, `approval suspended`; revoked: `revoked`, `registration revoked`, `approval revoked`, `cancelled`, `canceled`, `deregistered`, `banned`; expired: `expired`, `registration expired`, `lapsed`, `ceased`, `withdrawn`, `inactive`, `not registered`, `unregistered`; letters and digits compared, nothing taken from part of a word), and **a row whose status is blank or not one of them is left out of the register and counted**, never made `registered` (the edge function made everything it did not recognise `registered`, blank included); a file with no registration-status column is refused as a whole (columns are found by header, letters and digits compared: the number from a header containing `registration number`, `provider registration`, `approved provider ... number`, `provider number`, `NAPS ID` or `provider ID`; the status from `registration status`, else `approval status`, else `status`, else **any header ending in `status`** that is not an ABN's or GST's, so a file whose only such column is, say, "Audit status" reads every row's status as unknown and is refused with "no rows that could be used"); text is cleaned and cut before staging (control characters removed; registration number at most 100 characters, legal name 300, ABN and state 50 each); **a registration number listed more than once** (letters and digits compared) is one entry, with the most restrictive status of its rows (revoked, then suspended, then expired, then registered) and the earliest end any of them gives, so a revoked row after a registered one is never dropped (counted in `skipped.duplicate`); **dates are read as spreadsheet serial numbers (both date systems) and in the usual written forms** (`2026-07-01`, `1/07/2026`, `1/7/26`, `1 July 2026`, `01-Jul-26`, `20260701`, with a time after them or not; day first, as Australia writes them), and **a row with a start or end date that is there but cannot be read is left out and counted**, so no registration becomes open-ended (the edge function read only `yyyy-mm-dd` and `d/m/yyyy`, so an XLSX date, which arrives as a number, became "no end date", and the register's `effective_to` check never fired); the header may follow a few title rows; **XLSX is read here (calamine) and told from CSV by the file's own bytes**, never by the source's `format`, which the screen saves as `csv` for every source (the edge function imported a spreadsheet library from a CDN at run time, and read whatever the format said); a workbook is read cell by cell from its first sheet, at most 100,000 rows (the registers have tens of thousands) and 40 columns, and its parts are unpacked and measured first (at most 256 MB together); each cell keeps at most 1,000 characters and all the cells at most 64 MB of text together, so one long shared string referred to by every cell cannot ask for more memory than that (the file is refused instead); an old `.xls` workbook or a web page is refused with a sentence saying so; **the file is fetched as a webhook is sent** (`https` only, every address the name resolves to public, the request pinned to them, a redirect followed only to an address that passes the same checks, at most 32 MB within two minutes, and only an HTTP 200 counts as the file, where the edge function took any 2xx; the edge function fetched any `http`/`https` address, followed any redirect and read the whole answer); **nothing of the file is repeated** in the answer, on the source's row or in the notification (the edge function quoted 200 characters of its header row), and no database or library error either; staging and the swap are one transaction, so a failure leaves nothing staged; **one refresh at a time**: the button and the quarterly job take the same lock, and while one runs the button is answered 409 `refresh_running` (and the job, finding the button's refresh running, does not start another); the refresh runs in a task of its own, so a closed tab or a proxy's time-out does not stop it half done (its outcome is recorded and declarations re-validated all the same); the route takes POST only (the edge function took any method) and answers the origins in `ALLOWED_ORIGINS` (it answered `*`). Changed, and documented rather than decided: **an active source with a blank address is recorded as failed** (`last_status` `error`, `last_error` "no url configured") and every platform administrator is told at each refresh; the edge function only added a result row. Owner questions: (1) **a date cell that holds anything but a date leaves the row out** (`-`, `N/A`, `Ongoing`, `TBC`, `#N/A`), counted only in `skipped.unreadable_date`, which the panel does not show; if the official register writes such a word for an open-ended registration, those providers drop out and their organisations' declarations go to register review. Treating common placeholders as blank, and showing the skipped counts in the panel's message, are the options; (2) the blank-address alerts above; (3) `set_provider_register_source` still accepts `http://` addresses, which are never fetched here ("the address is not allowed" at every refresh), so it should accept `https://` only. Kept: a browser's user agent (the register sites refuse others); one notification per failure to every platform administrator, in the platform organisation (none when there is no platform organisation, which is logged). |

The PIN session these issue ends with the worker's employment: `worker_mobile_validate_session`, which every
`worker_mobile_*` function the phone calls checks, refuses a session whose worker is no longer active or has been
deleted (migration `20261216100000_worker_session_needs_active_employee`). Before, a session opened before the
worker was deactivated kept working for the rest of its 30 days.
Apply that migration before, or with, this service: `/set-pin` checks the worker's employment itself, but the
phone's other calls go to the database functions through the data API and rely on it.

A function that must act beyond the caller's own rights runs its transaction as `service_role`, after checking
the caller's token and live session itself. That is the only way a request reaches that role. The family portal
functions also run as `service_role` once they know the contact (a token holder has no login for the policies to
recognise), and scope every read and write to that contact's organisation and participant themselves.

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
dashboard, all through the service. Anything that calls a function not yet ported, or realtime, gets a
404 until those are built.

## Database requirements

Postgres 17, database encoding UTF8 with the ICU `en-US` collation (text ordering depends on it; one suite pins
it), `wal_level = logical`, and the `pgcrypto`, `btree_gist` and `uuid-ossp` extensions. No other extension is
needed. The `app.vault_key` setting must be supplied by the deployment.

**Just-in-time compilation must be off**, for the database (`alter database <name> set jit = off`) or at least
for the API's logins (`alter role authenticator set jit = off`, and the same for `rest_authenticator`);
`db/compat/00_roles.sql` does both. The schema's access policies are very large
expressions, and with JIT on Postgres compiles them for any query whose estimated cost passes
`jit_above_cost`, which a table reaches after a few dozen rows. Measured on `storage.objects` with 88 rows: 5.2
seconds for a one-row lookup, against 1 millisecond with JIT off. The service also switches it off in each
request's transaction, but the data API's own connections rely on the role setting.

## Not built yet

The dispatcher that sends `net.http_request_queue` (see "Scheduled jobs"), and the change feed
for `supabase_realtime`. Until each exists, its tables fill but nothing acts on them.
