# Dress Rehearsal — scripted first-customer simulation

**Run AFTER every runbook phase is green. Runs against the LIVE domain and LIVE money rails.**
Claude drives (browser automation, screenshots at every step); Ozzie watches and does the
two human-only moments (the card, the phone). Total time ~45 minutes.

**Rules:** any ❌ = stop, fix, re-run from that step. Evidence (screenshot or DB row) is
captured for every ✅ — the completed checklist is the go-live record. Names used are
obviously fake but realistic ("Banksia Care Services"); everything is torn down at the end.

---

## Act 1 — A stranger signs up and pays

| # | Step | Expected | Evidence |
|---|------|----------|----------|
| 1.1 | Open `https://app.prtcas.com.au` in a clean browser profile | Marketing page renders, console clean | screenshot |
| 1.2 | Pricing page → choose **Starter (A$7/worker, min 5 → A$35/mo)** → Sign up | Signup form; no dead links | screenshot |
| 1.3 | Create account `rehearsal+banksia@…` (real inbox Ozzie controls) | Account created; verification/welcome email **actually arrives** | email screenshot |
| 1.4 | **[OZZIE]** Complete live Stripe checkout with a real card | Checkout succeeds on the live key | Stripe dashboard |
| 1.5 | Webhook lands | `subscriptions` row active; tenant provisioned with Starter's 12 modules; `payments` row recorded | SQL check |
| 1.6 | First login → forced MFA enrolment **[OZZIE: scan with real phone]** | TOTP enrols, dashboard loads, sidebar shows exactly the Starter module set | screenshot |

## Act 2 — The org becomes real

| # | Step | Expected | Evidence |
|---|------|----------|----------|
| 2.1 | Create a participant (client) | Row appears; NDIS number stored masked | screenshot |
| 2.2 | Create an NDIS plan ($50k, 12 months) | Plan active; funding bucket created; funding periods generate (4 quarterly) | SQL check |
| 2.3 | Create an employee, then **issue a worker mobile invite** | Invite email arrives; link points at `app.prtcas.com.au/m/setup/…` | email screenshot |
| 2.4 | **[OZZIE: on phone]** Open invite link, set PIN, log in to `/m` | Worker PWA loads, today view renders | phone screenshot |
| 2.5 | Send a service-agreement e-sign request to the rehearsal inbox | Email arrives; `/sign/<token>` opens; sign; envelope seals; verification passes | screenshots |
| 2.6 | Issue a **family portal access code** for the participant | Code entry at `/family` works; read-only view correct | screenshot |

## Act 3 — The money paths

| # | Step | Expected | Evidence |
|---|------|----------|----------|
| 3.1 | Roster a shift (tomorrow, 09:00–17:00, priced item) | Shift priced correctly from the seeded price guide | screenshot |
| 3.2 | Cancel it (short notice, attestations ticked) | Notice hours REAL (not NaN); pay item queued; ops card raised with $ | screenshot |
| 3.3 | Ops Inbox → resolve the card | "Resolved — the action was applied"; card closes | screenshot |
| 3.4 | Draft a claim | **Registration gate refuses politely** (tenant unverified) — correct behaviour; message names the reason | screenshot |
| 3.5 | Roster + complete a second shift through the completion wizard | Billing artifacts generated (invoice item / claim draft per config) | SQL check |
| 3.6 | Stripe customer portal from Settings → Subscription | Portal opens on the live customer; plan/card visible | screenshot |

## Act 4 — The plumbing behind the curtain

| # | Step | Expected | Evidence |
|---|------|----------|----------|
| 4.1 | Upload a document (intake or worker doc) | `upload_scans` row → scanned by the AV provider → verdict lands (not 'unconfigured') | SQL check |
| 4.2 | Trigger a password reset from /login | Email arrives; reset link points at the live domain; reset works | email screenshot |
| 4.3 | Check `net._http_response` for the rehearsal window | No new 401/5xx storms | SQL check |
| 4.4 | Check Sentry (if DSN set) + edge function logs | No unexplained errors during the rehearsal | dashboard |
| 4.5 | GitHub: CI green on the deployed commit; red-alarm silent | all workflows green | Actions |

## Act 5 — Teardown & verdict

| # | Step | Expected |
|---|------|----------|
| 5.1 | **[OZZIE]** Refund the Starter charge in Stripe (full refund) | Refund visible; webhook handles it without wedging the tenant |
| 5.2 | Cancel the rehearsal subscription via the customer portal | Subscription ends cleanly; entitlement behaviour observed and noted |
| 5.3 | Retire the rehearsal tenant (Claude: disable logins, mark tenant "REHEARSAL — retired"; purge later via a sanctioned retention exercise) | No live logins remain |
| 5.4 | **Go/no-go:** every row above ✅? | **GO** — send the link to the first real customer. Any ❌ → fix, re-run failed acts, re-vote. |

---

**Known-acceptable yellows (don't block GO):** claims remain gated until the customer's own
registration verifies (by design); PRODA/NDIA lodgement is "coming" until certification
lands — sales copy must say so honestly.
