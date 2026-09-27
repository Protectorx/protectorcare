// Fixture data for the LOCAL dev_bypass preview only (no signed-in tenant, no backend).
//
// Audit 2026-09: `?demo=true` used to swap a signed-in production tenant's real invoices, payments
// and employees for these fixtures with no banner. Fixtures are now impossible in a production
// build and `?demo=true` is ignored everywhere — a real tenant always sees its real data.

export function isDemoParams(search: string, isProd: boolean): boolean {
  if (isProd) return false; // NEVER show fixtures in a production build
  return new URLSearchParams(search).get("dev_bypass") === "true";
}

export function isDemo(): boolean {
  if (typeof window === "undefined") return false;
  return isDemoParams(window.location.search, import.meta.env.PROD);
}

// ── NDIS Demo Participants ──
export const DEMO_PARTICIPANTS = [
  { id: "p1", name: "Sarah Mitchell", ndis_number: "431 234 567", plan_type: "NDIS", segment: "Core", status: "active", primary_disability: "Autism Spectrum Disorder", age: 24 },
  { id: "p2", name: "James Cooper", ndis_number: "431 345 678", plan_type: "NDIS", segment: "Core", status: "active", primary_disability: "Intellectual Disability", age: 31 },
  { id: "p3", name: "Maria Santos", ndis_number: "431 456 789", plan_type: "HCP", segment: "Level 4", status: "active", primary_disability: "Dementia", age: 78 },
  { id: "p4", name: "David Chen", ndis_number: "431 567 890", plan_type: "NDIS", segment: "Capacity Building", status: "active", primary_disability: "Cerebral Palsy", age: 19 },
  { id: "p5", name: "Emma Williams", ndis_number: "431 678 901", plan_type: "NDIS", segment: "Core", status: "active", primary_disability: "Psychosocial Disability", age: 42 },
  { id: "p6", name: "Thomas Brown", ndis_number: "431 789 012", plan_type: "HCP", segment: "Level 3", status: "active", primary_disability: "Mobility Impairment", age: 82 },
  { id: "p7", name: "Aisha Patel", ndis_number: "431 890 123", plan_type: "NDIS", segment: "Core", status: "active", primary_disability: "Down Syndrome", age: 27 },
  { id: "p8", name: "Liam O'Connor", ndis_number: "431 901 234", plan_type: "NDIS", segment: "Core", status: "active", primary_disability: "Acquired Brain Injury", age: 35 },
  { id: "p9", name: "Sophie Taylor", ndis_number: "431 012 345", plan_type: "NDIS", segment: "Capacity Building", status: "active", primary_disability: "Vision Impairment", age: 55 },
  { id: "p10", name: "Ryan Nguyen", ndis_number: "431 123 456", plan_type: "HCP", segment: "Level 2", status: "active", primary_disability: "Chronic Pain", age: 67 },
];

// ── Demo Agents (running state) ──
export const DEMO_AGENTS = [
  { id: "ag1", name: "Compliance Agent", type: "compliance", status: "active", is_paused: false, error_rate: 0, decisions_count: 47, last_run: new Date(Date.now() - 180000).toISOString() },
  { id: "ag2", name: "Billing Agent", type: "billing", status: "active", is_paused: false, error_rate: 0, decisions_count: 112, last_run: new Date(Date.now() - 300000).toISOString() },
  { id: "ag3", name: "Support Agent", type: "support", status: "active", is_paused: false, error_rate: 0, decisions_count: 28, last_run: new Date(Date.now() - 600000).toISOString() },
  { id: "ag4", name: "Sales Agent", type: "sales", status: "active", is_paused: false, error_rate: 0, decisions_count: 15, last_run: new Date(Date.now() - 900000).toISOString() },
  { id: "ag5", name: "Buyer Agent", type: "buyer", status: "active", is_paused: false, error_rate: 0, decisions_count: 9, last_run: new Date(Date.now() - 1200000).toISOString() },
];

// ── Demo Agent Actions (timeline) ──
export const DEMO_AGENT_ACTIONS = [
  { id: "aa1", agent_id: "ag1", action_type: "compliance_check", entity_type: "shift", status: "completed", payload: { reason: "Flagged missing arrival photo for shift #1842", priority: "high" }, created_at: new Date(Date.now() - 180000).toISOString() },
  { id: "aa2", agent_id: "ag2", action_type: "invoice_generation", entity_type: "invoice", status: "completed", payload: { reason: "Auto-generated invoice INV-2026-047 for Sarah M. ($485.60)", priority: "medium" }, created_at: new Date(Date.now() - 600000).toISOString() },
  { id: "aa3", agent_id: "ag1", action_type: "document_expiry_alert", entity_type: "document", status: "completed", payload: { reason: "Worker cert expiring in 5 days — notified manager", priority: "high" }, created_at: new Date(Date.now() - 1800000).toISOString() },
  { id: "aa4", agent_id: "ag3", action_type: "ticket_triage", entity_type: "ticket", status: "completed", payload: { reason: "Auto-triaged support ticket #89 — assigned to Team Lead", priority: "medium" }, created_at: new Date(Date.now() - 3600000).toISOString() },
  { id: "aa5", agent_id: "ag2", action_type: "payment_reconciliation", entity_type: "payment", status: "completed", payload: { reason: "Matched payment $1,245.00 to invoice INV-2026-041", priority: "low" }, created_at: new Date(Date.now() - 5400000).toISOString() },
  { id: "aa6", agent_id: "ag1", action_type: "incident_flag", entity_type: "incident", status: "completed", payload: { reason: "Flagged incident — non-compliant shift notes for James C.", priority: "critical" }, created_at: new Date(Date.now() - 7200000).toISOString() },
  { id: "aa7", agent_id: "ag2", action_type: "claim_submission", entity_type: "claim", status: "completed", payload: { reason: "Submitted NDIS claim batch — 12 line items, $6,840.00", priority: "medium" }, created_at: new Date(Date.now() - 10800000).toISOString() },
  { id: "aa8", agent_id: "ag1", action_type: "compliance_check", entity_type: "worker", status: "completed", payload: { reason: "Verified all worker docs current for Aisha P.", priority: "low" }, created_at: new Date(Date.now() - 14400000).toISOString() },
];

// ── Demo Billing History ──
export const DEMO_BILLING = {
  current_usage: 42.80,
  monthly_limit: 100.00,
  usage_percent: 42.8,
  plan: "growth",
  status: "active",
  allowed: true,
};

export const DEMO_USAGE_SUMMARY = [
  { agent_id: "ag1", total_cost: 18.40, action_count: 47 },
  { agent_id: "ag2", total_cost: 16.80, action_count: 112 },
  { agent_id: "ag3", total_cost: 4.20, action_count: 28 },
  { agent_id: "ag4", total_cost: 2.40, action_count: 15 },
  { agent_id: "ag5", total_cost: 1.00, action_count: 9 },
];

// ── Demo "Time Saved" metrics ──
export const DEMO_TIME_SAVED = {
  this_week: {
    shifts_auto_processed: 42,
    invoices_auto_generated: 18,
    compliance_checks_auto: 67,
    claims_auto_submitted: 12,
    total_tasks: 139,
    avg_minutes_per_task: 8,
    hours_saved: 18.5,
  },
  this_month: {
    total_tasks: 582,
    hours_saved: 77.6,
  },
};

// ── Demo "Risks Prevented" metrics ──
export const DEMO_RISKS_PREVENTED = {
  this_week: {
    missing_docs_caught: 5,
    expired_certs_flagged: 2,
    incidents_auto_flagged: 3,
    sla_breaches_prevented: 4,
    non_compliant_shifts_caught: 3,
    total: 17,
  },
  this_month: {
    total: 68,
  },
};

// ── Demo Shift Timeline ──
export const DEMO_SHIFT_TIMELINE = [
  { id: "st1", participant: "Sarah Mitchell", worker: "Alice Johnson", service: "Community Access", start: "10:00am", end: "1:00pm", status: "completed", notes_submitted: true, sla_met: true, created_at: new Date(Date.now() - 3600000).toISOString() },
  { id: "st2", participant: "James Cooper", worker: "Bob Martinez", service: "Daily Activities", start: "9:00am", end: "12:00pm", status: "completed", notes_submitted: true, sla_met: true, created_at: new Date(Date.now() - 7200000).toISOString() },
  { id: "st3", participant: "David Chen", worker: "Carol Williams", service: "Capacity Building", start: "2:00pm", end: "5:00pm", status: "in_progress", notes_submitted: false, sla_met: true, created_at: new Date(Date.now() - 1800000).toISOString() },
  { id: "st4", participant: "Emma Williams", worker: "Frank Taylor", service: "Support Coordination", start: "11:00am", end: "1:00pm", status: "completed", notes_submitted: true, sla_met: false, created_at: new Date(Date.now() - 10800000).toISOString() },
  { id: "st5", participant: "Aisha Patel", worker: "Grace Kim", service: "Community Access", start: "8:00am", end: "11:00am", status: "completed", notes_submitted: true, sla_met: true, created_at: new Date(Date.now() - 14400000).toISOString() },
];

// ── Legacy demo data (kept for backward compatibility) ──

export const DEMO_DEALS = [
  { id: "d1", title: "Enterprise SaaS Deal", value: 85000, probability: 75, stage: "negotiation", partner_id: null, partners: { name: "Sarah Chen", company: "TechCorp" } },
  { id: "d2", title: "Website Redesign", value: 32000, probability: 90, stage: "proposal", partner_id: null, partners: { name: "James Wilson", company: "MediaFlow" } },
  { id: "d3", title: "Cloud Migration", value: 120000, probability: 40, stage: "qualified", partner_id: null, partners: { name: "Priya Patel", company: "FinServ Global" } },
  { id: "d4", title: "API Integration", value: 18000, probability: 95, stage: "won", partner_id: null, partners: { name: "Marcus Brown", company: "DataBridge" } },
  { id: "d5", title: "Mobile App Development", value: 65000, probability: 60, stage: "new", partner_id: null, partners: { name: "Elena Rodriguez", company: "HealthFirst" } },
  { id: "d6", title: "Data Analytics Platform", value: 45000, probability: 50, stage: "qualified", partner_id: null, partners: { name: "Tom Nguyen", company: "InsightCo" } },
  { id: "d7", title: "Security Audit", value: 28000, probability: 80, stage: "proposal", partner_id: null, partners: { name: "Lisa Park", company: "SecureNet" } },
  { id: "d8", title: "ERP Implementation", value: 150000, probability: 30, stage: "new", partner_id: null, partners: { name: "David Kim", company: "MegaCorp" } },
];

export const DEMO_STATS = {
  pipeline_value: 543000,
  revenue: 187500,
  order_count: 42,
  inventory_value: 156800,
  project_count: 8,
  active_projects: 5,
  task_count: 64,
  completed_tasks: 38,
  employee_count: 24,
  invoice_count: 31,
  overdue_invoices: 3,
  pipeline_by_stage: { new: 215000, qualified: 165000, proposal: 60000, negotiation: 85000, won: 18000 },
  tasks_by_priority: { low: 12, medium: 28, high: 18, urgent: 6 },
  invoices_by_status: { paid: 187500, sent: 45000, overdue: 12800, draft: 8200 },
  categories_by_value: { Electronics: 62000, Software: 48000, Services: 28000, Hardware: 18800 },
};

export const DEMO_CONTACTS = [
  { id: "c1", name: "Sarah Chen", email: "sarah@techcorp.com", phone: "+1 (555) 100-2001", company: "TechCorp", partner_type: "customer", created_at: "2026-02-15T10:00:00Z" },
  { id: "c2", name: "James Wilson", email: "james@mediaflow.io", phone: "+1 (555) 100-2002", company: "MediaFlow", partner_type: "customer", created_at: "2026-02-10T10:00:00Z" },
  { id: "c3", name: "Priya Patel", email: "priya@finserv.com", phone: "+1 (555) 100-2003", company: "FinServ Global", partner_type: "both", created_at: "2026-01-20T10:00:00Z" },
  { id: "c4", name: "Marcus Brown", email: "marcus@databridge.co", phone: "+1 (555) 100-2004", company: "DataBridge", partner_type: "customer", created_at: "2026-01-15T10:00:00Z" },
  { id: "c5", name: "Elena Rodriguez", email: "elena@healthfirst.org", phone: "+1 (555) 100-2005", company: "HealthFirst", partner_type: "customer", created_at: "2026-01-05T10:00:00Z" },
  { id: "c6", name: "Tom Nguyen", email: "tom@insightco.ai", phone: "+1 (555) 100-2006", company: "InsightCo", partner_type: "vendor", created_at: "2025-12-28T10:00:00Z" },
  { id: "c7", name: "Lisa Park", email: "lisa@securenet.io", phone: "+1 (555) 100-2007", company: "SecureNet", partner_type: "vendor", created_at: "2025-12-15T10:00:00Z" },
  { id: "c8", name: "David Kim", email: "david@megacorp.com", phone: "+1 (555) 100-2008", company: "MegaCorp", partner_type: "customer", created_at: "2025-12-01T10:00:00Z" },
];

export const DEMO_INVOICES = [
  { id: "inv1", invoice_number: "INV-2026-001", status: "paid", subtotal: 85000, tax_amount: 8500, total: 93500, due_date: "2026-03-01", issued_date: "2026-02-01", notes: null, partners: { name: "Sarah Chen" }, created_at: "2026-02-01T10:00:00Z" },
  { id: "inv2", invoice_number: "INV-2026-002", status: "sent", subtotal: 32000, tax_amount: 3200, total: 35200, due_date: "2026-03-15", issued_date: "2026-02-15", notes: null, partners: { name: "James Wilson" }, created_at: "2026-02-15T10:00:00Z" },
  { id: "inv3", invoice_number: "INV-2026-003", status: "overdue", subtotal: 12000, tax_amount: 800, total: 12800, due_date: "2026-02-20", issued_date: "2026-01-20", notes: "Net 30", partners: { name: "Tom Nguyen" }, created_at: "2026-01-20T10:00:00Z" },
  { id: "inv4", invoice_number: "INV-2026-004", status: "paid", subtotal: 18000, tax_amount: 1800, total: 19800, due_date: "2026-02-28", issued_date: "2026-01-28", notes: null, partners: { name: "Marcus Brown" }, created_at: "2026-01-28T10:00:00Z" },
  { id: "inv5", invoice_number: "INV-2026-005", status: "draft", subtotal: 8000, tax_amount: 200, total: 8200, due_date: "2026-04-01", issued_date: "2026-03-01", notes: "Consulting", partners: { name: "Lisa Park" }, created_at: "2026-03-01T10:00:00Z" },
  { id: "inv6", invoice_number: "INV-2026-006", status: "paid", subtotal: 65000, tax_amount: 9200, total: 74200, due_date: "2026-02-15", issued_date: "2026-01-15", notes: null, partners: { name: "Elena Rodriguez" }, created_at: "2026-01-15T10:00:00Z" },
];

export const DEMO_PAYMENTS = [
  { id: "pay1", amount: 93500, method: "bank_transfer", paid_at: "2026-02-28T14:00:00Z", reference: "TXN-8834", invoices: { invoice_number: "INV-2026-001" }, created_at: "2026-02-28T14:00:00Z" },
  { id: "pay2", amount: 19800, method: "credit_card", paid_at: "2026-02-25T10:00:00Z", reference: "CC-4421", invoices: { invoice_number: "INV-2026-004" }, created_at: "2026-02-25T10:00:00Z" },
  { id: "pay3", amount: 74200, method: "bank_transfer", paid_at: "2026-02-10T09:00:00Z", reference: "TXN-7721", invoices: { invoice_number: "INV-2026-006" }, created_at: "2026-02-10T09:00:00Z" },
];

export const DEMO_EMPLOYEES = [
  { id: "e1", full_name: "Alice Johnson", email: "alice@company.com", phone: "+1 (555) 200-1001", department: "Engineering", position: "Lead Developer", salary: 130000, is_active: true, hire_date: "2024-03-15" },
  { id: "e2", full_name: "Bob Martinez", email: "bob@company.com", phone: "+1 (555) 200-1002", department: "Engineering", position: "Frontend Developer", salary: 95000, is_active: true, hire_date: "2024-06-01" },
  { id: "e3", full_name: "Carol Williams", email: "carol@company.com", phone: "+1 (555) 200-1003", department: "Design", position: "UX Designer", salary: 105000, is_active: true, hire_date: "2024-01-10" },
  { id: "e4", full_name: "Daniel Lee", email: "daniel@company.com", phone: "+1 (555) 200-1004", department: "Sales", position: "Account Executive", salary: 85000, is_active: true, hire_date: "2025-01-20" },
  { id: "e5", full_name: "Eva Chen", email: "eva@company.com", phone: "+1 (555) 200-1005", department: "Marketing", position: "Marketing Manager", salary: 110000, is_active: true, hire_date: "2023-11-01" },
  { id: "e6", full_name: "Frank Taylor", email: "frank@company.com", phone: "+1 (555) 200-1006", department: "Engineering", position: "Backend Developer", salary: 100000, is_active: true, hire_date: "2025-04-15" },
  { id: "e7", full_name: "Grace Kim", email: "grace@company.com", phone: "+1 (555) 200-1007", department: "HR", position: "HR Manager", salary: 95000, is_active: true, hire_date: "2024-08-01" },
  { id: "e8", full_name: "Henry Patel", email: "henry@company.com", phone: "+1 (555) 200-1008", department: "Finance", position: "Controller", salary: 120000, is_active: false, hire_date: "2023-06-15" },
];

export const DEMO_LEAVES = [
  { id: "l1", type: "annual", status: "approved", start_date: "2026-03-10", end_date: "2026-03-14", reason: "Family vacation", employees: { full_name: "Alice Johnson" }, created_at: "2026-02-28T10:00:00Z" },
  { id: "l2", type: "sick", status: "pending", start_date: "2026-03-08", end_date: "2026-03-09", reason: "Not feeling well", employees: { full_name: "Bob Martinez" }, created_at: "2026-03-07T08:00:00Z" },
  { id: "l3", type: "personal", status: "pending", start_date: "2026-03-20", end_date: "2026-03-20", reason: "Doctor appointment", employees: { full_name: "Carol Williams" }, created_at: "2026-03-05T10:00:00Z" },
  { id: "l4", type: "annual", status: "rejected", start_date: "2026-04-01", end_date: "2026-04-10", reason: "Extended holiday", employees: { full_name: "Daniel Lee" }, created_at: "2026-02-20T10:00:00Z" },
];

export const DEMO_PRODUCTS = [
  { id: "p1", name: "Enterprise License", sku: "LIC-ENT-001", price: 4999, cost: 500, stock_qty: 100, category: "Software", is_active: true },
  { id: "p2", name: "Pro License", sku: "LIC-PRO-001", price: 999, cost: 100, stock_qty: 500, category: "Software", is_active: true },
  { id: "p3", name: 'Laptop 15"', sku: "HW-LAP-015", price: 1299, cost: 850, stock_qty: 45, category: "Hardware", is_active: true },
  { id: "p4", name: "Wireless Mouse", sku: "HW-MOU-001", price: 49, cost: 15, stock_qty: 320, category: "Hardware", is_active: true },
  { id: "p5", name: '24" Monitor', sku: "HW-MON-024", price: 399, cost: 220, stock_qty: 68, category: "Electronics", is_active: true },
  { id: "p6", name: "Consulting Hour", sku: "SVC-CON-001", price: 250, cost: 80, stock_qty: 999, category: "Services", is_active: true },
  { id: "p7", name: "Support Package", sku: "SVC-SUP-001", price: 1500, cost: 400, stock_qty: 50, category: "Services", is_active: true },
  { id: "p8", name: "USB-C Hub", sku: "HW-HUB-001", price: 79, cost: 30, stock_qty: 150, category: "Electronics", is_active: true },
];

export const DEMO_WAREHOUSES = [
  { id: "w1", name: "Main Warehouse", location: "San Francisco, CA", is_active: true, created_at: "2025-01-01T10:00:00Z" },
  { id: "w2", name: "East Coast Hub", location: "New York, NY", is_active: true, created_at: "2025-03-15T10:00:00Z" },
];

export const DEMO_STOCK_MOVEMENTS = [
  { id: "sm1", type: "in", quantity: 50, reference: "PO-2026-001", created_at: "2026-03-01T10:00:00Z", products: { name: 'Laptop 15"' }, warehouses: { name: "Main Warehouse" } },
  { id: "sm2", type: "out", quantity: 5, reference: "SO-2026-010", created_at: "2026-03-03T14:00:00Z", products: { name: 'Laptop 15"' }, warehouses: { name: "Main Warehouse" } },
  { id: "sm3", type: "in", quantity: 200, reference: "PO-2026-002", created_at: "2026-02-28T09:00:00Z", products: { name: "Wireless Mouse" }, warehouses: { name: "East Coast Hub" } },
  { id: "sm4", type: "adjustment", quantity: -3, reference: "Damaged", created_at: "2026-02-25T16:00:00Z", products: { name: "USB-C Hub" }, warehouses: { name: "Main Warehouse" } },
];

export const DEMO_PROJECTS = [
  { id: "pr1", name: "Website Redesign", description: "Complete overhaul of company website", status: "active", start_date: "2026-01-15", deadline: "2026-04-30", budget: 45000, created_at: "2026-01-15T10:00:00Z" },
  { id: "pr2", name: "Mobile App v2", description: "Second version of mobile application", status: "active", start_date: "2026-02-01", deadline: "2026-06-30", budget: 120000, created_at: "2026-02-01T10:00:00Z" },
  { id: "pr3", name: "API Integration Layer", description: "Build unified API gateway", status: "planning", start_date: "2026-03-15", deadline: "2026-05-15", budget: 30000, created_at: "2026-03-01T10:00:00Z" },
  { id: "pr4", name: "Data Migration", description: "Migrate legacy data to new platform", status: "completed", start_date: "2025-11-01", deadline: "2026-01-31", budget: 25000, created_at: "2025-11-01T10:00:00Z" },
  { id: "pr5", name: "Security Audit", description: "Annual security assessment", status: "active", start_date: "2026-02-15", deadline: "2026-03-31", budget: 15000, created_at: "2026-02-15T10:00:00Z" },
];

export const DEMO_TASKS = [
  { id: "t1", title: "Design new homepage mockup", status: "done", priority: "high", projects: { name: "Website Redesign" } },
  { id: "t2", title: "Implement authentication flow", status: "in_progress", priority: "urgent", projects: { name: "Mobile App v2" } },
  { id: "t3", title: "Write API documentation", status: "todo", priority: "medium", projects: { name: "API Integration Layer" } },
  { id: "t4", title: "Set up CI/CD pipeline", status: "done", priority: "high", projects: { name: "Mobile App v2" } },
  { id: "t5", title: "Review security findings", status: "in_progress", priority: "urgent", projects: { name: "Security Audit" } },
  { id: "t6", title: "Responsive testing", status: "review", priority: "medium", projects: { name: "Website Redesign" } },
  { id: "t7", title: "Database schema design", status: "done", priority: "high", projects: { name: "API Integration Layer" } },
  { id: "t8", title: "User acceptance testing", status: "todo", priority: "low", projects: { name: "Website Redesign" } },
  { id: "t9", title: "Performance optimization", status: "in_progress", priority: "medium", projects: { name: "Mobile App v2" } },
  { id: "t10", title: "Deploy staging environment", status: "todo", priority: "high", projects: { name: "API Integration Layer" } },
];

export const DEMO_ORDERS = [
  { id: "o1", order_number: "SO-2026-001", status: "confirmed", order_date: "2026-03-01", total: 14997, notes: null, partners: { name: "Sarah Chen", company: "TechCorp" }, created_at: "2026-03-01T10:00:00Z" },
  { id: "o2", order_number: "SO-2026-002", status: "shipped", order_date: "2026-02-25", total: 5196, notes: "Rush delivery", partners: { name: "James Wilson", company: "MediaFlow" }, created_at: "2026-02-25T10:00:00Z" },
  { id: "o3", order_number: "SO-2026-003", status: "draft", order_date: "2026-03-05", total: 3750, notes: null, partners: { name: "Priya Patel", company: "FinServ Global" }, created_at: "2026-03-05T10:00:00Z" },
  { id: "o4", order_number: "SO-2026-004", status: "invoiced", order_date: "2026-02-15", total: 24995, notes: null, partners: { name: "Marcus Brown", company: "DataBridge" }, created_at: "2026-02-15T10:00:00Z" },
  { id: "o5", order_number: "SO-2026-005", status: "confirmed", order_date: "2026-03-03", total: 8997, notes: "Quarterly order", partners: { name: "Elena Rodriguez", company: "HealthFirst" }, created_at: "2026-03-03T10:00:00Z" },
];

export const DEMO_WORKFLOWS = [
  {
    id: "wf1", name: "New Deal Notification", description: "Notify team when a deal is created", trigger_type: "deal_created",
    is_active: true, created_at: "2026-01-15T10:00:00Z",
    workflow_actions: [{ id: "wa1", action_type: "send_notification", action_config: {}, action_order: 0 }],
  },
  {
    id: "wf2", name: "Invoice Overdue Alert", description: "Send alert when invoice becomes overdue", trigger_type: "invoice_overdue",
    is_active: true, created_at: "2026-02-01T10:00:00Z",
    workflow_actions: [{ id: "wa2", action_type: "send_email", action_config: {}, action_order: 0 }],
  },
  {
    id: "wf3", name: "Task Complete → Update Deal", description: "When a task is done, update the related deal", trigger_type: "task_completed",
    is_active: false, created_at: "2026-02-20T10:00:00Z",
    workflow_actions: [{ id: "wa3", action_type: "update_field", action_config: {}, action_order: 0 }],
  },
];

export const DEMO_MONITORING = {
  userCount: 24,
  dealCount: 8,
  invoiceCount: 31,
  taskCount: 64,
  workflowCount: 3,
  auditCount: 256,
  entityData: [
    { name: "deal", value: 42 },
    { name: "invoice", value: 38 },
    { name: "task", value: 31 },
    { name: "employee", value: 18 },
    { name: "product", value: 12 },
  ],
  activityData: [
    { date: "Mon", count: 12 },
    { date: "Tue", count: 18 },
    { date: "Wed", count: 8 },
    { date: "Thu", count: 22 },
    { date: "Fri", count: 15 },
    { date: "Sat", count: 3 },
    { date: "Sun", count: 1 },
  ],
  wfSuccess: 47,
  wfFail: 2,
};

export const DEMO_DELETED_COUNTS = {
  contacts: 2,
  deals: 1,
  products: 0,
  projects: 1,
  employees: 1,
};

// ── Demo Automation Log ──
export const DEMO_AUTOMATION_LOG = [
  { id: "al1", chain_name: "shift→invoice", status: "completed", trigger_data: { shift_id: "st1" }, created_at: new Date(Date.now() - 600000).toISOString() },
  { id: "al2", chain_name: "attendance→payroll", status: "completed", trigger_data: { employee_id: "e1" }, created_at: new Date(Date.now() - 1200000).toISOString() },
  { id: "al3", chain_name: "incident→escalation", status: "completed", trigger_data: { incident_id: "i1" }, created_at: new Date(Date.now() - 1800000).toISOString() },
  { id: "al4", chain_name: "shift→compliance_check", status: "completed", trigger_data: { shift_id: "st2" }, created_at: new Date(Date.now() - 2400000).toISOString() },
  { id: "al5", chain_name: "client_onboard→care_plan", status: "completed", trigger_data: { client_id: "p1" }, created_at: new Date(Date.now() - 3600000).toISOString() },
  { id: "al6", chain_name: "timeoff→attendance", status: "completed", trigger_data: { leave_id: "l1" }, created_at: new Date(Date.now() - 5400000).toISOString() },
  { id: "al7", chain_name: "shift→family_notify", status: "completed", trigger_data: { shift_id: "st3" }, created_at: new Date(Date.now() - 7200000).toISOString() },
  { id: "al8", chain_name: "expense→finance", status: "completed", trigger_data: { expense_id: "ex1" }, created_at: new Date(Date.now() - 10800000).toISOString() },
  { id: "al9", chain_name: "recruitment→hr", status: "completed", trigger_data: { applicant_id: "a1" }, created_at: new Date(Date.now() - 14400000).toISOString() },
  { id: "al10", chain_name: "payroll→finance", status: "completed", trigger_data: { run_id: "pr1" }, created_at: new Date(Date.now() - 18000000).toISOString() },
  { id: "al11", chain_name: "shift→invoice", status: "failed", trigger_data: { shift_id: "st4" }, created_at: new Date(Date.now() - 21600000).toISOString() },
  { id: "al12", chain_name: "purchase→inventory", status: "completed", trigger_data: { po_id: "po1" }, created_at: new Date(Date.now() - 25200000).toISOString() },
];

// ── Demo System Events ──
export const DEMO_SYSTEM_EVENTS = [
  { id: "se1", event_type: "shift.completed", entity_type: "shift", created_at: new Date(Date.now() - 300000).toISOString() },
  { id: "se2", event_type: "invoice.generated", entity_type: "invoice", created_at: new Date(Date.now() - 600000).toISOString() },
  { id: "se3", event_type: "compliance.flagged", entity_type: "shift", created_at: new Date(Date.now() - 900000).toISOString() },
  { id: "se4", event_type: "agent.action_completed", entity_type: "agent", created_at: new Date(Date.now() - 1200000).toISOString() },
  { id: "se5", event_type: "attendance.checked_in", entity_type: "employee", created_at: new Date(Date.now() - 1800000).toISOString() },
  { id: "se6", event_type: "care_plan.updated", entity_type: "care_plan", created_at: new Date(Date.now() - 3600000).toISOString() },
  { id: "se7", event_type: "incident.reported", entity_type: "incident", created_at: new Date(Date.now() - 5400000).toISOString() },
  { id: "se8", event_type: "payroll.processed", entity_type: "payroll", created_at: new Date(Date.now() - 7200000).toISOString() },
  { id: "se9", event_type: "worker.cert_expiring", entity_type: "worker", created_at: new Date(Date.now() - 10800000).toISOString() },
  { id: "se10", event_type: "org.deletion_requested", entity_type: "tenant", created_at: new Date(Date.now() - 86400000).toISOString() },
];

// ── Demo Compliance Items ──
export const DEMO_COMPLIANCE_ITEMS = [
  { id: "ci1", worker: "Bob Martinez", cert: "First Aid", status: "expired", expiry_date: "2026-03-01" },
  { id: "ci2", worker: "Frank Taylor", cert: "NDIS Worker Screening", status: "expired", expiry_date: "2026-04-01" },
  { id: "ci3", worker: "Grace Kim", cert: "Manual Handling", status: "expiring_soon", expiry_date: "2026-04-20" },
  { id: "ci4", worker: "Alice Johnson", cert: "CPR", status: "expiring_soon", expiry_date: "2026-04-25" },
  { id: "ci5", worker: "Carol Williams", cert: "Working With Children", status: "valid", expiry_date: "2027-01-15" },
];

// ── Demo Showcase Summary (for dashboard) ──
export const DEMO_SHOWCASE = {
  automations_fired: 139,
  automations_success_rate: 98.2,
  active_agents: 5,
  agent_decisions: 211,
  invoices_total: "$245,500",
  invoices_count: 31,
  audit_log_entries: 256,
  deletion_safeguards: "Active",
};
