# Laya decisions: hosting and switching on

**Status:** code shipped, **off for every organisation by default**. Nothing is sent anywhere until an
operator hosts a Laya server in Australia, sets four Supabase secrets, and a company admin switches it
on in **Settings → Company → Laya decisions**.

Laya ([PyPI `laya`](https://pypi.org/project/laya/), Apache-2.0, Convai Innovations) is an open-source
encoder model, 322M–421M parameters. It answers typed questions about a piece of text in a single
pass. There are three question types: `choice` (pick a label), `score` (an ordered level) and `noul`
(yes/no, returned as P(yes)). ProtectorCare uses it for **add-only suggestions**:

| Where | What Laya adds | What it can never do |
|---|---|---|
| Live Chat (family messages) | a "possibly urgent / safety concern" badge, a likely team; managers notified (Suggest mode), once per chat while that alert is unreviewed (up to an hour) | reply, change the chat status |
| Helpdesk (new requests) | a suggested category, and a priority suggestion **only ever higher** than the current one; managers notified on urgent/safety | change priority or category (staff click *Apply*, which goes through `helpdesk_update`) |
| Shift and progress notes | "may describe an unreported incident" → review queue + managers notified | lodge, skip or close an incident |
| Feedback and complaints | the same incident check → review queue. A **confidential** complaint, its excerpt and its alert go to company / platform admins only — the same rule as `feedback_submissions` | treat anything as an incident by itself |
| Uploaded compliance documents | "filed as X, looks like Y" | mark a document verified, valid or expired |
| Agent events — **not wired yet** | nothing on the platform emits `communication_received`, `document_uploaded` or `feedback_received`, so the switch is shown unavailable and `laya_update_settings` refuses it. When an emitter exists, the Laya agent will file *pending approvals* in Agents → Approvals. It has no chat (agent-engine refuses it) | record a completed action, bill a tenant |

Every decision is stored in `laya_decisions`: the answers, probabilities, model, latency, and the
person's verdict (accepted / overridden / dismissed). The text sent to Laya is **not** stored. A
failure is stored as an error with a reason, and the screens say "Laya could not check this". It is
never shown as "nothing flagged".

---

## 1. Architecture

```
 source row inserted (chat message, helpdesk ticket, note, feedback, document)
   │  AFTER INSERT trigger: one indexed lookup, out unless the tenant has Laya on
   ▼
 laya_enqueue ── pending laya_decisions row ── pg_net POST {decision_id} (vault service_role JWT)
   ▼
 laya-engine (edge function, verify_jwt, service role only)
   │  laya_job_input: text + names + context, loaded server-side
   │  minimise: emails, links, phone/ID/account numbers, known names → [email] [link] [number] [name]
   ▼
 Laya server (YOUR container, in Australia)  POST /v1/systemone  Bearer key, HTTPS
   ▼
 laya_complete_decision: done (answers, flags, suggestions) | error (code, reason)
   │  flags → audit_logs; Suggest mode → _notify_tenant_managers
   ▼
 Helpdesk panel · Live Chat badge · /laya-review queue · Documents tab · Settings log
```

Settings → *Laya decisions* calls `laya-status`, which reads `GET /health` and, for the
*Test a decision* button, runs one fixed sentence about no one through `/v1/systemone`.

Laya **cannot** run inside a Supabase edge function: those are capped at 256 MB of memory, 2 s of
CPU time and a 20 MB bundle, and the weights alone are about 1.3 GB. The TypeScript `laya-ts` package
runs ONNX files locally and needs onnxruntime-node, a native addon. So the model runs in its own
container, and the edge function calls it over HTTPS.

## 2. Data, privacy and residency

* The text is **health and sensitive information** (participant notes, family messages, complaints).
  The Laya server must run in an **Australian region**, under the same controls as the database.
  `laya-engine` refuses to call a non-local `LAYA_URL` unless:
  * it is `https`;
  * `LAYA_API_KEY` is set;
  * `LAYA_HOST_REGION` names an Australian region: `ap-southeast-2`, `ap-southeast-4`,
    `australia-southeast1`, `australia-southeast2`, `australiaeast`, `australiasoutheast`,
    `australiacentral`, `australiacentral2`, `syd`, `mel`, `ap-sydney-1`, `ap-melbourne-1` or
    `au-onprem`.

  `LAYA_HOST_REGION` is a declaration by the operator. Record it in the ISMS supplier register
  (`docs/isms/09-supplier-and-dpa-register.md`).
* A self-hosted container in your own cloud account adds no new sub-processor beyond the cloud
  provider. A **hosted** Laya API from a third party would be a new offshore-risk sub-processor. Do not
  use one without an APP 8 assessment.
* **Minimisation before sending:** emails, links, runs of 7 or more digits (phone, NDIS, Medicare,
  TFN, BSB and account numbers, including groups joined by dots such as `0412.345.678`) and the names
  of the people on the record (participant, worker, note author, family member) are replaced with
  `[email]`, `[link]`, `[number]` and `[name]`. Names are replaced in any letter case — notes typed on
  phones are often all lower case — with one exception: a single first or last name that is also an
  everyday English word ("Will", "Grace", "Walker") is only replaced when it is capitalised, so "will"
  and "walker" the words stay readable. A full name is always replaced. Dates and times are kept. Names
  of anyone else written in free text cannot be detected and are sent. The Australian hosting covers
  them.
* Nothing goes to Laya for a tenant whose **AI Assistant module** is off, whose Laya switch is off, or
  whose feature switch is off. All three are checked when the job is queued and again just before it
  is sent.
* The image makes **no outbound calls** at run time (`HF_HUB_OFFLINE=1`; weights are baked in). If
  your platform supports it, add an egress deny-all rule.
* Do **not** use Laya's documented fine-tuning route (a Kaggle notebook pushing to the Hugging Face
  Hub) with real participant data. It sends the data offshore and publishes the weights. Fine-tune
  only on Australian infrastructure, on de-identified data.
* The Privacy Act automated-decision transparency rules are expected to start around December 2026.
  A person confirms every Laya suggestion, which makes it decision support, but confirm the position
  with counsel.

## 3. Choose the checkpoint and size the server

| | english (default) | multilingual |
|---|---|---|
| Encoder | ModernBERT-large, 421M | mmBERT-base, 322M |
| Languages | English only. It is confidently wrong on other scripts. | 100+ |
| CPU latency per question (4-core EPYC, m7a.xlarge, Laya BENCHMARKS.md) | ~580 ms | ~193 ms |
| Text it reads | ~320 tokens of state (about 1,300 characters; staff are told when a note was only partly read) | ~768 tokens of state |
| Calibration as shipped | fitted (ECE 0.466 → 0.081 after refit) | none fitted |
| On English care text (`laya-server/eval`, October 2026, this release's questions) | incidents flagged 10 of 22, no false alarms; emergencies flagged urgent 4 of 5, with 2 false alarms in 11 other messages | incidents flagged 16 of 22, with 2 false alarms in 20 routine notes; emergencies flagged urgent **0 of 5**: every message came back "needs a reply today" (Laya #131, a position bias on `score` questions) |

**english is the default** because ProtectorCare's notes, chats and tickets are written in English,
and on that text the multilingual checkpoint almost never raised the flags that notify managers (§7).
Choose **multilingual** if most of an organisation's families or workers write in other languages:
build with `--build-arg LAYA_SERVED_MODELS=multilingual` and set the secret `LAYA_MODEL=multilingual`.
`LAYA_SERVED_MODELS=english,multilingual` serves both, and `LAYA_MODEL` then switches between them
without a rebuild (more memory, and a longer start). One checkpoint answers every message; nothing
picks a checkpoint per message by language yet.

ProtectorCare's question sets have 4 questions (triage), 1 (notes/feedback) and 1 (document type). On
the english checkpoint that is about **2.3 s**, **0.6 s** and **0.6 s** per decision on 4 CPU cores,
and about a third of that on multilingual. The server answers **one request at a time**. Up to
`LAYA_MAX_CONCURRENT` (16) requests wait for admission; any beyond that get 503, which ProtectorCare
records as `laya_unavailable`. One 4-core instance therefore handles roughly 1,500 triage decisions
an hour on english (about 4,000 on multilingual), and about 6,000 note, feedback or document checks.
That covers most providers, because every assessment runs in the background and nothing a person
does waits on it.

One server serves every organisation, so `laya_enqueue` caps what one can send: **600 checks an hour
per organisation**, and **30 an hour** for feedback from the public website form (no signed-in sender;
the form itself also allows 10 submissions an hour per IP address). A check over a cap is not sent and
is recorded as `laya_rate_limited`, which the review queue and the decision log show as a failed
check. Each check is still one `pg_net` call with no retry; a queue drained at bounded concurrency,
with retries on 503 and timeouts, is the next step if the caps are ever reached in normal use.

**Recommended size:** 4 physical cores and 8 GB RAM, with `LAYA_THREADS` set to the *physical* core
count (Laya's benchmarks show a large slowdown when it is oversubscribed). A GPU (about 35 ms per
question on a T4) is not needed for background suggestions.

**Cost (estimate, from public list prices as I know them; not checked in this session, so confirm
with the provider's calculator):** one always-on 4 vCPU / 8–16 GB instance in Sydney costs about
**US$120–250 a month**. Examples are Fly.io `performance-4x` in `syd`, or AWS EC2 `m7a.xlarge` in
`ap-southeast-2` on demand (a 1-year commitment lowers it). Add a few dollars for storage. A
cold-start-to-zero service is a poor fit, because each cold start reloads the checkpoint (2.5–4.4 s,
and 7–10 s on a first switch).

## 4. Build the image

`laya-server/` holds a small kit. Nothing from the Laya source repository is copied in: `laya` comes
from PyPI, pinned by SHA-256.

| File | What it does |
|---|---|
| `Dockerfile` | CPU torch 2.14.0 (PyTorch CPU index), pinned Python deps, `laya==0.3.21` by hash, weights fetched at build |
| `laya-pin.txt` / `requirements.txt` | the pins. `laya` 0.3.21 is the first PyPI release with the admission bound, "state is required" and digest checks; 0.3.20 on PyPI has none of these |
| `fetch_weights.py` | build-time only: downloads the checkpoint at a **full commit SHA** (default `55cf4c4e…`, the bundle revision Laya lists as reviewed), writes `MANIFEST.json` with every file's SHA-256, and fails the build if `LAYA_EXPECTED_SHA256` is given and anything differs |
| `protectorcare_laya.py` | the launcher: stock `laya.serve.create_app` around a Router that (1) serves only the baked-in checkpoints and refuses requests with no `model` or an unserved one, so there are no lazy downloads; (2) verifies the weights against the manifest before loading them; (3) requires the bearer key on **every** route except `GET /livez`, including `/health`, which stock laya-serve leaves open; (4) turns off `/docs` and `/openapi.json`; (5) refuses to start without a key of at least 32 characters |
| `tests/test_launcher.py` | the launcher against the real laya-serve app with a stub model (instructions in the file) |
| `compose.yaml` + `Caddyfile` | one VM: Laya container (read-only, no capabilities, key from a secret file) behind Caddy with automatic TLS |
| `fly.toml` | the same on Fly.io in Sydney |
| `THIRD_PARTY.md` | licences, including the open question on the weights' licence and the "Laya" trademark |

```bash
cd laya-server
# First build: needs access to huggingface.co and download.pytorch.org.
docker build -t protectorcare-laya:0.3.21 --build-arg LAYA_SERVED_MODELS=english .
# The build log ends with a line  LAYA_EXPECTED_SHA256={...}. Keep it (e.g. in this doc's change log or
# your infra repo). Every later build passes it, so an upstream change to the weights fails the build:
docker build -t protectorcare-laya:0.3.21 --build-arg LAYA_SERVED_MODELS=english \
  --build-arg LAYA_EXPECTED_SHA256='{"english": {...}}' .
```

Push the image to a registry in Australia, for example ECR in `ap-southeast-2`.

## 5. Run it (pick one)

**A. One VM (AWS EC2 / Lightsail / Azure / GCE in Sydney or Melbourne).** Point a DNS name at it, open
443 and 80, then:

```bash
openssl rand -hex 32 > laya_api_key && chmod 600 laya_api_key
LAYA_DOMAIN=laya.your-domain.com.au LAYA_THREADS=4 docker compose up -d --build
```

**B. Fly.io, Sydney.** `fly.toml` keeps one machine warm and checks `/livez`:

```bash
fly apps create protectorcare-laya
fly secrets set LAYA_API_KEY="$(openssl rand -hex 32)" -a protectorcare-laya
fly deploy -a protectorcare-laya
```

**C. Cloud Run (`australia-southeast1`) or ECS / App Runner (`ap-southeast-2`).** Use the same image,
with port 8000, `LAYA_API_KEY` from the platform's secret store, at least one instance always
running with CPU always allocated, 4 vCPU / 8 GB, and the health check on `/livez`. Check that the
service is offered in the Australian region before choosing it.

**Check it from your laptop:**

```bash
curl -s https://laya.your-domain.com.au/livez                          # {"status":"ok"}
curl -s -o /dev/null -w '%{http_code}\n' https://laya.your-domain.com.au/health   # 401 (key required)
curl -s https://laya.your-domain.com.au/health -H "Authorization: Bearer $KEY"     # loaded: ["english"]
curl -s https://laya.your-domain.com.au/v1/systemone -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"model":"english","state":"This is a test message.","questions":{"t":{"type":"noul","instructions":"Is this a test message?","criteria":{"true":"yes, it is a test message","false":"no, it is a real message about a person"},"labels":{"true":"A","false":"B"}}}}'
```

## 6. Connect ProtectorCare

These steps are for the operator. Nothing in this PR deploys them.

1. **Supabase → Edge Functions → Secrets:**
   * `LAYA_URL`: `https://laya.your-domain.com.au` (no trailing path)
   * `LAYA_API_KEY`: the same key
   * `LAYA_HOST_REGION`: e.g. `ap-southeast-2` or `syd`
   * optional `LAYA_MODEL`: `english` (default) or `multilingual`. It must be one the image serves:
     the launcher loads every served checkpoint at start and refuses any other, so the settings card
     shows **Misconfigured** (and Laya cannot be switched on) when `LAYA_MODEL` is not in `/health`'s
     `loaded` list.
   * optional `LAYA_TIMEOUT_MS`: default 15000
2. Deploy the migration `20261019150000_laya_decisions.sql` and the functions `laya-engine`,
   `laya-status`, `agent-trigger` and `family-portal-chat`. Both new functions are `verify_jwt = true`
   in `supabase/config.toml`.
3. The vault secrets `supabase_url` and `service_role_key` must exist (the crons already use them).
   Without them, each queued check is recorded as `dispatch_not_configured`.
4. As a company admin, open **Settings → Company → Laya decisions**. The card must say **Healthy**.
   Press **Test a decision**: it sends one fixed sentence about no one and shows the answer and
   latency. The switch stays disabled until the connection is healthy and the AI Assistant module is
   on.
5. Switch Laya **on in Shadow mode**, then switch on the features you want. Shadow records what Laya
   *would* have flagged, in the card's 30-day log. It shows nobody anything and sends no
   notifications.

## 7. Before Suggest mode: measure it on your own data

The Laya README is explicit that the shipped checkpoints are "a fast base to specialise, not a
zero-shot decision engine":

* On custom typed decisions zero-shot, the base checkpoints score 0.362 (English) and 0.352
  (multilingual) against 0.318 for chance — and **below the 0.461 majority-class baseline**: always
  picking the most common answer would score higher. In the README's words, all of the capability on
  that benchmark comes from fine-tuning; the 0.766 figure is for a checkpoint fine-tuned on that task.
* It fails on negation ("no injuries sustained", "I don't want to cancel"; issue #377).
* `score` is its weakest question type (0.37 on SST-5).
* Yes/no answers on the English checkpoint can follow the labels instead of the text (#156).
* The multilingual checkpoint ships with **no fitted temperatures**, so its probabilities are not
  calibrated.

**What ProtectorCare measured (October 2026, `laya-server/eval`).** 73 hand-labelled synthetic texts
went through this image's own serving path, at the default thresholds:

| | before this release (multilingual, earlier wording) | this release (english, A/B option names) |
|---|---|---|
| incident notes flagged (of 22) | 3 | 10 |
| routine notes flagged (of 20) | 0 | 0 |
| emergencies flagged urgent (of 5) | 0 | 4, plus 2 false alarms in 11 other messages |
| emergencies flagged as a safety concern (of 5) | 1 | 3, plus 1 false alarm in 17 |
| team suggestions (19 labelled) | 9 right, 5 wrong | 11 right, 2 wrong |
| document type (of 9) | 9 right | 8 right, 1 not shown |

This release still misses 12 of the 22 incident notes:
* a double medication dose, and tablets given to the wrong person;
* a missed insulin dose, a seizure, self-harm and a fire;
* a chair thrown through a cafe window, and a participant who went missing;
* a worker locking a participant in a room, which is an unauthorised restrictive practice and reportable;
* the three notes where a participant hit or grabbed a worker.

Ten of the 12 score between 0.37 and 0.55. On this set, an incident threshold of 0.45 flagged 17 of
22 with no false alarms. That is a reason to read the shadow evidence closely, not to lower the
default on the strength of synthetic text.

Re-run the eval (`laya-server/eval/README.md`) before changing a question, a default threshold or the
checkpoint. Wording effects differ by checkpoint: the A/B names helped the incident question and hurt
the safety question on english, so the safety question keeps its default names.

Every default threshold therefore sits **above what an answer with no signal gives**, so a
chance-level output never flags or notifies: urgent 0.5 (P of the top of three urgency levels; no
signal is 0.33), high 0.75 (P of the top two; no signal is 0.67), safety 0.6 and incident 0.6 (yes/no;
no signal is 0.5), churn 0.6, team or category 0.5, document type 0.6. A false alarm is not free: each
safety, urgency or incident flag in Suggest mode notifies every manager. Admins can change each
threshold between 0.05 and 0.95; the settings card warns when a value is at or below the no-signal
level.

Run Shadow for at least a few weeks. Then compare Laya's flags with what your team actually did:
* helpdesk priority and category changes are already in `audit_logs`;
* incidents lodged against the flagged shifts;
* the reviews recorded in Suggest mode.

The review queue lists only flagged decisions, so it can show false alarms but never a miss. To count
misses, take the incidents lodged for shifts and look up `incident_detected` on those shifts' notes:
`laya_decisions.answers` keeps the probability for every completed check, flagged or not.

Fit thresholds (or temperatures, with `laya-evals`) on that evidence, run on Australian
infrastructure with de-identified data. Only then switch to **Suggest**. Even in Suggest, Laya stays
add-only.

## 8. Error codes

| Code (in `laya_decisions.error_code` and the UI) | Meaning | Fix |
|---|---|---|
| `laya_not_configured` | `LAYA_URL`, `LAYA_API_KEY` or `LAYA_HOST_REGION` missing or unsafe (http, no key, non-AU region) | set the secrets (§6) |
| `laya_unavailable` | unreachable, timed out, the key was refused (401), busy (503), or another HTTP error | check `/livez` and the key; scale up if you see many 503s |
| `laya_rejected_request` | the server refused our request (400/413/422), e.g. `LAYA_MODEL` names a checkpoint the image does not serve | match `LAYA_MODEL` to `LAYA_SERVED_MODELS` |
| `laya_invalid_response` | the answer did not match the questions asked (wrong type, unknown label, probabilities not in [0, 1] or not summing to 1) | check that the server is the pinned laya 0.3.21 image |
| `laya_disabled` | the tenant switched Laya, the feature or the AI module off after the check was queued | none needed |
| `dispatch_not_configured` / `dispatch_failed` | the database could not call `laya-engine` | vault secrets `supabase_url` / `service_role_key` |
| `laya_rate_limited` | the organisation's hourly cap (600), or the public-form feedback cap (30), was reached; the check was not sent (§3) | none for a burst; a size review if it happens in normal use |
| `no_text` | the record had no text to check | none needed |

A failed check is **not retried** automatically. The record is handled exactly as it would be without
Laya. The review queue (`/laya-review`, in the sidebar under AI while Laya is on) shows how many
shift-note, feedback and document checks failed or never answered in the last 7 days, with the latest
reason, so an empty queue is never read as "Laya found nothing" while checks are failing.

## 9. Upgrading Laya

1. Read the new release's `laya/serve.py` (routes, auth, request limits) and the answer formatting in
   `laya/agent.py` (`_decode_answers`). `supabase/functions/_shared/laya.ts` validates that shape and
   refuses anything else.
2. Update `laya-pin.txt` (version and SHA-256 from PyPI), and update `LAYA_VERSION` in
   `protectorcare_laya.py`.
3. Run `laya-server/tests` and the vitest suite `src/test/laya-integration.test.ts`. Run
   `laya-server/parity` (any changed answer must be explained) and, when the answers change or the
   weights do, `laya-server/eval` for the flags.
4. Rebuild with the recorded `LAYA_EXPECTED_SHA256`. New weights mean a new reviewed revision, a new
   manifest and a fresh Shadow period.
