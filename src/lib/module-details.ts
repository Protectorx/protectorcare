import { type ERPModule } from "@/lib/modules";

export interface ModuleDetails {
  features: string[];
  longDescription: string;
  pricing: string;
  requirements?: string[];
}

const defaultDetails = (mod: ERPModule): ModuleDetails => ({
  features: [
    `Full ${mod.name} management`,
    "Role-based access control",
    "Real-time data sync",
    "Export to CSV/PDF",
    "Audit trail logging",
  ],
  longDescription: `${mod.description}. A comprehensive module designed for modern businesses to streamline operations, improve visibility, and drive efficiency across your organization.`,
  pricing: mod.isPaid ? "Included in Professional & Enterprise plans" : "Free — included in all plans",
  requirements: mod.isPaid ? ["Professional or Enterprise subscription"] : undefined,
});

const customDetails: Record<string, Partial<ModuleDetails>> = {
  crm: {
    features: ["Lead & opportunity pipeline", "Contact management with full history", "Deal stage automation", "Activity tracking (calls, emails, meetings)", "Revenue forecasting", "Custom fields & filters"],
    longDescription: "Track leads, manage contacts, and close more deals. The CRM module gives your sales team a clear pipeline view with drag-and-drop stages, automated follow-ups, and deep analytics to optimize your conversion funnel.",
  },
  sales: {
    features: ["Quotation builder with templates", "Sales order management", "Automatic invoicing from orders", "Multi-currency support", "Discount & tax rules", "Customer portal access"],
    longDescription: "From quotation to payment — manage your entire sales cycle. Create professional quotes, convert them to orders with one click, and track fulfillment through to invoicing.",
  },
  finance: {
    features: ["Chart of accounts", "Journal entries & reconciliation", "Invoice & payment tracking", "Tax management & reporting", "Multi-currency ledger", "Financial statements (P&L, Balance Sheet)"],
    longDescription: "Complete financial management with double-entry accounting, automated reconciliation, and real-time reporting. Stay compliant and in control of your business finances.",
  },
  inventory: {
    features: ["Multi-warehouse management", "Stock movements & transfers", "Barcode scanning support", "Reorder rules & alerts", "Lot & serial number tracking", "Inventory valuation reports"],
    longDescription: "Manage your stock across multiple warehouses with real-time visibility. Track every movement, set automatic reorder points, and optimize your supply chain.",
  },
  hr: {
    features: ["Employee directory & profiles", "Department & position management", "Leave request workflow", "Salary & contract tracking", "Employee documents", "Org chart visualization"],
    longDescription: "Centralize all employee information in one place. Manage contracts, track attendance, process leave requests, and maintain a complete HR database for your organization.",
  },
  projects: {
    features: ["Kanban task boards", "Gantt chart timeline", "Time tracking per task", "Budget & expense tracking", "Team collaboration", "Milestone management"],
    longDescription: "Organize and deliver projects on time. Use flexible Kanban boards, assign tasks, track progress, and keep budgets under control with powerful project management tools.",
  },
  "email-marketing": {
    features: ["Drag-and-drop email builder", "Mailing list segmentation", "A/B testing", "Open & click tracking", "Automated campaigns", "Unsubscribe management"],
    longDescription: "Design beautiful emails, target the right audience, and measure results. Build automated drip campaigns and grow your business with data-driven email marketing.",
  },
  // Only what the desk does (20260930050000_helpdesk.sql, Helpdesk.tsx) — src/test/module-details-helpdesk.test.ts
  // checks each claim against the code. It has no satisfaction surveys, knowledge-base link, routing rules or
  // severity field, so none is listed (W9).
  helpdesk: {
    features: [
      "Requests from workers, participants and families in their own apps",
      "Log phone, email and in-person requests for someone",
      "Assign requests to a manager or admin",
      "Priorities with first-response targets and overdue flags",
      "Internal notes the requester never sees",
      "Laya suggests a category and priority (when Laya is on for Helpdesk)",
    ],
    longDescription: "One queue for the questions and problems your workers, participants and families raise. Each request has a priority with a first-response target, can be assigned to a manager or admin, and keeps its replies and internal notes together until it is resolved.",
  },
  ai: {
    features: ["AI-powered suggestions", "Natural language search", "Smart data categorization", "Automated report generation", "Predictive analytics", "Content generation"],
    longDescription: "Supercharge your workflow with AI tools integrated directly into your environment. From smart suggestions to automated analysis, AI helps you work faster and smarter.",
  },
  workflows: {
    features: ["Visual workflow builder", "Event-based triggers", "Conditional branching", "Email & notification actions", "Webhook integrations", "Execution logs & monitoring"],
    longDescription: "Automate repetitive tasks with a powerful rules engine. Create workflows triggered by business events, chain multiple actions, and monitor execution in real time.",
  },
  pos: {
    features: ["Touch-friendly POS interface", "Barcode & receipt printing", "Cash & card payments", "Offline mode support", "Daily session management", "Sales reporting"],
    longDescription: "A modern point-of-sale system for retail shops. Process transactions quickly, manage cash sessions, and sync everything back to your inventory and accounting in real time.",
  },
  "pos-restaurant": {
    features: ["Table management & floor plan", "Split bills & tips", "Kitchen display integration", "Waiter call system", "Menu customization", "Order notes & modifiers"],
    longDescription: "Restaurant-specific POS extensions including table management, split billing, kitchen orders, and tip handling. Perfect for dine-in restaurants, cafes, and bars.",
  },
  subscriptions: {
    features: ["Recurring billing automation", "Subscription plan management", "Renewal reminders", "Usage-based pricing", "Customer self-service portal", "MRR/ARR reporting"],
    longDescription: "Manage recurring revenue with automated subscription billing. Create flexible plans, handle renewals, and track your MRR growth with comprehensive analytics.",
  },
  manufacturing: {
    features: ["Bill of Materials (BOM)", "Work order management", "Production planning", "Quality checkpoints", "Raw material tracking", "Manufacturing analytics"],
    longDescription: "Plan and execute manufacturing operations with full BOM management, production scheduling, and quality control. Track raw materials through to finished goods.",
  },
  recruitment: {
    features: ["Job posting management", "Applicant tracking", "Interview scheduling", "Candidate evaluation forms", "Offer letter generation", "Hiring pipeline analytics"],
    longDescription: "Streamline your hiring process from job posting to offer letter. Track candidates through your pipeline, schedule interviews, and make data-driven hiring decisions.",
  },
  planning: {
    features: ["Employee shift scheduling", "Drag-and-drop calendar", "Shift swap requests", "Overtime tracking", "Resource allocation", "Schedule templates"],
    longDescription: "Plan and manage employee schedules with an intuitive calendar interface. Handle shift swaps, track overtime, and ensure optimal resource allocation across your teams.",
  },
  knowledge: {
    features: ["Wiki-style articles", "Rich text editor", "Nested categories", "Search & tag system", "Team collaboration", "Version history"],
    longDescription: "Build a centralized knowledge base for your organization. Create, share, and collaborate on documentation with a powerful wiki-style editor and search.",
  },
  "client-management": {
    features: [
      "Client records with full contact info",
      "Worker assignment & scheduling",
      "Visit notes & task tracking",
      "Document upload & requests",
      "Geolocation attendance check-in/out",
      "Shift / roster management",
      "Manager dashboards & reports",
    ],
    longDescription: "Manage your clients end-to-end: assign workers, track visits with geolocation, schedule shifts, upload documents, and log auditable notes. Purpose-built for service businesses that need full visibility over field operations.",
  },
};

export function getModuleDetails(mod: ERPModule): ModuleDetails {
  const base = defaultDetails(mod);
  const custom = customDetails[mod.id];
  if (!custom) return base;
  return {
    ...base,
    ...custom,
    features: custom.features || base.features,
  };
}
