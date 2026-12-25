# Who may call each route of the Rust API

Every route the Rust API serves, and who may call it. `backend/tests/api/route_access.rs` reads the table below, and:
- fails if a route in the source is missing from the table, or the table names one the source no longer has;
- calls every route marked **signed in** with no user token, and expects a refusal.

Access:
- **signed in**: needs a valid user token for a live session. Callers without one are refused (401).
- **own credential**: public in the sense that no user token is needed, but the request must carry a credential of its own, named in the reason (a link token, a PIN session, a webhook signature, an API client token).
- **public**: anyone may call it, for the reason given. These routes still see only what the `anon` role may see.

Every route is also under the request limits (`backend/src/throttle.rs`, SEC4):
- by network for callers without a user token;
- by user for signed-in callers;
- apart for sign-in, the worker app and the partner API.

The health check and CORS preflights are not counted.

| Method | Path | Access | Why |
|---|---|---|---|
| GET | /health | public | The hosting layer's liveness check. It answers `ok` and reveals nothing. |
| GET | /v1/whoami | public | Says only who the database believes the caller is (anonymous callers get nulls). Used by the request-context tests. |
| POST | /auth/v1/token | own credential | Sign-in (email and password), token refresh (refresh token), and the PKCE code exchange (single-use code and verifier). Failed passwords are limited per email. |
| GET | /auth/v1/user | signed in | |
| PUT | /auth/v1/user | signed in | |
| POST | /auth/v1/logout | signed in | |
| GET | /auth/v1/verify | public | The landing page of an email link. It changes nothing until confirmed. |
| POST | /auth/v1/verify | own credential | Confirms an email link. The link's single-use token is the credential. |
| POST | /auth/v1/recover | public | Asks for a password reset email. Limited per network and per email, and the reply is the same whether or not the address exists. |
| ANY | /rest/v1/{*path} | public | The data API. Without a user token it runs as the `anon` role, which sees only what row level security and grants allow it. That is the public site's price search, knowledge hub and careers pages, and the worker app's PIN-session functions. The `anon`-executable functions are pinned by `security_catalogue_gate_regression.sql`. |
| POST | /functions/v1/rate-limit | public | The advisory count the sign-in, sign-up, reset and demo forms ask before submitting. It returns a number and does nothing else. |
| POST | /functions/v1/atomic-onboard | signed in | |
| POST | /functions/v1/provider-portal | signed in | |
| POST | /functions/v1/ndis-admin | signed in | |
| GET, POST | /functions/v1/integration-health | signed in | |
| GET, POST | /functions/v1/security-scan | signed in | |
| GET | /functions/v1/sitemap-xml | public | The public site's sitemap for search engines: public pages and published knowledge articles only. |
| GET | /functions/v1/ndis-price-catalogue | public | The NDIA's national price limits, for the public price search and budget calculator. It holds no organisation's data. |
| POST | /functions/v1/generate-payslip | own credential | A signed-in user, or the worker app's PIN session in the body. |
| POST | /functions/v1/deliver-payslips | signed in | |
| POST | /functions/v1/mportal-statement-resend | signed in | |
| POST | /functions/v1/send-transactional-email | own credential | Only the demo-invitation template is open, and only for a demo request recorded in the last 30 minutes, to that request's own address. Every other template needs signed-in staff. |
| GET, POST | /functions/v1/public-api/{*rest} | own credential | The API for partner systems. Each client signs in with its own OAuth client credentials (`POST .../v1/oauth/token`) and is limited per client. |
| POST | /functions/v1/auto-reorder | signed in | |
| POST | /functions/v1/seed-demo-data | signed in | |
| POST | /functions/v1/qualification-signed-url | signed in | |
| POST | /functions/v1/mportal-document-url | signed in | |
| POST | /functions/v1/participant-reports | signed in | |
| POST | /functions/v1/trial-set-plan | signed in | |
| POST | /functions/v1/submit-super-batch | signed in | |
| POST | /functions/v1/fetch-ndis-price-guide | signed in | |
| POST | /functions/v1/submit-demo-request | public | The public "book a demo" form. It has a spam check (Turnstile) and is limited per network. |
| POST | /functions/v1/refresh-provider-register | signed in | |
| POST | /functions/v1/submit-form | public | Public intake and feedback forms that providers publish. Limited per network and per form. |
| POST | /functions/v1/family-portal-data | own credential | A family portal login, or the legacy access link token in the body. Limited per contact, with wrong tokens limited per network. |
| POST | /functions/v1/family-portal-chat | own credential | As family-portal-data. |
| POST | /functions/v1/family-portal-feedback | own credential | As family-portal-data. |
| GET | /functions/v1/calendar-feed/{token} | own credential | A private calendar (ICS) feed (P11). The unguessable token in the path is the credential: any token that does not open a feed (unknown, revoked or malformed) gets 404, never which. Limited per network as an anonymous caller; the database also limits each feed, and each network's misses. The token is kept out of request logs (`loggable_path`). |
| POST | /functions/v1/send-family-access | signed in | |
| POST | /functions/v1/print-document | signed in | |
| GET, POST | /functions/v1/preview-transactional-email | own credential | The preview key (`PREVIEW_API_KEY`) as the bearer. Answers 404 when the key is not set. |
| POST | /functions/v1/public-signup | public | Sign-up for a new organisation. It has a spam check (Turnstile) and is limited per network and per email. |
| POST | /functions/v1/ses-sns-events | own credential | Amazon SES bounce and complaint events: the secret in the address, the SNS signature and the one accepted topic. |
| GET, POST | /functions/v1/handle-email-unsubscribe | own credential | The unsubscribe link's token. |
| POST | /functions/v1/worker-mobile-pin-verify | own credential | The worker app's sign-in: a worker's PIN. Failures are limited per network and per worker, and the worker is locked after 5 wrong PINs. |
| POST | /functions/v1/worker-mobile-issue-invite | signed in | |
| POST | /functions/v1/worker-mobile-setup/complete | own credential | The worker's invite token. |
| POST | /functions/v1/worker-mobile-setup/send-code | public | A no-op kept for older app versions. It sends nothing. |
| POST | /functions/v1/worker-mobile-setup/verify-code | own credential | The worker's invite token. |
| POST | /functions/v1/worker-mobile-setup/set-pin | own credential | The worker app's PIN session. |
| POST | /functions/v1/compliance-verify-email | public | The compliance template buyers' one-time code to their email. Limited per network and per email. |
| POST | /functions/v1/compliance-business-profile | own credential | The buyer's compliance session token, or a signed-in non-auditor. |
| ANY | /functions/v1/worker-mobile-setup | public | Always answers 404 (an old address). |
| ANY | /functions/v1/worker-mobile-setup/{*rest} | public | Always answers 404 (old addresses). |
| POST | /storage/v1/object/sign/{bucket}/{*name} | public | Asks for a signed link to a file. Without a user token the storage policies decide, as for the `anon` role. Public buckets only. |
| GET | /storage/v1/object/sign/{bucket}/{*name} | own credential | Serves a file to the holder of a signed link (its HMAC token). |
| POST | /storage/v1/object/list/{bucket} | signed in | |
| GET | /storage/v1/object/authenticated/{bucket}/{*name} | public | Downloads a file. Without a user token the storage policies decide, as for the `anon` role. |
| DELETE | /storage/v1/object/{bucket} | public | Deletes files. Without a user token the storage policies decide, and they give `anon` no delete. |
| GET, POST | /storage/v1/object/{bucket}/{*name} | public | Downloads or uploads a file. Without a user token the storage policies decide, as for the `anon` role. |
| PUT | /storage/v1/object/upload/sign/{bucket}/{*name} | own credential | An upload with a signed upload token. Five tries per token. |
