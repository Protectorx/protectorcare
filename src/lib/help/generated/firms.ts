// GENERATED FILE — do not edit. Built from docs/platform/firms/*.md by scripts/docs/build-guides.mjs.
// Change the documentation, then run: npm run docs:guides -- firms
import type { HelpGuide } from "../guide-types";

/** Goes up by one whenever this folder's set of guide ids changes (library version = base + Σ REVISION). */
export const REVISION = 1;

export const GUIDES: HelpGuide[] = [
  {
    "id": "family-access-request",
    "version": 1,
    "title": "Approve or decline a family member's access request",
    "summary": "Decide whether a family member can see a participant's information in the family portal, for a participant your firm supports.",
    "keywords": [
      "family access",
      "family portal",
      "approve family",
      "family request",
      "decline family",
      "family member"
    ],
    "roles": [],
    "personas": [
      "plan_manager",
      "support_coordinator"
    ],
    "entitySection": "overview",
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=overview",
    "when": [
      "You are an owner or admin of your firm.",
      "Your firm is actively engaged with the participant. When the engagement ends, that participant's requests drop off your list.",
      "Nothing notifies you when a request arrives, so check Family access requests on Home from time to time."
    ],
    "steps": [
      {
        "text": "Open Home.",
        "route": "/entity?s=overview"
      },
      {
        "text": "Scroll down to the Family access requests card."
      },
      {
        "text": "Check each request: the family member's name and relationship, and under it the participant it is for."
      },
      {
        "text": "Click Approve to approve the request, or click the cross button beside it to decline it."
      }
    ],
    "notes": [
      "\"Family access approved.\" — the request leaves the list. The contact is marked approved and switched on.",
      "\"Request declined.\" — the request leaves the list straight away, and that contact is closed for good. It can't be approved later.",
      "Nothing is sent to the family member or the participant, whichever you choose.",
      "A firm that only does plan management has no Home, so its members can't see or decide family access requests, and a link to Home opens another section instead. The participant's provider can still approve or decline the request.",
      "Approving doesn't give the family member a way in yet. No access code is sent, and if they ask again on the family portal, their request goes back to waiting and shows in your list again.",
      "Nothing tells you when a new request arrives. The cross button has no label, and it declines for good on one click.",
      "A decision doesn't check that the request is still waiting. If someone else, such as the participant's provider, approved it after your list loaded, declining it still closes that contact for good. Reload the page before you decide."
    ],
    "errors": [
      {
        "message": "No pending family access requests.",
        "meaning": "Nothing is waiting for your firm. You also see this if you are not an owner or admin, or if the participant isn't actively engaged with your firm.",
        "fix": "If a family member says they are waiting, ask your firm's owner to check, or ask the participant's provider."
      },
      {
        "message": "Couldn't load {list}",
        "meaning": "The list didn't load. This is a loading error, not an empty list.",
        "fix": "Click Try again."
      },
      {
        "message": "not_authorised",
        "meaning": "Since the list loaded, your role in the firm changed or your firm's engagement with the participant ended.",
        "fix": "Reload the page. If the request has gone, it is no longer yours to decide."
      },
      {
        "message": "request_not_found",
        "meaning": "The request no longer exists. It was removed after your list loaded.",
        "fix": "Reload the page. There is nothing more to do."
      }
    ],
    "doc": "docs/platform/firms/family-access-requests.md#approve-or-decline-a-family-members-access-request",
    "checks": [
      {
        "file": "src/components/entities/FamilyRequestsPanel.tsx",
        "text": "Family access requests"
      },
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Home"
      },
      {
        "file": "src/components/entities/FamilyRequestsPanel.tsx",
        "text": "Approve"
      },
      {
        "file": "src/components/entities/FamilyRequestsPanel.tsx",
        "text": "Family access approved."
      },
      {
        "file": "src/components/entities/FamilyRequestsPanel.tsx",
        "text": "Request declined."
      },
      {
        "file": "src/components/entities/FamilyRequestsPanel.tsx",
        "text": "No pending family access requests."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      },
      {
        "file": "supabase/migrations/20260722230000_worker_authority_tightening.sql",
        "text": "not_authorised"
      },
      {
        "file": "supabase/migrations/20260722230000_worker_authority_tightening.sql",
        "text": "request_not_found"
      }
    ]
  },
  {
    "id": "provider-family-request",
    "version": 1,
    "title": "Approve or decline a family member's access request in the Provider Portal",
    "summary": "Decide whether a family member can see a participant's information in the family portal, for a participant allocated to your business.",
    "keywords": [
      "family request",
      "approve family",
      "family access",
      "decline family",
      "family member",
      "family portal"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal",
    "when": [
      "You are an owner or admin of your business in its PRTCAS space.",
      "The participant is currently allocated to your business. When the allocation ends, that participant's requests drop off your list.",
      "Nothing notifies you when a request arrives, so check Family access requests on the Provider Portal from time to time."
    ],
    "steps": [
      {
        "text": "Open the Provider Portal.",
        "route": "/provider-portal"
      },
      {
        "text": "Scroll down past My Participants to the Family access requests card."
      },
      {
        "text": "Check each request: the family member's name and relationship, and under it the participant it is for."
      },
      {
        "text": "Click Approve to approve the request, or click the cross button beside it to decline it."
      }
    ],
    "notes": [
      "\"Family access approved.\" — the request leaves the list. The contact is marked approved and switched on.",
      "\"Request declined.\" — the request leaves the list straight away, and that contact is closed for good. It can't be approved later.",
      "Nothing is sent to the family member or the participant, whichever you choose.",
      "Approving doesn't give the family member a way in yet. No access code is sent, and if they ask again on the family portal, their request goes back to waiting and shows in your list again.",
      "Nothing tells you when a new request arrives. The cross button has no label, and it declines for good on one click.",
      "A decision doesn't check that the request is still waiting. If someone else, such as the participant's provider, approved it after your list loaded, declining it still closes that contact for good. Reload the page before you decide.",
      "Owners and managers of a subcontractor that runs its own workspace have no page that shows these requests."
    ],
    "errors": [
      {
        "message": "No pending family access requests.",
        "meaning": "Nothing is waiting for your business. You also see this if you are not an owner or admin, or if the participant isn't actively allocated to your business.",
        "fix": "If a family member says they are waiting, ask your business owner to check, or contact PRTCAS."
      },
      {
        "message": "Couldn't load {list}",
        "meaning": "The list didn't load. This is a loading error, not an empty list.",
        "fix": "Click Try again."
      },
      {
        "message": "not_authorised",
        "meaning": "Since the list loaded, the participant's allocation to your business ended or your role changed.",
        "fix": "Reload the page. If the request has gone, it is no longer yours to decide."
      },
      {
        "message": "request_not_found",
        "meaning": "The request no longer exists. It was removed after your list loaded.",
        "fix": "Reload the page. There is nothing more to do."
      },
      {
        "message": "Couldn't load your portal. Please try again shortly.",
        "meaning": "The Provider Portal didn't load, so the card isn't shown.",
        "fix": "Reload the page after a few minutes."
      },
      {
        "message": "No provider access",
        "meaning": "Your login isn't linked to a provider, so the card isn't shown.",
        "fix": "Contact PRTCAS."
      }
    ],
    "doc": "docs/platform/firms/family-access-requests.md#approve-or-decline-a-family-members-access-request-in-the-provider-portal",
    "checks": [
      {
        "file": "src/components/entities/FamilyRequestsPanel.tsx",
        "text": "Family access requests"
      },
      {
        "file": "src/pages/ProviderPortal.tsx",
        "text": "Provider Portal"
      },
      {
        "file": "src/pages/ProviderPortal.tsx",
        "text": "My Participants"
      },
      {
        "file": "src/components/entities/FamilyRequestsPanel.tsx",
        "text": "Approve"
      },
      {
        "file": "src/components/entities/FamilyRequestsPanel.tsx",
        "text": "Family access approved."
      },
      {
        "file": "src/components/entities/FamilyRequestsPanel.tsx",
        "text": "Request declined."
      },
      {
        "file": "src/components/entities/FamilyRequestsPanel.tsx",
        "text": "No pending family access requests."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      },
      {
        "file": "supabase/migrations/20260722230000_worker_authority_tightening.sql",
        "text": "not_authorised"
      },
      {
        "file": "supabase/migrations/20260722230000_worker_authority_tightening.sql",
        "text": "request_not_found"
      },
      {
        "file": "src/pages/ProviderPortal.tsx",
        "text": "Couldn't load your portal. Please try again shortly."
      },
      {
        "file": "src/pages/ProviderPortal.tsx",
        "text": "No provider access"
      }
    ]
  },
  {
    "id": "firm-update-contact-details",
    "version": 1,
    "title": "Update your business contact details",
    "summary": "Change your firm's trading name, contact email or registered address after Protector & Care has approved your firm.",
    "keywords": [
      "business details",
      "contact details",
      "email",
      "address",
      "trading name",
      "abn",
      "legal name",
      "organisation",
      "ndis registration",
      "registration number",
      "registration id"
    ],
    "roles": [],
    "personas": [
      "plan_manager",
      "support_coordinator"
    ],
    "entitySection": "organisation",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=organisation",
    "when": [
      "Your firm must be approved. Until then the portal shows your onboarding pack instead of its sections.",
      "You must be an owner or admin of the firm. Other members see \"Only an owner or admin of your business can change these.\""
    ],
    "steps": [
      {
        "text": "Open Organisation.",
        "route": "/entity?s=organisation"
      },
      {
        "text": "Under Contact details, change Trading name, Contact email or Registered address."
      },
      {
        "text": "Click Save changes."
      }
    ],
    "notes": [
      "\"Business details updated.\" — the new details are saved. The heading of the top card shows your trading name, or your legal name if you cleared the trading name.",
      "Save changes is greyed out again until you change something.",
      "Before you save, Discard puts back the saved values.",
      "You can't add or change your NDIS registration ID here. A plan-management firm approved without one can't add it itself, and claim exports need it: contact Protector & Care to have it added."
    ],
    "errors": [
      {
        "message": "contact_email must be a valid email address",
        "meaning": "The contact email has no @ in it.",
        "fix": "Type the full email address and click Save changes again."
      },
      {
        "message": "not authorised for this entity",
        "meaning": "Your login is not an active owner or admin of the firm, for example because your role changed after the page opened.",
        "fix": "Refresh the page. If the boxes are now greyed out, ask your firm's owner to make the change."
      },
      {
        "message": "Couldn't load your business record: {message}",
        "meaning": "The page couldn't read your firm's record.",
        "fix": "Refresh the page. If it keeps happening, contact Protector & Care."
      },
      {
        "message": "No business record is linked to your account.",
        "meaning": "Your login is not an active member of any firm, for example because an owner or admin deactivated you.",
        "fix": "Ask your firm's owner or an admin to reactivate you on Team."
      }
    ],
    "doc": "docs/platform/firms/organisation-and-team.md#update-your-business-contact-details",
    "checks": [
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Organisation"
      },
      {
        "file": "src/components/entities/EntityOrganisationPanel.tsx",
        "text": "Contact details"
      },
      {
        "file": "src/components/entities/EntityOrganisationPanel.tsx",
        "text": "Trading name"
      },
      {
        "file": "src/components/entities/EntityOrganisationPanel.tsx",
        "text": "Contact email"
      },
      {
        "file": "src/components/entities/EntityOrganisationPanel.tsx",
        "text": "Registered address"
      },
      {
        "file": "src/components/entities/EntityOrganisationPanel.tsx",
        "text": "Save changes"
      },
      {
        "file": "src/components/entities/EntityOrganisationPanel.tsx",
        "text": "Business details updated."
      },
      {
        "file": "src/components/entities/EntityOrganisationPanel.tsx",
        "text": "Discard"
      },
      {
        "file": "supabase/migrations/20260804111000_entity_org_self_service.sql",
        "text": "contact_email must be a valid email address"
      },
      {
        "file": "supabase/migrations/20260804111000_entity_org_self_service.sql",
        "text": "not authorised for this entity"
      },
      {
        "file": "src/components/entities/EntityOrganisationPanel.tsx",
        "text": "Couldn't load your business record:"
      },
      {
        "file": "src/components/entities/EntityOrganisationPanel.tsx",
        "text": "No business record is linked to your account."
      },
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Team"
      }
    ]
  },
  {
    "id": "firm-invite-team-member",
    "version": 1,
    "title": "Invite a worker to your firm's portal",
    "summary": "Give a colleague access to your firm's portal, limited to the participants engaged with your firm.",
    "keywords": [
      "invite",
      "team",
      "staff",
      "add worker",
      "colleague",
      "new user",
      "give access"
    ],
    "roles": [],
    "personas": [
      "plan_manager",
      "support_coordinator"
    ],
    "entitySection": "team",
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=team",
    "when": [
      "Your firm must be approved and you must be its owner or an admin, or Team isn't in your sections.",
      "Use the email address the person signs in with. If they already have a ProtectorCare login, that email sends the invitation to their account."
    ],
    "steps": [
      {
        "text": "Open Team.",
        "route": "/entity?s=team"
      },
      {
        "text": "Click the Invite worker button at the top right of Your team."
      },
      {
        "text": "Type the person's email address in Email."
      },
      {
        "text": "If you like, type their name in Full name."
      },
      {
        "text": "Click Send invite."
      }
    ],
    "notes": [
      "\"Worker added — they'll get a set-password email.\" — the email had no ProtectorCare login, so one was made and the person joined your team straight away. They appear under Your team as a Plan-management worker or Support-coordination worker, and they set a password from the emailed link before they sign in.",
      "\"Invitation sent — they'll accept it from their own account before joining.\" — the email already has a login. Nothing changes on their account until they accept. Until then they are listed under Awaiting acceptance.",
      "\"Invitation recorded, but the email could not be sent. They can accept it from the banner when they next sign in.\" — the invitation stands, but no email went out. To try the email again, revoke the invitation and invite them again.",
      "When the server refuses an invite, the screen doesn't say why.",
      "The set-password link a new worker gets may not sign them in, so the page shows \"Invalid or expired link\" even for a new invitation. This hasn't been checked on the live site. If it happens, they click Request new link on that page (or Forgot password? on the sign-in page), type their email and open the new email in the same browser.",
      "Inviting the same email again while its invitation is waiting reuses that invitation and doesn't send another email, although the screen still says \"Invitation sent — they'll accept it from their own account before joining.\" An invitation more than 14 days old can't be accepted, yet it stays under Awaiting acceptance, and inviting again reuses it too. To send a fresh invitation, click Revoke, then invite the person again.",
      "The banner with Accept and Decline that the invitation message mentions shows only in the full app with the left sidebar. Someone who signs in only to the firm workspace or another portal never sees it, so they need the email to accept."
    ],
    "errors": [
      {
        "message": "Edge Function returned a non-2xx status code",
        "meaning": "The server refused the invite, and the screen doesn't say why. The usual reasons: your login is no longer an active owner or admin of the firm, the firm is no longer approved, your firm's workspace was never set up, or no account could be made or found for that email.",
        "fix": "Refresh the page, check that Team is still in your sections and that the email is right, then try again. If it still fails, contact Protector & Care."
      },
      {
        "message": "Couldn't load {what}",
        "meaning": "Your team list, or the list of invitations waiting to be accepted, didn't load. \"This is a loading error, not an empty list.\"",
        "fix": "Click Try again, or refresh the page."
      }
    ],
    "doc": "docs/platform/firms/organisation-and-team.md#invite-a-worker-to-your-firms-portal",
    "checks": [
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Team"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Invite"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Your team"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Email"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Full name"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Send invite"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Plan-management worker"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Support-coordination worker"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Worker added — they'll get a set-password email."
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Awaiting acceptance"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Invitation sent — they'll accept it from their own account before joining."
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Invitation recorded, but the email could not be sent. They can accept it from the banner when they next sign in."
      },
      {
        "file": "src/pages/ResetPassword.tsx",
        "text": "Request new link"
      },
      {
        "file": "src/pages/Login.tsx",
        "text": "Forgot password?"
      },
      {
        "file": "src/pages/ResetPassword.tsx",
        "text": "Invalid or expired link"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Revoke"
      },
      {
        "file": "src/components/entities/WorkerInvitationsBanner.tsx",
        "text": "Accept"
      },
      {
        "file": "src/components/entities/WorkerInvitationsBanner.tsx",
        "text": "Decline"
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Edge Function returned a non-2xx status code"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "firm-deactivate-member",
    "version": 1,
    "title": "Revoke an invitation or deactivate a member",
    "summary": "Cancel an invitation nobody has accepted yet, or switch a team member's membership of your firm off or back on.",
    "keywords": [
      "remove staff",
      "deactivate",
      "reactivate",
      "revoke invite",
      "cancel invitation",
      "remove access"
    ],
    "roles": [],
    "personas": [
      "plan_manager",
      "support_coordinator"
    ],
    "entitySection": "team",
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=team",
    "when": [
      "Your firm must be approved and you must be its owner or an admin, or Team isn't in your sections."
    ],
    "steps": [
      {
        "text": "Open Team.",
        "route": "/entity?s=team"
      },
      {
        "text": "To cancel an invitation, find the email under Awaiting acceptance and click Revoke."
      },
      {
        "text": "To switch someone's membership off, click Deactivate on their row."
      },
      {
        "text": "To switch it back on, click Reactivate on their row."
      }
    ],
    "notes": [
      "\"Invitation revoked\" — the invitation leaves Awaiting acceptance and can no longer be accepted.",
      "\"Updated\" — after Deactivate the member's row shows inactive; after Reactivate it no longer does. Deactivated members stay in the list so you can switch them back on.",
      "Deactivate takes effect straight away. There is no confirmation step.",
      "Deactivate leaves the employee record and employee login your firm's workspace gave the person, so it doesn't end their access to the workspace. Contact Protector & Care to remove that access too."
    ],
    "errors": [
      {
        "message": "not authorised",
        "meaning": "Your login is no longer an active owner or admin of the firm.",
        "fix": "Refresh the page. If Team has gone from your sections, ask your firm's owner."
      },
      {
        "message": "Couldn't load {what}",
        "meaning": "Your team list, or the list of invitations waiting to be accepted, didn't load. \"This is a loading error, not an empty list.\"",
        "fix": "Click Try again, or refresh the page."
      }
    ],
    "doc": "docs/platform/firms/organisation-and-team.md#revoke-an-invitation-or-deactivate-a-member",
    "checks": [
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Team"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Awaiting acceptance"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Revoke"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Deactivate"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Reactivate"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Invitation revoked"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "inactive"
      },
      {
        "file": "src/components/entities/TeamPanel.tsx",
        "text": "Updated"
      },
      {
        "file": "supabase/migrations/20260721060000_subcontractor_onboarding_phase_d.sql",
        "text": "not authorised"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "firm-change-password",
    "version": 1,
    "title": "Change your password from the sign-in page",
    "summary": "Set a new password from the sign-in page, because the firm workspace has no password setting of its own.",
    "keywords": [
      "password",
      "change password",
      "reset password",
      "forgot password",
      "new password",
      "mfa"
    ],
    "roles": [],
    "personas": [
      "plan_manager",
      "support_coordinator"
    ],
    "entitySection": "organisation",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=organisation",
    "lead": "The firm workspace has no password setting of its own, so you change your password from the sign-in page.",
    "when": [
      "You can open the email account your login uses: the reset link is sent there."
    ],
    "steps": [
      {
        "text": "Click Sign out. It's at the bottom of the rail or sidebar on the left, at the top right on a phone, or in the Account menu."
      },
      {
        "text": "On the sign-in page, click Forgot password? beside Password."
      },
      {
        "text": "Type the email address you sign in with in Email."
      },
      {
        "text": "Click Send reset link."
      },
      {
        "text": "Open the email and click the link in it."
      },
      {
        "text": "On Set new password, type your new password in New password and again in Confirm password."
      },
      {
        "text": "Click Update password."
      },
      {
        "text": "Click Sign in with new password. You're still signed in from the link, so it takes you straight to your workspace."
      }
    ],
    "notes": [
      "\"Check your email\" — the reset link is on its way to that address.",
      "\"Password updated\" — your new password is saved. Use it next time you sign in.",
      "If your login has no organisation workspace of its own, it can't open Settings, so you can't change your password or set up MFA while signed in. Use Forgot password? on the sign-in page instead."
    ],
    "errors": [
      {
        "message": "Please enter a valid email",
        "meaning": "The email box is empty, or what you typed isn't an email address.",
        "fix": "Type the email address you sign in with."
      },
      {
        "message": "Invalid or expired link",
        "meaning": "The page opened without a valid reset link, usually because the link has expired or was already used.",
        "fix": "Click Request new link and use the newest email."
      },
      {
        "message": "Passwords do not match",
        "meaning": "The two boxes hold different text.",
        "fix": "Type the same new password in both boxes."
      },
      {
        "message": "Password must be at least 8 characters",
        "meaning": "The new password is shorter than 8 characters.",
        "fix": "Choose a longer password."
      },
      {
        "message": "Password must contain at least one uppercase letter",
        "meaning": "The new password has no capital letter.",
        "fix": "Add at least one capital letter."
      },
      {
        "message": "Password must contain at least one number",
        "meaning": "The new password has no digit.",
        "fix": "Add at least one number."
      }
    ],
    "doc": "docs/platform/firms/your-workspace.md#change-your-password-from-the-sign-in-page",
    "checks": [
      {
        "file": "src/components/workspace/EntityWorkspaceLayout.tsx",
        "text": "Sign out"
      },
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Account menu"
      },
      {
        "file": "src/pages/Login.tsx",
        "text": "Forgot password?"
      },
      {
        "file": "src/pages/ResetPassword.tsx",
        "text": "Password"
      },
      {
        "file": "src/pages/ForgotPassword.tsx",
        "text": "Email"
      },
      {
        "file": "src/pages/ForgotPassword.tsx",
        "text": "Send reset link"
      },
      {
        "file": "src/pages/ResetPassword.tsx",
        "text": "Set new password"
      },
      {
        "file": "src/pages/ResetPassword.tsx",
        "text": "New password"
      },
      {
        "file": "src/pages/ResetPassword.tsx",
        "text": "Confirm password"
      },
      {
        "file": "src/pages/ResetPassword.tsx",
        "text": "Update password"
      },
      {
        "file": "src/pages/ResetPassword.tsx",
        "text": "Sign in with new password"
      },
      {
        "file": "src/pages/ForgotPassword.tsx",
        "text": "Check your email"
      },
      {
        "file": "src/pages/ResetPassword.tsx",
        "text": "Password updated"
      },
      {
        "file": "src/pages/ForgotPassword.tsx",
        "text": "Please enter a valid email"
      },
      {
        "file": "src/pages/ResetPassword.tsx",
        "text": "Invalid or expired link"
      },
      {
        "file": "src/pages/ResetPassword.tsx",
        "text": "Request new link"
      },
      {
        "file": "src/pages/ResetPassword.tsx",
        "text": "Passwords do not match"
      },
      {
        "file": "src/lib/password-schema.ts",
        "text": "Password must be at least 8 characters"
      },
      {
        "file": "src/lib/password-schema.ts",
        "text": "Password must contain at least one uppercase letter"
      },
      {
        "file": "src/lib/password-schema.ts",
        "text": "Password must contain at least one number"
      }
    ]
  }
];
