# USIGN — Electronic Signature Module Specification

**Status:** Phase 1 implemented (schema + RLS gate + append-only audit + platform signing authority).
Phases 2–4 specified below, each implemented on confirmation.
**Region:** all data in `ap-southeast-2` (Sydney) — the single Supabase project region; buckets inherit.

## 1. Purpose
USIGN captures legally-binding electronic consent/agreement on ProtectorCare care documents
(NDIS service agreements, consent forms, care-plan sign-offs) with a defensible audit trail satisfying
the **Electronic Transactions Act 1999 (Cth)** and NDIS record-keeping. Flow: **prepare → send →
authenticate → sign → sequential routing → PKI-seal → certify**.

**Excluded (wet-ink only):** wills, codicils, statutory declarations, powers of attorney where a law
requires a physical signature/witness. Enforced by a `doc_type` denylist at preparation.

## 2. Data model (all AU-region, tenant-scoped; management is staff-only)
| Table | Role |
|-------|------|
| `usign_envelopes` | the signing package: document paths, status, routing, seal fields (`document_hash`, `seal_signature`, `seal_key_fingerprint`, `sealed_at`), certificate path |
| `usign_recipients` | signers: name/email, `routing_order`, `auth_method` (email/access_code), status, `access_token_hash` (sha256 of the signing link), `access_code_hash` (PBKDF2), `signed_at`/`signed_ip` |
| `usign_fields` | field placements: `field_type` (signature/initial/date/text/checkbox), `page`, normalized `pos_x/pos_y/width/height`, `recipient_id`, `value` |
| `usign_audit_events` | **append-only** trail: `event_type`, `actor`, `actor_ip`, `detail` jsonb, `created_at` |
| `usign_signing_authority` | the platform certifying key: `public_key_jwk`, `key_fingerprint`, `private_key_secret_id` (Vault) — **one active row** |

Migration: `supabase/migrations/20260705200000_usign_schema.sql`.

## 3. Security / RLS (the gate — verified in Phase 1)
- **Default-deny** everywhere; RLS enabled on all 5 tables (assertion-guarded in the migration).
- **Management tables** (`envelopes`/`recipients`/`fields`, and audit read): PERMISSIVE policies
  `TO authenticated` requiring `tenant_id = get_user_tenant_id(auth.uid())` **AND** a staff role
  (`manager`/`company_admin`/`platform_admin`). No DELETE (drafts are voided). Policies bind only to
  `auth.uid()`/tenant — never a client-supplied argument.
- **External signers get no RLS.** They authenticate to service-role edge functions by
  `access_token_hash = sha256(link token)` (mirroring `family_portal_user_from_token`) and are scoped
  to their single recipient + envelope; they cannot reach any table via PostgREST.
- **`usign_audit_events`** is append-only: INSERT + SELECT policies only, no UPDATE/DELETE policy, plus
  a `BEFORE UPDATE OR DELETE … RAISE EXCEPTION` trigger (`usign_audit_no_mutate`). *Functionally
  verified: UPDATE is blocked.*
- **`usign_signing_authority`** + the two Vault RPCs are **service-role only** (`REVOKE ALL FROM anon,
  authenticated`); `authenticated` cannot read the authority row or the private key. The private key
  lives only in Supabase Vault (`vault.create_secret` / `vault.decrypted_secrets`).

**Phase-1 verification results:** 5/5 tables RLS ✓ · 11 policies ✓ · audit trigger on UPDATE+DELETE ✓
(functional: `update_blocked=t`) · anon/authenticated cannot set or read the key ✓ · only `service_role`
can ✓.

## 4. Cryptographic seal (platform authority)
- **One platform RSA keypair** (RSASSA-PKCS1-v1_5, 2048-bit, SHA-256) is the certifying authority —
  generated server-side by `usign/provision-key` (platform_admin only), private key stored in Vault,
  public JWK + fingerprint in `usign_signing_authority`. Reuses `_shared/proda.ts` (`generateRsaKeyPair`,
  `importRsaPrivateKey`, `crypto.subtle`).
- **Sealing** (Phase 4): after the last signer completes, the PDF is flattened with all signatures
  (`pdf-lib`), the final bytes are SHA-256 hashed, the hash is RSA-signed with the Vault private key, and
  `{document_hash, seal_signature, seal_key_fingerprint}` are stored on the envelope. Any post-seal byte
  change → hash mismatch → signature invalid (tamper-evidence, non-repudiation).
- **Verification** (`usign/verify`): recompute the sealed PDF's SHA-256 and verify the stored signature
  against the public key for the recorded fingerprint.

## 5. Flow (phased)
- **Phase 1 (done):** schema, RLS gate, append-only audit, signing authority + Vault RPCs,
  `usign/provision-key` route. Verify RLS.
- **Phase 2:** staff prepare — upload PDF (`files` bucket, `${tenant}/usign/${envelopeId}/source.pdf`),
  create envelope + recipients (routing order) + place fields on the `pdfjs`-rendered PDF (normalized
  coords). Block wet-ink doc types.
- **Phase 3:** `usign/send` (per-recipient token + magic-link email) → `/sign/:token` public page →
  `usign-public/session` (resolve by token hash; access-code OTP challenge reusing `compliance-verify-email`
  mechanics; return doc + fields + consent checkbox) → `usign-public/sign` (record signature, ip, timestamps;
  emit audit; **sequential** advance to the next recipient) / `usign-public/decline`. Idempotency keys on
  signing writes (23505 re-read pattern).
- **Phase 4:** `usign/seal` + completion certificate PDF + `usign/verify`.

**Edge functions:** the endpoints are routes of two functions, called at `/functions/v1/<group>/<route>`
(`_shared/router.ts`; formerly seven standalone `usign-*` functions):
`usign` = `provision-key`, `send`, `seal`, `verify` (verify_jwt = true — `seal` trusts the
gateway-verified service_role claims of the internal call from `usign-public/sign`);
`usign-public` = `session`, `sign`, `decline` (verify_jwt = false — external signers authenticate by
link token + optional access code in-function).

## 6. Compliance mapping (ETA 1999 + NDIS)
| Requirement | Mechanism |
|-------------|-----------|
| Consent to transact electronically (s10) | explicit "I agree to sign electronically" checkbox → `authenticated` audit event before any signing |
| Identification of signer | email-link token (+ optional access code); IP + timestamps per event |
| Intention to be bound | deliberate field completion, recorded per field |
| Integrity / reliability | flattened PDF + SHA-256 + RSA seal; append-only immutable audit; completion certificate |
| Record retention & accessibility | sealed doc + certificate in `files` bucket, AU region; full event trail |
| NDIS record-keeping | tenant-scoped, retained, exportable audit + certificate |
| Wet-ink carve-out | `doc_type` denylist blocks wills/statutory declarations |

## 7. Threat model (highlights)
- **Link theft** → token is single-recipient, sha256-hashed at rest, expiring; optional access-code
  second factor; IP + UA in audit.
- **Tampering post-sign** → RSA seal over the flattened bytes; verification fails on any change.
- **Audit tampering** → append-only RLS + hard immutability trigger (no UPDATE/DELETE, even service
  writes only INSERT).
- **Cross-tenant access** → every management policy binds to `get_user_tenant_id(auth.uid())`; signer
  functions scope to the resolved recipient's tenant.
- **Key exfiltration** → private key only in Vault, readable only by `service_role` RPC; public JWK is
  the only exposed half.
- **Enumeration** → signer/auth endpoints return uniform responses; IP rate-limits (reuse the
  compliance/family-verify ledgers).

## 8. Staged / out of scope
- **SMS-code auth** — modeled as an `auth_method` value but gated behind an SMS provider key (no
  anon SMS-OTP path exists today). Email link + access code work now.
- Parallel routing, CC/approver roles, templates, bulk send — later.
- Full PAdES-embedded signatures — the detached hash+RSA-signature + certificate is sufficient for
  tamper-evidence/non-repudiation; upgradeable later.

## 9. One-time setup
Platform operator calls `usign/provision-key` once (platform_admin JWT) to mint the certifying keypair.
Returns the public JWK + fingerprint; the private key is written to Vault and never leaves the server.
