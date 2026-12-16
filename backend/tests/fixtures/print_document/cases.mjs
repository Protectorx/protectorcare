// Cases for the print-document golden file, in the shape the Rust renderer receives (what its SQL returns).
// Timestamps are ISO instants here; the generator turns each `x_at` into `x_at_local` for Rust and gives the
// raw instant to the TypeScript builder (which formats it itself, in the process's zone: Australia/Sydney).

const HOSTILE = `<script>alert("x")</script> & 'quotes' "double" O'Brien ü 🙂`;
const BRAND_VERIFIED = { name: "Acme", logo_url: " https://cdn.example.test/logo.png ", verified: true, show_logo: true };
const BRAND_UNVERIFIED = { name: "Acme", logo_url: "https://cdn.example.test/logo.png", verified: false, show_logo: false };
const BRAND_BAD_URL = { logo_url: "https://cdn.example.test/a b.png", show_logo: true };
const BRAND_HTTP = { logo_url: "http://cdn.example.test/logo.png", show_logo: true };
const BRAND_QUOTE = { logo_url: 'https://cdn.example.test/x"onerror="alert(1)', show_logo: true };

export const cases = [
  {
    name: "invoice, full",
    type: "invoice",
    tenant_name: "Sunrise Care Pty Ltd",
    branding: BRAND_VERIFIED,
    doc: {
      invoice_number: "INV-0042", status: "paid", issued_date: "2026-12-01", due_date: "2026-12-15",
      funding_source: "ndis", subtotal: 1234.5, tax_amount: 0.125, total: 1234.625, notes: "Thanks — paid by EFT.",
      partners: { name: "Plan Partners", email: "accounts@planpartners.test", phone: "02 9999 0000", city: "Parramatta", state: "NSW" },
      items: [
        { description: "Core supports — weekday", quantity: 2.5, unit_price: 67.56, subtotal: 168.9 },
        { description: "Travel", quantity: 1, unit_price: 1.005, subtotal: 1.005 },
        { description: null, quantity: null, unit_price: null, subtotal: null },
        { description: "Credit", quantity: -1, unit_price: 12.345, subtotal: -12.345 },
      ],
    },
  },
  {
    name: "invoice, empty and hostile",
    type: "invoice",
    tenant_name: HOSTILE,
    branding: BRAND_QUOTE,
    doc: {
      invoice_number: HOSTILE, status: "overdue", issued_date: null, due_date: null, funding_source: null,
      subtotal: 0, tax_amount: null, total: 0, notes: HOSTILE, partners: { name: HOSTILE, email: null, phone: null, city: null, state: "VIC" },
      items: [],
    },
  },
  {
    name: "invoice, no partner, sent, no number",
    type: "invoice",
    tenant_name: "Sunrise Care",
    branding: null,
    doc: {
      invoice_number: null, status: "sent", issued_date: "2026-01-05", due_date: "2026-02-04", funding_source: "home_care_package",
      subtotal: 100, tax_amount: 10, total: 110, notes: "", partners: null,
      items: [{ description: "Item", quantity: 3, unit_price: 33.333, subtotal: 99.999 }],
    },
  },
  {
    name: "invoice, draft, auditor watermark",
    type: "invoice",
    tenant_name: "Sunrise Care",
    branding: BRAND_UNVERIFIED,
    doc: {
      invoice_number: "INV-7", status: "draft", issued_date: "2026-03-01", due_date: null, funding_source: "private",
      subtotal: 50, tax_amount: 5, total: 55, notes: null, partners: { name: "Jo", email: "jo@example.test", phone: null, city: "Hobart", state: null },
      items: [{ description: "Thing", quantity: 1, unit_price: 50, subtotal: 50 }],
    },
    watermark: {
      lines: [
        "CONFIDENTIAL — TIER 1 AUDITOR EXPORT (READ-ONLY)",
        "Exported by: Avery <Auditor> <avery@audit.example.test>",
        "Organisation audited: Sunrise & Co",
        "Exported at: 2026-12-17T13:30:00.000Z",
        "Export reference: 11111111-2222-4333-8444-555555555555 (recorded in the audit log)",
      ],
      tag: "Avery <Auditor>\nSunrise & Co\n2026-12-17T13:30:00.000Z",
    },
  },
  {
    name: "care plan, full",
    type: "care_plan",
    tenant_name: "Sunrise Care",
    branding: BRAND_VERIFIED,
    numbers: { ndis_number: "430123456", aged_care_number: null },
    doc: {
      client_id: "c0000000-0000-4000-8000-000000000001", plan_type: "ndis", status: "active",
      plan_start_date: "2026-07-01", plan_end_date: "2027-06-30", total_budget: 85000.5, plan_manager: "Plan Partners",
      clients: { name: "Sam Participant", date_of_birth: "1990-02-03", segment: "ndis", address: "1 Main St", city: null, state: "NSW", phone: "0400 000 000", email: "sam@example.test" },
      care_plan_goals: [
        { goal_text: "Cook a meal each week", category: "daily_living", status: "active", target_date: "2027-01-01" },
        { goal_text: HOSTILE, category: null, status: null, target_date: null },
      ],
      care_plan_supports: [
        { support_category: "Core", item_code: "01_011_0107_1_1", description: "Assistance with self-care", allocated_amount: 50000.25, allocated_hours: 120.5 },
        { support_category: "Capacity Building", item_code: null, description: null, allocated_amount: "1000.10", allocated_hours: null },
        { support_category: null, item_code: null, description: null, allocated_amount: null, allocated_hours: 0 },
      ],
    },
  },
  {
    name: "care plan, masked number, no client, empty lists",
    type: "care_plan",
    tenant_name: "Sunrise Care",
    branding: BRAND_BAD_URL,
    numbers: { ndis_number: "•••• 456", aged_care_number: null },
    doc: {
      client_id: "c0000000-0000-4000-8000-000000000002", plan_type: null, status: "draft",
      plan_start_date: "2026-07-01", plan_end_date: "2027-06-30", total_budget: 0, plan_manager: null,
      clients: null, care_plan_goals: [], care_plan_supports: [],
    },
  },
  {
    name: "incident, critical",
    type: "incident_report",
    tenant_name: "Sunrise Care",
    branding: BRAND_HTTP,
    numbers: { ndis_number: "430999888", aged_care_number: null },
    doc: {
      client_id: "c0000000-0000-4000-8000-000000000003", incident_type: "medication_error", severity: "critical", status: "open",
      reported_at: "2026-12-17T13:45:10.123+00:00",
      description: HOSTILE, immediate_action_taken: null, resolution_notes: "Reviewed\nwith family",
      clients: { name: "Pat O'Neil", date_of_birth: "1950-12-31" },
    },
  },
  {
    name: "incident, low, resolved, no time, no client",
    type: "incident_report",
    tenant_name: "Sunrise Care",
    branding: null,
    numbers: { ndis_number: null, aged_care_number: null },
    doc: {
      client_id: "c0000000-0000-4000-8000-000000000004", incident_type: null, severity: null, status: "resolved",
      reported_at: null, description: null, immediate_action_taken: "Called GP", resolution_notes: null,
      clients: null,
    },
  },
  {
    name: "incident, medium, investigating",
    type: "incident_report",
    tenant_name: "Sunrise Care",
    branding: null,
    numbers: { ndis_number: "•••• 888", aged_care_number: null },
    doc: {
      client_id: "c0000000-0000-4000-8000-000000000005", incident_type: "fall", severity: "medium", status: "investigating",
      reported_at: "2026-06-30T14:00:00+00:00", description: "Slipped", immediate_action_taken: "First aid", resolution_notes: "",
      clients: { name: "Lee", date_of_birth: null },
    },
  },
  {
    // a decrypted number is text someone typed in
    name: "incident, high, hostile number",
    type: "incident_report",
    tenant_name: "Sunrise Care",
    branding: null,
    numbers: { ndis_number: HOSTILE, aged_care_number: null },
    doc: {
      client_id: "c0000000-0000-4000-8000-000000000009", incident_type: "fall", severity: "high", status: "open",
      reported_at: "2026-12-17T16:30:00+00:00", description: "Slipped in the kitchen", immediate_action_taken: null,
      resolution_notes: null, clients: { name: "Sam Participant", date_of_birth: "1990-02-03" },
    },
  },
  {
    name: "shift report, completed, attendance, note",
    type: "shift_report",
    tenant_name: "Sunrise Care",
    branding: BRAND_VERIFIED,
    numbers: { ndis_number: "430111222", aged_care_number: null },
    doc: {
      client_id: "c0000000-0000-4000-8000-000000000006", title: "Morning support", shift_date: "2026-12-17",
      start_time: "09:00:00", end_time: "13:30:00", status: "completed", segment: "ndis", unit_price: 67.56,
      clients: { name: "Sam Participant" },
      employees: { full_name: "Wendy Worker", position: "Support Worker", schads_level: 2 },
      steps: [
        { step_number: 1, step_name: "Check in", completed: true, completed_at: "2026-12-16T22:01:02+00:00" },
        { step_number: 2, step_name: HOSTILE, completed: false, completed_at: null },
        { step_number: 3, step_name: "Check out", completed: true, completed_at: "2026-12-17T13:59:59.999+00:00" },
      ],
      attendance: { check_in: "2026-12-16T22:00:00+00:00", check_out: "2026-12-17T14:00:00+00:00", worked_hours: 4.5, is_within_geofence: true },
      note: { content: "Went for a walk. " + HOSTILE },
    },
  },
  {
    name: "shift report, scheduled, unassigned, nothing recorded",
    type: "shift_report",
    tenant_name: "Sunrise Care",
    branding: null,
    numbers: { ndis_number: null, aged_care_number: null },
    doc: {
      client_id: "c0000000-0000-4000-8000-000000000007", title: null, shift_date: "2026-12-18",
      start_time: "22:00:00", end_time: "06:00:00", status: "scheduled", segment: "aged_care", unit_price: 0,
      clients: null, employees: null, steps: [], attendance: null, note: null,
    },
  },
  {
    name: "shift report, in progress, outside geofence, no check-out",
    type: "shift_report",
    tenant_name: "Sunrise Care",
    branding: null,
    numbers: { ndis_number: "•••• 222", aged_care_number: null },
    doc: {
      client_id: "c0000000-0000-4000-8000-000000000008", title: "Evening", shift_date: "2026-04-04",
      start_time: "17:00:00", end_time: "23:00:00", status: "in_progress", segment: null, unit_price: null,
      clients: { name: "Lee" }, employees: { full_name: "Wendy Worker", position: null, schads_level: null },
      steps: [{ step_number: 1, step_name: "Arrive", completed: true, completed_at: "2026-04-04T15:30:00+00:00" }],
      attendance: { check_in: "2026-04-04T15:59:00+00:00", check_out: null, worked_hours: null, is_within_geofence: false },
      note: { content: null },
    },
  },
  {
    name: "client profile, full",
    type: "client_profile",
    tenant_name: "Sunrise Care",
    branding: BRAND_VERIFIED,
    numbers: { ndis_number: "430123456", aged_care_number: "AC12345678" },
    doc: {
      name: "Sam Participant", date_of_birth: "1990-02-03", status: "active", segment: "ndis",
      email: "sam@example.test", phone: "0400 000 000", address: "1 Main St", city: "Sydney", state: "NSW", zip_code: "2000",
      primary_disability: "Autism", support_level: "high",
      client_contacts: [
        { name: "Alex Parent", relationship: "Mother", phone: "0411 111 111", email: "alex@example.test", is_emergency: true },
        { name: HOSTILE, relationship: null, phone: null, email: null, is_emergency: false },
      ],
      care_plans: [
        { plan_type: "ndis", status: "active", plan_start_date: "2026-07-01", plan_end_date: "2027-06-30", total_budget: 85000.5 },
        { plan_type: null, status: null, plan_start_date: null, plan_end_date: null, total_budget: null },
      ],
    },
  },
  {
    name: "client profile, pending, masked, empty",
    type: "client_profile",
    tenant_name: "Sunrise Care",
    branding: null,
    numbers: { ndis_number: "•••• 456", aged_care_number: "•••• 678" },
    doc: {
      name: HOSTILE, date_of_birth: null, status: "pending", segment: null,
      email: null, phone: null, address: null, city: null, state: null, zip_code: null,
      primary_disability: null, support_level: null, client_contacts: [], care_plans: [],
    },
  },
  {
    name: "client profile, hostile numbers",
    type: "client_profile",
    tenant_name: "Sunrise Care",
    branding: null,
    numbers: { ndis_number: HOSTILE, aged_care_number: HOSTILE },
    doc: {
      name: "Sam Participant", date_of_birth: "1990-02-03", status: "active", segment: "aged_care",
      email: null, phone: null, address: null, city: null, state: null, zip_code: null,
      primary_disability: null, support_level: null, client_contacts: [], care_plans: [],
    },
  },
  {
    name: "client profile, inactive",
    type: "client_profile",
    tenant_name: "Sunrise Care",
    branding: null,
    numbers: { ndis_number: null, aged_care_number: null },
    doc: {
      name: "Lee", date_of_birth: "1940-01-01", status: "inactive", segment: "aged_care",
      email: null, phone: null, address: null, city: "Perth", state: "WA", zip_code: null,
      primary_disability: null, support_level: null, client_contacts: [], care_plans: [],
    },
    watermark: {
      lines: ["CONFIDENTIAL — TIER 1 AUDITOR EXPORT (READ-ONLY)", "Exported by: Auditor", "Organisation audited: Sunrise Care",
        "Exported at: 2026-12-17T13:30:00.000Z", "Export reference: x (recorded in the audit log)"],
      tag: "Auditor\nSunrise Care\n2026-12-17T13:30:00.000Z",
    },
  },
];

// Instants and zones whose en-AU rendering the database must reproduce (toLocaleString / toLocaleDateString).
export const instants = [
  "2026-12-17T03:04:05+00:00",
  "2026-12-17T12:59:59.999+00:00",
  "2026-12-17T13:00:00+00:00",
  "2026-12-17T13:59:59+00:00",
  "2026-12-17T14:00:00+00:00",
  "2026-12-17T15:30:00+00:00",
  "2026-12-31T13:00:00+00:00",
  "2026-01-01T00:00:00+00:00",
  "2026-04-04T15:59:59+00:00",
  "2026-04-04T16:00:00+00:00",
  "2026-10-03T15:59:59+00:00",
  "2026-10-03T16:00:00+00:00",
  "2026-06-30T11:45:00+00:00",
  "2026-06-30T23:59:00+00:00",
  "2026-02-28T13:00:00+00:00",
  "2028-02-28T13:00:00+00:00",
];
export const zones = ["Australia/Sydney", "Australia/Melbourne", "Australia/Brisbane", "Australia/Adelaide", "Australia/Darwin", "Australia/Perth", "Australia/Hobart", "Australia/Lord_Howe", "UTC"];
