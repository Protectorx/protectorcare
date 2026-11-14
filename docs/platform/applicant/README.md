# Applicant: firms before approval

These pages are for a plan-management firm, a support-coordination firm or a care provider that has
applied to work under the PRTCAS umbrella and isn't approved yet. They cover registering on the Join page,
setting a password from the invitation, signing in for the first time, and filling in the onboarding pack
until Protector & Care approves the firm.

Help persona: none yet. Applicant pages carry no `help-guide` blocks until the owner decides D3, so
`npm run docs:guides` writes no `applicant` file. The guides planned for this folder
(`applicant-business-details`, `applicant-upload-documents`, `applicant-esign-agreement` and
`applicant-changes-requested`) wait for that decision; the tasks they would come from are on
[Your onboarding pack](onboarding-pack.md).

Once a firm is approved, its pages are in [`firms/`](../firms/README.md) (plan-management and
support-coordination firms) and `provider/` (care-provider subcontractors).

## Pages

| Page | What it covers |
|---|---|
| [Register your business](register-your-business.md) | Registering on the Join page as a plan manager, support coordinator or care provider, why a registered provider sets up its own workspace instead (BR-1), setting your password from the invitation email, and signing in for the first time. |
| [Your onboarding pack](onboarding-pack.md) | Business and bank details, the compliance documents each firm type needs, providing the signed subcontractor agreement (**E-sign** doesn't work yet), the status badges, answering a request for changes, and what approval gives each firm type. |

## New gaps found

Gaps found while writing these pages that are not in [the gap register](../_gaps.md). Pages may cite them
by id. They go to the owner for the register (decision D9). Ids are numbered by page: 1x
register-your-business, 2x onboarding-pack. Entries marked *Security* need a fix, not only a docs note.
Entries marked *Not verified* were traced in code but need a live check.

### Register your business

- NEW-applicant-11: *Not verified.* Invitation links may not open the password page. Every applicant and
  firm invitation (register-business-entity, refer-subcontractor, invite-entity-member,
  invite-entity-worker) uses the admin invite with a return to `/reset-password`. The browser client uses
  the PKCE flow, and the auth library rejects an implicit-grant callback under PKCE, so `/reset-password`
  probably shows "Invalid or expired link" for every invitation. Workaround on the page: **Request new
  link**, which sends a PKCE reset email. Evidence: `src/integrations/supabase/client.ts`
  `flowType: 'pkce'`; `node_modules/@supabase/auth-js/dist/main/GoTrueClient.js`
  `'Not a valid PKCE flow url.'`; `src/pages/ResetPassword.tsx` `if (type === "recovery") {`;
  `supabase/functions/register-business-entity/index.ts` `inviteUserByEmail(contact_email, { redirectTo })`.
- NEW-applicant-12: The Join page shows "Registration submitted — ProtectorCare will review and approve
  your account." even when the invitation email failed: the function returns `contact_invited`, and the
  page ignores it. PRTCAS also has no in-app way to re-invite a pending applicant, although the function's
  comment says an admin can: invite-entity-member refuses any firm that isn't active. Evidence:
  `src/pages/JoinPortal.tsx` `toast.success("Registration submitted` (the page never reads
  `contact_invited`); `supabase/functions/register-business-entity/index.ts`
  `contact_invited: contactInvited` and `Best-effort — the entity still exists`;
  `supabase/functions/invite-entity-member/index.ts` `Entity must be active before inviting members`.
- NEW-applicant-13: Raw error codes appear as the Join page's error message: `could_not_register`,
  `platform_not_configured` and `internal_error`, because the page shows the response's `error` when there
  is no `detail`. The friendlier "Registration failed" fallback is effectively never shown. Evidence:
  `src/pages/JoinPortal.tsx` `body?.detail || body?.error`;
  `supabase/functions/register-business-entity/index.ts` `json(500, { error: "could_not_register" })`,
  `json(503, { error: "platform_not_configured" })`, `json(500, { error: "internal_error" })`.
- NEW-applicant-14: Linking an existing login is case-sensitive on the typed contact email. The function
  trims the email but doesn't lower-case it, then compares it with each login's lower-cased email. An
  applicant who types capitals gets no owner membership or partner role, is told the registration
  succeeded, and can never reach the onboarding pack. Evidence:
  `supabase/functions/register-business-entity/index.ts`
  `const contact_email = String(body.contact_email || "").trim();` and
  `(x.email || "").toLowerCase() === contact_email`.

### Your onboarding pack

- NEW-applicant-21: The reasons the e-sign agreement can't be started are never shown. Every refusal from
  start-agreement-esign (not the owner or an admin, no contact email, onboarding closed, PDF or envelope
  failure) reaches the applicant as "Edge Function returned a non-2xx status code". The same class as
  GAP-082, for this function. Evidence: `src/components/entities/OnboardingForm.tsx` `esign()` reads
  `(data as {error}).error`, but `node_modules/@supabase/functions-js/dist/module/FunctionsClient.js`
  returns `data: null` with a `FunctionsHttpError` on any non-2xx;
  `supabase/functions/start-agreement-esign/index.ts` returns 403/400/404/500 with `{ error }`.
- NEW-applicant-22: Most of the signing page's error messages can't appear. usign-public answers an
  invalid, expired, signed or declined link, a wrong turn, a wrong access code and a lockout with non-2xx
  statuses, so signers always see "Could not load this document." when the page loads, or "Something went
  wrong." when they submit. "Incorrect access code." and the lockout message never show, including on
  staff-sent envelopes with an access code. Evidence: `supabase/functions/usign-public/session.ts`
  (`json({ error }, 404/410/409/401/429)`); `src/pages/SignDocument.tsx`
  `setError("Could not load this document.")` and `errorMessage(data?.error) || "Could not submit."`.
- NEW-applicant-23: After **Decline**, the signing page says "The sender has been notified.", but
  usign-public's decline only sets statuses and writes an audit event: nobody is notified. For the
  self-serve agreement the sender is the applicant. Evidence: `src/pages/SignDocument.tsx`
  `The sender has been notified.`; `supabase/functions/usign-public/decline.ts` (no notification or email).
- NEW-applicant-24: If sealing fails, the unsigned source PDF is filed as the verified **Subcontractor
  agreement**: the filing trigger uses the sealed path or, failing that, the source path, and marks the row
  verified as soon as the envelope completes. Evidence:
  `supabase/migrations/20261029150000_cross_tenant_write_ties.sql`
  `v_path := COALESCE(NEW.sealed_document_path, NEW.source_document_path);`;
  `supabase/functions/usign-public/sign.ts` (records `seal_failed` and still answers ok).
- NEW-applicant-25: Replacing an e-signed agreement breaks the reviewer's view link. The e-sign trigger sets
  the row's storage bucket to `files`; a later **Upload** and **Save** writes a path in the
  subcontractor-docs bucket but never resets the bucket, so the review dialog asks the wrong bucket for the
  file. Evidence: `supabase/migrations/20261029150000_cross_tenant_write_ties.sql`
  `storage_bucket = 'files'`; `src/components/entities/OnboardingForm.tsx` (the row saved by `DocRow` has no
  `storage_bucket`); `src/components/entities/SubcontractorReviewDialog.tsx`
  `view(d.file_path, d.storage_bucket)`.
- NEW-applicant-26: *Not verified.* The e-sign tab may be blocked as a pop-up: `window.open` runs after an
  awaited call that generates the PDF, by which time the click may no longer count as a user action. The
  success message still says the agreement is opening in a new tab. Evidence:
  `src/components/entities/OnboardingForm.tsx` `esign()` (`await supabase.functions.invoke(...)` then
  `window.open(..., "_blank", "noopener")`).
- NEW-applicant-27: The submission check ignores a document's review status and a missing expiry date. A
  document Protector & Care marked rejected still counts. An insurance or worker-screening document saved
  without an **Expires** date counts as current for ever, and is never reminded about or suspended on.
  Evidence: `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql`
  `and (d.expires_at is null or d.expires_at >= current_date))` (no status filter);
  `src/components/entities/OnboardingForm.tsx` (the **Expires** box isn't required).
- NEW-applicant-28: **E-sign** can never work. start-agreement-esign saves the agreement PDF at
  `agreements/{entity}-{timestamp}.pdf` in the `files` bucket and stores that as the envelope's
  `source_document_path`, but usign-public/session only accepts a source path inside the envelope's own
  folder (`{tenant}/usign/{envelope}/...`) and answers 500 `bad_document_path` otherwise, so the signing tab
  always shows "Could not load this document.". The helper that accepts the agreement path,
  `usignSourcePathOk`, is used only by usign/seal; session.ts should use it too. Until then the onboarding
  form's note ("The subcontractor agreement can be signed electronically") is untrue, and applicants have no
  in-app copy of the agreement to sign and upload. The page tells them to upload a signed copy and ask
  Protector & Care for the agreement. Evidence: `supabase/functions/start-agreement-esign/index.ts`
  `` const path = `agreements/${entityId}-${Date.now()}.pdf`; ``; `supabase/functions/usign-public/session.ts`
  `if (!usignPathInEnvelope(envelope.source_document_path, envelope)) return json({ error: "bad_document_path" }, 500);`;
  `supabase/functions/_shared/storage-path.ts` (`usignPathInEnvelope` needs `{tenant}/usign/{envelope}/...`;
  `usignSourcePathOk` accepts `agreements/{entity}-...`); `src/test/storage-path-ties.test.ts`
  (`usignPathInEnvelope(agreements/...)` is pinned to false); `src/pages/SignDocument.tsx`
  `setError("Could not load this document.")`.
- NEW-applicant-29: A document that expires while the application is submitted doesn't move it back to
  **In progress**, and it stays in Protector & Care's approval inbox with the expired document. The pack is
  only re-checked when details are saved, when a document row changes or when an e-signed envelope
  completes; the daily expiry job looks only at approved firms. Evidence:
  `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` (`update_my_onboarding`
  calls `recompute_entity_onboarding`); `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql`
  (the `recompute_onboarding` trigger on `business_entity_documents`);
  `supabase/migrations/20261028150000_resync_function_text_to_repo.sql`
  (`process_subcontractor_document_expiries` filters on `be.onboarding_status = 'active'`).
