// The in-app help guide library: one curated guide per task, versioned in the repo.
//
// RULES for anyone editing this file (src/test/help-guides.test.ts enforces most of them):
//  * Every step names the REAL menu, tab, button and field labels of this app, exactly as they are
//    rendered. Each guide lists `checks`: the source file and the exact UI text a step relies on. The
//    test fails if that text disappears from the file, so a renamed button breaks the build instead
//    of leaving a guide that lies.
//  * `route` (and any step `route`) must be a real route in src/App.tsx, and the guide's `roles` must
//    all be allowed by that route's role gate; `modules` must include the route's moduleId.
//  * Bump the guide's `version` whenever its steps change (feedback is stored per guide version), and
//    bump HELP_LIBRARY_VERSION when guides are added or removed.
//  * Never describe a control that does not exist yet, and never invent data in examples.

export const HELP_LIBRARY_VERSION = 2;

export type HelpRole = "platform_admin" | "company_admin" | "manager" | "employee" | "viewer";
export const HELP_ROLES: readonly HelpRole[] = ["platform_admin", "company_admin", "manager", "employee", "viewer"];

export type HelpSurface = "desktop" | "mobile";

export interface HelpStep {
  text: string;
  /** Optional deep link for this step ("Take me there"). */
  route?: string;
}

export interface HelpGuide {
  id: string;
  version: number;
  title: string;
  summary: string;
  /** Extra search words people actually type ("prices", "rates", "2fa" …). */
  keywords: string[];
  /** Who the guide applies to (signed-in web roles). Mobile guides use "employee". */
  roles: HelpRole[];
  /** Module ids (src/lib/modules.ts) the tenant must have enabled. Empty = always available. */
  modules: string[];
  surface: HelpSurface;
  /** The page the task happens on — the guide's "Take me there" link. */
  route: string;
  /** One line shown above the steps when the question assumes something the app doesn't do
   *  ("Clients aren't permanently deleted…"). */
  lead?: string;
  steps: HelpStep[];
  notes?: string[];
  /** UI text each step relies on, and the file that renders it (verified by the test). */
  checks: Array<{ file: string; text: string }>;
}

const STAFF: HelpRole[] = ["platform_admin", "company_admin", "manager", "employee", "viewer"];
const MANAGERS: HelpRole[] = ["platform_admin", "company_admin", "manager"];
const ADMINS: HelpRole[] = ["platform_admin", "company_admin"];

const OPEN_SETTINGS = "Click your avatar in the top-right corner (the Account menu) and choose Profile & settings.";

export const HELP_GUIDES: HelpGuide[] = [
  // ── Account & security (everyone) ────────────────────────────────────────────────────────────
  {
    id: "turn-on-mfa",
    version: 2,
    title: "Turn on two-factor authentication (MFA)",
    summary: "Protect your login with a 6-digit code from an authenticator app. It's optional — you choose.",
    keywords: ["mfa", "2fa", "two factor", "two-factor", "authenticator", "totp", "security", "code", "activate", "enable", "secure"],
    roles: STAFF,
    modules: [],
    surface: "desktop",
    route: "/settings?tab=security",
    steps: [
      { text: OPEN_SETTINGS },
      { text: "Open the Security tab.", route: "/settings?tab=security" },
      { text: "In the Two-factor authentication (MFA) card, click Turn on two-factor authentication." },
      { text: "Open an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, 1Password, Authy…) and scan the QR code. If you can't scan, type in the setup key shown under it." },
      { text: "Type the 6-digit code the app shows into the box and click Verify and turn on." },
      { text: "From now on you'll be asked for a code from the app each time you sign in. You can turn it off again in the same card." },
    ],
    notes: [
      "MFA is optional: nobody is made to use it because of their role. It is only required if your organisation's MFA policy says so.",
      "If the card already lists an authenticator but says MFA is off (one set up earlier), you are not asked for a code at sign-in. To start using it, click Turn on two-factor authentication, type the current code from that app into Current authenticator code and click Turn on MFA.",
      "Add a second phone with Add a backup authenticator, or keep the setup key in a password manager, in case you lose your phone. There are no SMS or printed backup codes.",
    ],
    checks: [
      { file: "src/components/AccountMenu.tsx", text: "Profile &amp; settings" },
      { file: "src/pages/Settings.tsx", text: '<TabsTrigger value="security">Security</TabsTrigger>' },
      { file: "src/components/security/MfaSettingsCard.tsx", text: "Two-factor authentication (MFA)" },
      { file: "src/components/security/MfaSettingsCard.tsx", text: "Turn on two-factor authentication" },
      { file: "src/components/security/MfaSettingsCard.tsx", text: "Verify and turn on" },
      { file: "src/components/security/MfaSettingsCard.tsx", text: "Add a backup authenticator" },
      { file: "src/components/security/MfaSettingsCard.tsx", text: "An authenticator is set up on your account, but MFA is off" },
      { file: "src/components/security/MfaSettingsCard.tsx", text: "Current authenticator code" },
      { file: "src/components/security/MfaSettingsCard.tsx", text: "Turn on MFA" },
    ],
  },
  {
    id: "turn-off-mfa",
    version: 2,
    title: "Turn off two-factor authentication (MFA)",
    summary: "Stop being asked for an authenticator code when you sign in.",
    keywords: ["mfa", "2fa", "two factor", "disable", "remove", "turn off", "deactivate", "authenticator", "lost phone"],
    roles: STAFF,
    modules: [],
    surface: "desktop",
    route: "/settings?tab=security",
    steps: [
      { text: OPEN_SETTINGS },
      { text: "Open the Security tab.", route: "/settings?tab=security" },
      { text: "In the Two-factor authentication (MFA) card, click Turn off." },
      { text: "Type the current 6-digit code from your authenticator app into Current authenticator code and click Turn off MFA. The code proves it's really you." },
    ],
    notes: [
      "Turning MFA off also removes the authenticators from your account. You can turn it on again any time.",
      "The Turn off button isn't shown if your organisation's MFA policy requires MFA for your account.",
      "If an authenticator is listed but MFA is already off, the button is called Remove authenticator instead.",
      "If you lost every phone with your authenticator, ask your organisation's administrator to contact ProtectorCare support.",
    ],
    checks: [
      { file: "src/components/security/MfaSettingsCard.tsx", text: "Turn off two-factor authentication?" },
      { file: "src/components/security/MfaSettingsCard.tsx", text: "Current authenticator code" },
      { file: "src/components/security/MfaSettingsCard.tsx", text: "Turn off MFA" },
      { file: "src/components/security/MfaSettingsCard.tsx", text: "Remove authenticator" },
    ],
  },
  {
    id: "require-mfa-organisation",
    version: 1,
    title: "Require MFA for your organisation",
    summary: "Company admins can make two-factor authentication compulsory for admins or for everyone.",
    keywords: ["mfa", "2fa", "policy", "require", "enforce", "compulsory", "mandatory", "organisation", "company", "everyone"],
    roles: ADMINS,
    modules: [],
    surface: "desktop",
    route: "/settings?tab=security",
    steps: [
      { text: "Turn on two-factor authentication for yourself first (see “Turn on two-factor authentication (MFA)”). Changing the policy needs a session verified with your code." },
      { text: OPEN_SETTINGS },
      { text: "Open the Security tab.", route: "/settings?tab=security" },
      { text: "In the Organisation MFA policy card, open Policy and choose Required for company admins or Required for everyone in the organisation." },
      { text: "Click Save policy. People it applies to are asked to set up MFA the next time they open the app." },
    ],
    notes: ["The default is Optional — each person chooses."],
    checks: [
      { file: "src/components/security/MfaSettingsCard.tsx", text: "Organisation MFA policy" },
      { file: "src/components/security/MfaSettingsCard.tsx", text: "Save policy" },
      { file: "src/lib/mfa.ts", text: "Required for company admins" },
      { file: "src/lib/mfa.ts", text: "Required for everyone in the organisation" },
      { file: "src/lib/mfa.ts", text: "Optional — each person chooses" },
    ],
  },
  {
    id: "update-my-details",
    version: 1,
    title: "Edit or update your details",
    summary: "Change the name and photo on your account.",
    keywords: ["profile", "details", "name", "photo", "avatar", "picture", "edit", "update", "change", "my account", "personal"],
    roles: STAFF,
    modules: [],
    surface: "desktop",
    route: "/settings?tab=profile",
    steps: [
      { text: OPEN_SETTINGS },
      { text: "Stay on the Profile tab.", route: "/settings?tab=profile" },
      { text: "Type your name in Full Name. To change your photo, hover over the picture and click the camera, then choose an image (JPEG, PNG, GIF or WebP, under 5 MB)." },
      { text: "Click Save Changes." },
    ],
    notes: ["Your email address can't be changed here — it is your login."],
    checks: [
      { file: "src/pages/Settings.tsx", text: '<TabsTrigger value="profile">Profile</TabsTrigger>' },
      { file: "src/pages/Settings.tsx", text: "<Label>Full Name</Label>" },
      { file: "src/pages/Settings.tsx", text: "Save Changes" },
      { file: "src/pages/Settings.tsx", text: "Email cannot be changed" },
    ],
  },
  {
    id: "change-password",
    version: 1,
    title: "Change your password",
    summary: "Set a new password for your login.",
    keywords: ["password", "change password", "reset", "login", "security"],
    roles: STAFF,
    modules: [],
    surface: "desktop",
    route: "/settings?tab=security",
    steps: [
      { text: OPEN_SETTINGS },
      { text: "Open the Security tab.", route: "/settings?tab=security" },
      { text: "In Change Password, type the new password in New Password and again in Confirm New Password." },
      { text: "Click Update Password." },
    ],
    notes: ["Forgotten your password and signed out? Use Forgot password on the sign-in page instead."],
    checks: [
      { file: "src/pages/Settings.tsx", text: "Change Password" },
      { file: "src/pages/Settings.tsx", text: "<Label>Confirm New Password</Label>" },
      { file: "src/pages/Settings.tsx", text: "Update Password" },
    ],
  },
  {
    id: "notification-preferences",
    version: 1,
    title: "Choose which notifications you get",
    summary: "Switch individual notifications on or off.",
    keywords: ["notifications", "alerts", "emails", "notify", "preferences", "stop emails"],
    roles: STAFF,
    modules: [],
    surface: "desktop",
    route: "/settings?tab=notifications",
    steps: [
      { text: OPEN_SETTINGS },
      { text: "Open the Notifications tab.", route: "/settings?tab=notifications" },
      { text: "In Notification Preferences, use the switches to turn each notification on or off." },
    ],
    checks: [
      { file: "src/pages/Settings.tsx", text: '<TabsTrigger value="notifications">Notifications</TabsTrigger>' },
      { file: "src/components/NotificationPreferences.tsx", text: "Notification Preferences" },
    ],
  },
  {
    id: "dark-mode",
    version: 1,
    title: "Switch to dark mode",
    summary: "Change between the light and dark theme.",
    keywords: ["dark mode", "theme", "appearance", "light", "colour", "color", "night"],
    roles: STAFF,
    modules: [],
    surface: "desktop",
    route: "/settings?tab=appearance",
    steps: [
      { text: OPEN_SETTINGS },
      { text: "Open the Appearance tab.", route: "/settings?tab=appearance" },
      { text: "Turn the Dark Mode switch on (or off for the light theme)." },
    ],
    checks: [
      { file: "src/pages/Settings.tsx", text: '<TabsTrigger value="appearance">Appearance</TabsTrigger>' },
      { file: "src/pages/Settings.tsx", text: "Dark Mode" },
    ],
  },

  // ── Organisation (admins) ────────────────────────────────────────────────────────────────────
  {
    id: "update-company-details",
    version: 1,
    title: "Update your company details and ABN",
    summary: "Change the company name, legal entity name and ABN printed on payslips.",
    keywords: ["company", "organisation", "business", "abn", "legal name", "details", "edit", "update", "payslip"],
    roles: ADMINS,
    modules: [],
    surface: "desktop",
    route: "/settings?tab=company",
    steps: [
      { text: OPEN_SETTINGS },
      { text: "Open the Company tab.", route: "/settings?tab=company" },
      { text: "Edit Company Name, Legal entity name and ABN (11 digits — it is checked against the ATO rule)." },
      { text: "Click Save." },
    ],
    checks: [
      { file: "src/pages/Settings.tsx", text: '<TabsTrigger value="company">Company</TabsTrigger>' },
      { file: "src/pages/Settings.tsx", text: "<Label>Company Name</Label>" },
      { file: "src/pages/Settings.tsx", text: "Legal entity name" },
      { file: "src/pages/Settings.tsx", text: '<Label htmlFor="abn">ABN</Label>' },
    ],
  },
  {
    id: "invite-team-member",
    version: 1,
    title: "Invite a team member",
    summary: "Give a colleague a login to your organisation.",
    keywords: ["invite", "team", "user", "colleague", "staff", "add user", "login", "access", "member"],
    roles: ADMINS,
    modules: [],
    surface: "desktop",
    route: "/settings?tab=team",
    steps: [
      { text: OPEN_SETTINGS },
      { text: "Open the Team tab.", route: "/settings?tab=team" },
      { text: "In Invite Team Member, type their email address and pick a role (company admin, manager, employee or viewer)." },
      { text: "Click Invite. They get an email to set up their login." },
    ],
    checks: [
      { file: "src/pages/Settings.tsx", text: '<TabsTrigger value="team">Team</TabsTrigger>' },
      { file: "src/pages/Settings.tsx", text: "Invite Team Member" },
      { file: "src/pages/Settings.tsx", text: 'placeholder="colleague@company.com"' },
    ],
  },
  {
    id: "enable-module",
    version: 1,
    title: "Switch on a module",
    summary: "Install an app (module) your plan includes so it appears in the sidebar.",
    keywords: ["module", "app", "install", "enable", "activate", "app store", "feature", "turn on"],
    roles: ADMINS,
    modules: [],
    surface: "desktop",
    route: "/app-store",
    steps: [
      { text: "In the left sidebar, open App Store.", route: "/app-store" },
      { text: "Find the module and click Install. Modules your plan doesn't include show an upgrade option instead." },
      { text: "The module appears in the sidebar. To remove it later, open the Installed tab and click Uninstall." },
    ],
    notes: ["Apps & modules shows what your plan includes and lets you change plan."],
    checks: [
      { file: "src/components/AppSidebar.tsx", text: 'label: "App Store"' },
      { file: "src/pages/AppStore.tsx", text: " Install</>" },
      { file: "src/pages/AppStore.tsx", text: " Uninstall</>" },
      { file: "src/pages/AppStore.tsx", text: '<TabsTrigger value="installed">Installed' },
    ],
  },

  // ── Clients & pricing (managers) ─────────────────────────────────────────────────────────────
  {
    id: "add-prices",
    version: 1,
    title: "Add prices (NDIS price guide items)",
    summary: "Add a support item and its prices so shifts and claims can be billed.",
    keywords: ["price", "prices", "pricing", "rate", "rates", "price guide", "support item", "line item", "ndis", "catalogue", "charge", "cost", "fee"],
    roles: MANAGERS,
    modules: ["client-management"],
    surface: "desktop",
    route: "/client-management?tab=pricing",
    steps: [
      { text: "In the left sidebar, open Client Management.", route: "/client-management" },
      { text: "In the selector at the top right of the page, make sure NDIS is chosen (with Aged Care chosen, the same tab shows the Support at Home price guide)." },
      { text: "In the page's own menu, expand Admin & Billing and click Price Guide.", route: "/client-management?tab=pricing" },
      { text: "Click Add Item." },
      { text: "Fill in Item Number and Item Name (both required), then Unit, National Price ($), Remote Price ($), Very Remote Price ($) and the Effective From / Effective To dates." },
      { text: "Click Add Item at the bottom of the form to save it." },
    ],
    notes: [
      "To load many items at once use Sync from NDIA (the official price list) or Upload CSV / XLSX.",
      "Aged care Home Care Package prices are uploaded under Admin & Billing → HCP Price Upload.",
    ],
    checks: [
      { file: "src/lib/modules.ts", text: 'name: "Client Management"' },
      { file: "src/pages/ClientManagement.tsx", text: 'title: "Admin & Billing"' },
      { file: "src/pages/ClientManagement.tsx", text: 'label: "Price Guide"' },
      { file: "src/pages/ClientManagement.tsx", text: 'label: "HCP Price Upload"' },
      { file: "src/components/client-management/NDISPriceGuide.tsx", text: " Add Item</Button>" },
      { file: "src/components/client-management/NDISPriceGuide.tsx", text: "<Label>Item Number *</Label>" },
      { file: "src/components/client-management/NDISPriceGuide.tsx", text: "<Label>National Price ($)</Label>" },
      { file: "src/components/client-management/NDISPriceGuide.tsx", text: "Sync from NDIA" },
      { file: "src/components/client-management/NDISPriceGuide.tsx", text: "Upload CSV / XLSX" },
    ],
  },
  {
    id: "create-client",
    version: 1,
    title: "Create a client",
    summary: "Add a new client (participant) record.",
    keywords: ["client", "participant", "new client", "add client", "create client", "customer", "person", "resident"],
    roles: MANAGERS,
    modules: ["client-management"],
    surface: "desktop",
    route: "/client-management?tab=clients&create=1",
    steps: [
      { text: "In the left sidebar, open Client Management.", route: "/client-management" },
      { text: "In the page's own menu, expand Clinical and click Clients.", route: "/client-management?tab=clients" },
      { text: "Click New Client." },
      { text: "Type the client's name (required) and add what you have: email, phone, address, NDIS number (9 digits, starts with 43) or My Aged Care ID, contacts and notes." },
      { text: "Click Create." },
    ],
    notes: ["To change a client later, click the pencil icon on their row, edit, then click Update."],
    checks: [
      { file: "src/pages/ClientManagement.tsx", text: 'title: "Clinical"' },
      { file: "src/pages/ClientManagement.tsx", text: '{ id: "clients", label: "Clients"' },
      { file: "src/components/client-management/ClientsTab.tsx", text: "New Client</Button>" },
      { file: "src/components/client-management/ClientsTab.tsx", text: 'placeholder="Name *"' },
      { file: "src/components/client-management/ClientsTab.tsx", text: 'placeholder="NDIS Number (9 digits, starts with 43)"' },
      { file: "src/components/client-management/ClientsTab.tsx", text: '"Update" : "Create"' },
    ],
  },
  {
    id: "create-shift",
    version: 2,
    title: "Roster a shift",
    summary: "Create a shift for a client and assign a worker, or leave it vacant to offer later.",
    keywords: ["shift", "roster", "rostering", "schedule", "calendar", "booking", "assign worker", "new shift", "create shift", "vacant shift", "allocate worker", "allocate carer"],
    roles: MANAGERS,
    modules: ["client-management"],
    surface: "desktop",
    route: "/client-management?tab=schedule",
    steps: [
      { text: "In the left sidebar, open Client Management.", route: "/client-management" },
      { text: "In the page's own menu, under Operations, click Schedule.", route: "/client-management?tab=schedule" },
      { text: "Click Add Shift, or the + in a worker's day on the calendar." },
      { text: "Choose the client and the worker (Select worker), or Vacant to offer it later; pick the support item to bill, then set the date, start and end time. Tick Sleepover shift or Broken shift if they apply." },
      { text: "Click Create Shift. If the roster check blocks the shift, the reasons are shown above the button." },
    ],
    notes: ["The Rostering page shows the same Schedule; its Roster a shift button opens Client Management."],
    checks: [
      { file: "src/pages/ClientManagement.tsx", text: '{ id: "schedule", label: "Schedule"' },
      { file: "src/components/schedule/ScheduleView.tsx", text: "Add Shift" },
      { file: "src/components/schedule/ShiftFormDialog.tsx", text: 'placeholder="Select worker"' },
      { file: "src/components/schedule/ShiftFormDialog.tsx", text: "Sleepover shift" },
      { file: "src/components/schedule/ShiftFormDialog.tsx", text: "Broken shift" },
      { file: "src/components/schedule/ShiftFormDialog.tsx", text: "Create Shift" },
      { file: "src/pages/Planning.tsx", text: "Roster a shift" },
    ],
  },
  {
    id: "cancel-shift",
    version: 1,
    title: "Cancel a shift",
    summary: "Cancel a rostered shift and record who cancelled it. The notice given is checked before you confirm.",
    keywords: ["cancel shift", "cancel", "cancellation", "cancelled", "client cancelled", "short notice", "called off", "shift cancelled"],
    roles: MANAGERS,
    modules: ["client-management"],
    surface: "desktop",
    route: "/client-management?tab=schedule",
    steps: [
      { text: "In the left sidebar, open Client Management.", route: "/client-management" },
      { text: "In the page's own menu, under Operations, click Schedule.", route: "/client-management?tab=schedule" },
      { text: "Click the shift on the calendar to open its details." },
      { text: "Click Cancel shift. Only scheduled and draft shifts can be cancelled this way." },
      { text: "Choose who cancelled it under Cancelled by, add a Reason if you like, check the notice summary, then click Confirm cancellation. Click Keep the shift to back out." },
    ],
    checks: [
      { file: "src/pages/ClientManagement.tsx", text: '{ id: "schedule", label: "Schedule"' },
      { file: "src/components/schedule/ShiftDetailSheet.tsx", text: "/>Cancel shift</Button>" },
      { file: "src/components/client-management/CancellationDialog.tsx", text: "<Label>Cancelled by</Label>" },
      { file: "src/components/client-management/CancellationDialog.tsx", text: "<Label>Reason</Label>" },
      { file: "src/components/client-management/CancellationDialog.tsx", text: "Confirm cancellation" },
      { file: "src/components/client-management/CancellationDialog.tsx", text: "Keep the shift</Button>" },
    ],
  },
  {
    id: "remove-client",
    version: 1,
    title: "Delete a client, or mark them inactive",
    summary: "Mark a client who has left as Inactive, or delete their record if you're a company admin.",
    keywords: ["delete client", "remove client", "archive client", "deactivate client", "inactive", "client left", "discharge", "delete", "remove"],
    roles: MANAGERS,
    modules: ["client-management"],
    surface: "desktop",
    route: "/client-management?tab=clients",
    lead: "Clients aren't permanently deleted: their records are always kept. Most of the time, set them to Inactive.",
    steps: [
      { text: "In the left sidebar, open Client Management.", route: "/client-management" },
      { text: "In the page's own menu, expand Clinical and click Clients.", route: "/client-management?tab=clients" },
      { text: "To mark a client as no longer active: click the pencil icon on their row, set Status to Inactive and click Update." },
      { text: "To delete them (company admins only): click the bin icon (Delete client) on their row, read the warning and click Delete client." },
    ],
    notes: [
      "Deleting removes the client from every roster, claim picker and portal. Their records are kept (a soft delete), but restoring them needs an administrator.",
      "Managers see the bin icon greyed out: deleting is reserved for the workspace owner or a company admin.",
    ],
    checks: [
      { file: "src/pages/ClientManagement.tsx", text: 'title: "Clinical"' },
      { file: "src/pages/ClientManagement.tsx", text: '{ id: "clients", label: "Clients"' },
      { file: "src/components/client-management/ClientsTab.tsx", text: 'className="text-sm font-medium">Status</label>' },
      { file: "src/components/client-management/ClientsTab.tsx", text: '<SelectItem value="inactive">Inactive</SelectItem>' },
      { file: "src/components/client-management/ClientsTab.tsx", text: '"Update" : "Create"' },
      { file: "src/components/client-management/ClientsTab.tsx", text: 'aria-label="Delete client"' },
      { file: "src/components/client-management/ClientsTab.tsx", text: 'confirmLabel="Delete client"' },
      { file: "src/components/client-management/ClientsTab.tsx", text: "Their records are kept (soft delete), but restoring them needs an administrator." },
      { file: "src/components/client-management/ClientsTab.tsx", text: "Client deletion is reserved for the workspace owner or company admin." },
    ],
  },

  // ── People (managers) ────────────────────────────────────────────────────────────────────────
  {
    id: "add-employee",
    version: 1,
    title: "Add an employee",
    summary: "Create a staff record for a worker.",
    keywords: ["employee", "worker", "staff", "carer", "support worker", "add employee", "new worker", "hr"],
    roles: MANAGERS,
    modules: ["hr"],
    surface: "desktop",
    route: "/hr",
    steps: [
      { text: "In the left sidebar, open Employees.", route: "/hr" },
      { text: "Click Add Employee." },
      { text: "Enter Full Name (required) and, if you have them, Email, Department, Position, Phone and Salary ($)." },
      { text: "Click Add." },
    ],
    notes: ["Adding an employee doesn't give them a login. To give them one, invite them from Settings → Team."],
    checks: [
      { file: "src/lib/modules.ts", text: 'name: "Employees"' },
      { file: "src/pages/HR.tsx", text: " Add Employee</Button>" },
      { file: "src/pages/HR.tsx", text: "Full Name *</Label>" },
      { file: "src/pages/HR.tsx", text: '{editing ? "Save" : "Add"}' },
    ],
  },
  {
    id: "approve-leave",
    version: 1,
    title: "Approve or reject a leave request",
    summary: "Decide on the leave your workers have requested.",
    keywords: ["leave", "approve leave", "reject leave", "leave request", "annual leave", "sick leave", "time off", "holiday request"],
    roles: MANAGERS,
    modules: ["hr"],
    surface: "desktop",
    route: "/hr",
    steps: [
      { text: "In the left sidebar, open Employees.", route: "/hr" },
      { text: "Open the Leave Requests tab." },
      { text: "On a pending request, click the green tick (Approve leave request) or the red cross (Reject leave request)." },
    ],
    notes: ["Only pending requests show the two buttons. The worker sees the new status straight away."],
    checks: [
      { file: "src/lib/modules.ts", text: 'name: "Employees"' },
      { file: "src/pages/HR.tsx", text: '<TabsTrigger value="leaves">Leave Requests</TabsTrigger>' },
      { file: "src/pages/HR.tsx", text: 'aria-label="Approve leave request"' },
      { file: "src/pages/HR.tsx", text: 'aria-label="Reject leave request"' },
    ],
  },
  {
    id: "approve-timesheets",
    version: 1,
    title: "Approve or reject timesheets",
    summary: "Review submitted timesheets before the pay run.",
    keywords: ["timesheet", "timesheets", "approve", "reject", "hours", "pay run", "payroll"],
    roles: MANAGERS,
    modules: [],
    surface: "desktop",
    route: "/admin/timesheet-approvals",
    steps: [
      { text: "In the left sidebar, open Timesheet Approvals.", route: "/admin/timesheet-approvals" },
      { text: "Check each timesheet and click Approve — it is then ready for the next pay run." },
      { text: "To send one back, click Reject, write a note for the worker and click Reject again." },
    ],
    checks: [
      { file: "src/components/AppSidebar.tsx", text: 'label: "Timesheet Approvals"' },
      { file: "src/pages/TimesheetApprovals.tsx", text: ">Approve</Button>" },
      { file: "src/pages/TimesheetApprovals.tsx", text: ">Reject</Button>" },
    ],
  },
  {
    id: "create-job-position",
    version: 2,
    title: "Create a job position",
    summary: "Add a role you're hiring for and track applicants against it.",
    keywords: ["job", "position", "vacancy", "hiring", "recruit", "recruitment", "careers", "advert", "applicant"],
    roles: MANAGERS,
    modules: ["recruitment"],
    surface: "desktop",
    route: "/recruitment",
    steps: [
      { text: "In the left sidebar, open Recruitment.", route: "/recruitment" },
      { text: "Click New Position." },
      { text: "Fill in Title, Department, Location, Employment type, Description and Requirements." },
      { text: "Turn on Published to list it on your public careers page (a published position needs a Description), or leave it off to keep a draft." },
      { text: "Click Create. The position appears on the Positions tab." },
      { text: "To record someone who applied, click Add Applicant and choose the position." },
    ],
    checks: [
      { file: "src/pages/Recruitment.tsx", text: " New Position</Button>" },
      { file: "src/pages/Recruitment.tsx", text: ">Requirements</Label>" },
      { file: "src/pages/Recruitment.tsx", text: "/> Published</label>" },
      { file: "src/pages/Recruitment.tsx", text: 'value="positions">Positions' },
      { file: "src/pages/Recruitment.tsx", text: " Add Applicant</Button>" },
    ],
  },
  {
    id: "log-helpdesk-request",
    version: 1,
    title: "Log a support request on someone's behalf",
    summary: "Record a request that came in by phone, email or in person in the Helpdesk.",
    keywords: ["helpdesk", "support", "ticket", "request", "issue", "complaint", "log", "phone call"],
    roles: MANAGERS,
    modules: ["helpdesk"],
    surface: "desktop",
    route: "/helpdesk",
    steps: [
      { text: "In the left sidebar, open Helpdesk.", route: "/helpdesk" },
      { text: "Click + Log a request." },
      { text: "Under Who is it for? choose who raised it, under How did it come in? choose Phone, Email or In person, then use Find the person." },
      { text: "Type a Subject and the Details, then click Log request." },
    ],
    checks: [
      { file: "src/pages/Helpdesk.tsx", text: "+ Log a request" },
      { file: "src/pages/Helpdesk.tsx", text: "Who is it for?" },
      { file: "src/pages/Helpdesk.tsx", text: "How did it come in?" },
      { file: "src/pages/Helpdesk.tsx", text: '"Log request"' },
    ],
  },

  // ── Worker phone app (/m) ────────────────────────────────────────────────────────────────────
  {
    id: "mobile-change-bank",
    version: 1,
    title: "Change your bank or super details",
    summary: "Send new bank account or super fund details for approval.",
    keywords: ["bank", "account", "bsb", "super", "superannuation", "fund", "pay", "details", "update", "change"],
    roles: ["employee"],
    modules: [],
    surface: "mobile",
    route: "/m/profile?sec=bank",
    steps: [
      { text: "Tap Profile at the bottom of the screen.", route: "/m/profile" },
      { text: "Tap Bank & super.", route: "/m/profile?sec=bank" },
      { text: "Tap Change bank (or Change super), fill in the details and tap Send bank details (or Send super details)." },
    ],
    notes: ["Changes go to your manager for approval and take effect from the next pay run."],
    checks: [
      { file: "src/components/mobile/MobileLayout.tsx", text: 'label="Profile"' },
      { file: "src/pages/mobile/Profile.tsx", text: '"Bank & super"' },
      { file: "src/pages/mobile/Profile.tsx", text: '"Change bank"' },
      { file: "src/components/mobile/BankSuperForms.tsx", text: '"Send bank details"' },
      { file: "src/components/mobile/BankSuperForms.tsx", text: '"Send super details"' },
    ],
  },
  {
    id: "mobile-upload-qualification",
    version: 1,
    title: "Upload a renewed qualification",
    summary: "Send a renewed certificate or check (first aid, police check…) from your phone.",
    keywords: ["qualification", "certificate", "renewal", "upload", "document", "first aid", "police check", "expiry", "compliance"],
    roles: ["employee"],
    modules: [],
    surface: "mobile",
    route: "/m/profile?sec=quals",
    steps: [
      { text: "Tap Profile at the bottom of the screen.", route: "/m/profile" },
      { text: "Tap Qualifications.", route: "/m/profile?sec=quals" },
      { text: "Tap Upload. If you have several qualifications, pick which document it is." },
      { text: "Choose the PDF or photo (up to 10 MB). Your manager checks the details." },
    ],
    checks: [
      { file: "src/pages/mobile/Profile.tsx", text: '"Qualifications"' },
      { file: "src/pages/mobile/Profile.tsx", text: "}Upload" },
      { file: "src/pages/mobile/Profile.tsx", text: "Which document is this?" },
    ],
  },
  {
    id: "mobile-request-leave",
    version: 1,
    title: "Request leave",
    summary: "Ask for annual, personal or other leave from the worker app.",
    keywords: ["leave", "holiday", "annual leave", "sick", "personal leave", "time off", "day off", "request"],
    roles: ["employee"],
    modules: [],
    surface: "mobile",
    route: "/m/work?tab=leave",
    steps: [
      { text: "Tap Work at the bottom of the screen.", route: "/m/work" },
      { text: "Choose the Leave tab.", route: "/m/work?tab=leave" },
      { text: "Tap + Request, choose the Type and pick the From and To dates." },
      { text: "Tap Submit request." },
    ],
    checks: [
      { file: "src/components/mobile/MobileLayout.tsx", text: 'label="Work"' },
      { file: "src/pages/mobile/Work.tsx", text: '["leave", "Leave"]' },
      { file: "src/pages/mobile/work/Leave.tsx", text: 'openLabel="+ Request"' },
      { file: "src/pages/mobile/work/Leave.tsx", text: "Submit request" },
    ],
  },
  {
    id: "mobile-expense-claim",
    version: 1,
    title: "Claim an expense",
    summary: "Claim back money you spent while working.",
    keywords: ["expense", "claim", "reimbursement", "receipt", "parking", "money back", "spent"],
    roles: ["employee"],
    modules: [],
    surface: "mobile",
    route: "/m/work?tab=expenses",
    steps: [
      { text: "Tap Work at the bottom of the screen.", route: "/m/work" },
      { text: "Choose the Expenses tab.", route: "/m/work?tab=expenses" },
      { text: "Tap + Claim, choose a Category, enter the Amount ($) and a Note." },
      { text: "Tap Submit claim. A receipt is required before it can be approved." },
    ],
    checks: [
      { file: "src/pages/mobile/Work.tsx", text: '["expenses", "Expenses"]' },
      { file: "src/pages/mobile/work/Expenses.tsx", text: 'openLabel="+ Claim"' },
      { file: "src/pages/mobile/work/Expenses.tsx", text: "Submit claim" },
      { file: "src/pages/mobile/work/Expenses.tsx", text: "receipt required" },
    ],
  },
  {
    id: "mobile-fingerprint",
    version: 1,
    title: "Unlock the app with your fingerprint",
    summary: "Use fingerprint or face unlock instead of typing your PIN.",
    keywords: ["fingerprint", "biometric", "face", "unlock", "pin", "security", "login"],
    roles: ["employee"],
    modules: [],
    surface: "mobile",
    route: "/m/profile",
    steps: [
      { text: "Tap Profile at the bottom of the screen.", route: "/m/profile" },
      { text: "Scroll to Security and tap the button next to Fingerprint unlock so it shows On." },
      { text: "Follow your phone's prompt to confirm." },
    ],
    notes: ["If it says Not available on this phone, your phone has no fingerprint or face unlock set up."],
    checks: [
      { file: "src/pages/mobile/Profile.tsx", text: "Fingerprint unlock" },
      { file: "src/pages/mobile/Profile.tsx", text: "Not available on this phone" },
    ],
  },
  {
    id: "mobile-my-details",
    version: 1,
    title: "Check or correct your details (worker app)",
    summary: "See the name, phone, email and address on your employee file.",
    keywords: ["details", "profile", "name", "phone", "address", "email", "update", "edit", "change"],
    roles: ["employee"],
    modules: [],
    surface: "mobile",
    route: "/m/profile?sec=details",
    steps: [
      { text: "Tap Profile at the bottom of the screen.", route: "/m/profile" },
      { text: "Tap My details to see what's on your employee file.", route: "/m/profile?sec=details" },
      { text: "These details can't be edited in the app. To change your legal name or verified details, contact People & Culture (your manager)." },
    ],
    checks: [
      { file: "src/pages/mobile/Profile.tsx", text: '"My details"' },
      { file: "src/pages/mobile/Profile.tsx", text: "To change legal name or bank-verified details, contact People & Culture." },
    ],
  },
];
