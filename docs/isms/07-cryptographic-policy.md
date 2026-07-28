# 07 — Cryptographic & Key-Management Policy

**Control:** A.8.24. **Owner:** [CONFIRM] · **Approved:** [CONFIRM date] · **Review:** annual.

## 1. Principles

Cryptography protects sensitive information in transit and at rest. Keys are never hardcoded or committed
(audit item 40 PASS); they are generated at runtime and stored in Supabase Vault or supplied via
environment secrets. Only strong, current algorithms are used.

## 2. In transit

All traffic is TLS (HTTPS/WSS), terminated by Vercel/Supabase. **HSTS** is enforced
(`max-age=63072000; includeSubDomains; preload`, `vercel.json`). No plaintext transport of PII.

## 3. At rest

- **Participant PII** (NDIS / aged-care numbers): encrypted at rest via `pgcrypto` (`pgp_sym_encrypt`)
  with a key held in Supabase Vault; decrypted only server-side through service-role SECURITY DEFINER
  functions (`decrypt_client_pii`, role-gated). Plaintext is NULLed post-encryption. See
  `docs/PII_CUTOVER_RUNBOOK.md`.
- **Signing keys** (PRODA / CCSS / USIGN): generated server-side, stored encrypted in Vault, retrieved
  only via service-role RPCs.
- **Low-entropy secrets** (worker PIN, email OTP): PBKDF2-HMAC-SHA-256, 200k iterations, plus TTL +
  single-use + lockout + per-IP throttle. [CONFIRM hardening: move to random per-record salts — audit
  item 72 note.]
- **Disk-level** encryption of the database and storage is provided by Supabase (AWS).

## 4. Key management lifecycle

| Phase | Practice |
|-------|----------|
| Generation | CSPRNG (`crypto.getRandomValues` / `gen_random_uuid`); keys created at runtime |
| Storage | Supabase Vault (PII key, signing keys); provider API keys in Supabase/Vercel secrets, never in git |
| Distribution | Never exported to the client; server-only access via service role |
| Rotation | PII key rotation pattern in `PII_CUTOVER_RUNBOOK.md` (encrypt-to-vN). [CONFIRM rotation schedule — e.g. annual + on suspected compromise] |
| Revocation/destruction | On suspected compromise: rotate the affected key + `SUPABASE_SERVICE_ROLE_KEY` and re-encrypt (doc 05) |

## 5. Prohibited

No custom/home-grown ciphers; no committed keys/IVs; no public-sharing services for sensitive data
(e.g. the AV adapter must not use a public-scan API that retains/shares files — doc 04 A.8.7).

## 6. `pgcrypto` location

`pgcrypto` currently lives in the `public` schema (audit item, WARN). [CONFIRM] plan to relocate to an
`extensions` schema after a search-path dependency check (low priority).
