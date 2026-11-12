# Glossary

Terms the documentation uses without explaining them each time. Each entry names where the repository
defines or uses it. Pages may link here: `[PRTCAS](../_glossary.md#prtcas)` (one more `../` for a page
under `staff-admin/`).

## AAL2
Authenticator assurance level 2: a session that has been verified with a second factor (MFA). Some
sensitive actions, such as payment releases, check for it on the server (`_is_aal2()`) whatever the
person's MFA setting. Source: `src/lib/mfa.ts`, `src/components/admin/Tier2StepUp.tsx`.

## BR-1
Business rule 1: care-provider subcontractors are not NDIS- or aged-care-registered and operate under
PRTCAS. It covers provider subcontractors only, not plan-management or support-coordination firms.
Source: `docs/business-rules.md`.

## HCP
Home Care Packages, the aged-care program that Support at Home replaced on 1 November 2025. Some screens
still say "Home Care Package" or "HCP Level" (GAP-028). Source: `docs/agedcare-sah-claiming.md`.

## MFA
Two-factor authentication: a 6-digit code from an authenticator app at sign-in. Each person chooses
whether to use it, unless their organisation's MFA policy requires it. Source:
`src/components/security/MfaSettingsCard.tsx`, `src/lib/mfa.ts`.

## myplace
The NDIA's provider portal. Plan-management firms upload bulk claim files there; ProtectorCare prepares
the file but does not send it. Source: `src/lib/entity-sections.ts` ("export, upload in myplace").

## NDIA
The National Disability Insurance Agency, which runs the NDIS and pays NDIS claims.

## NDIS
The National Disability Insurance Scheme.

## PACE
The NDIA's current computer system for NDIS plans and payments. Requests for service from the NDIA
arrive as PACE payloads, and plan-manager validation checks line items against PACE rules. Source:
`src/lib/entity-sections.ts`.

## PRODA
Provider Digital Access, Services Australia's sign-in system for organisations. ProtectorCare uses a PRODA
B2B device for an organisation (Admin → PRODA). There is no direct PRODA claim lodgement (GAP-027).
Source: `docs/proda-setup.md`, `src/components/admin/ProdaSetupPanel.tsx`.

## PRTCAS
Protector & Care, the organisation behind ProtectorCare. Its own organisation on the platform is the
platform tenant (`tenants.is_platform`), and it is the registered provider of record that care-provider
subcontractors work under (BR-1). A *PRTCAS operator* is a platform_admin, or a company_admin of that
tenant. Source: `docs/business-rules.md`, `src/App.tsx` (`PrtcasOnly`).

## RFS
Request for service: a request from the NDIA (or a My Aged Care referral) that a support-coordination
firm accepts or declines in its RFS inbox. Source: `src/lib/entity-sections.ts`.

## SaH
Support at Home, the aged-care program that replaced Home Care Packages on 1 November 2025. Its claims go
to Services Australia, not the NDIA, and ProtectorCare only stages them (GAP-027). Source:
`docs/agedcare-sah-claiming.md`.

## SCHADS
The Social, Community, Home Care and Disability Services Industry Award, which sets pay rates and loadings
for most care workers. Payroll and timesheet checks use it. Source: `src/lib/schads-engine.ts`.

## Subcontractor space
Where an approved care-provider subcontractor works under PRTCAS, at `/provider-portal`, without an
organisation of its own. Subcontractors approved before BR-1 may still have their own organisation
("legacy"). Source: `src/components/ProtectedRoute.tsx`, `docs/business-rules.md`.

## Tier 1, Tier 2
Access levels on the PRTCAS Access & roles page. Tier 1 is an auditor: read-only everything, exports
watermarked. Tier 2 is a manager with the dual-factor override: payment release, restricted-status
changes and audit exports need a second factor and a second Tier 2 approver. Source:
`src/pages/admin/AccessRoles.tsx`.
