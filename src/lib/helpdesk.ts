// Helpdesk — shared types, labels and error wording for the staff desk (/helpdesk), the worker
// Support tab and the participant / family Help screen (/m). Server: 20260930050000_helpdesk.sql.

export type HelpdeskStatus = "open" | "in_progress" | "waiting" | "resolved" | "closed";
export type HelpdeskPriority = "low" | "medium" | "high" | "urgent";
export type HelpdeskCategory =
  | "general" | "shift" | "pay" | "leave" | "technical" | "compliance" | "care" | "billing" | "access" | "other";
export type RequesterKind = "worker" | "participant" | "family" | "staff";
export type HelpdeskChannel = "portal" | "app" | "phone" | "email" | "in_person";

export interface HelpdeskMessage {
  id: string;
  author_kind: "staff" | "requester" | "system";
  author_name: string | null;
  body: string;
  is_internal: boolean;
  created_at: string;
  mine: boolean;
}

export interface HelpdeskTicket {
  id: string;
  ref: string;
  subject: string;
  description: string | null;
  category: HelpdeskCategory;
  priority: HelpdeskPriority;
  status: HelpdeskStatus;
  requester_kind: RequesterKind;
  requester_name: string | null;
  channel: HelpdeskChannel;
  created_at: string;
  last_activity_at: string;
  first_response_at: string | null;
  resolved_at: string | null;
  closed_at: string | null;
  target_hours: number;
  first_response_due: string;
  response_overdue: boolean;
  // staff-only fields
  assigned_to?: string | null;
  assignee_name?: string | null;
  client_id?: string | null;
  client_name?: string | null;
  employee_id?: string | null;
  has_login?: boolean;
  messages?: HelpdeskMessage[];
}

export interface HelpdeskQueue {
  counts: Record<"open" | "in_progress" | "waiting" | "resolved" | "closed" | "unassigned" | "overdue", number>;
  tickets: HelpdeskTicket[];
}

export interface MyTickets {
  enabled: boolean;
  /** Where a new request goes: the Helpdesk desk, or (a worker whose organisation has no Helpdesk
   *  module) the organisation's admins and managers as a notification. null = can't raise. */
  route?: "helpdesk" | "managers" | null;
  can_raise: boolean;
  /** Worker without the Helpdesk: how many admins/managers a request would notify. */
  support_contacts?: number | null;
  tickets: HelpdeskTicket[];
}

export interface RaiseResult { id: string; ref: string; routed_to?: "helpdesk" | "managers"; notified?: number }

/** What the worker is told after raising — says who was actually notified. */
export function raisedMessage(r: RaiseResult): string {
  const n = r.notified ?? 0;
  const who = n === 1 ? "1 admin or manager" : `${n} admins and managers`;
  if (r.routed_to === "managers") return `Request ${r.ref} sent — ${who} notified. Their reply will appear here.`;
  return n > 0 ? `Request ${r.ref} sent to the helpdesk — ${who} notified.` : `Request ${r.ref} is in the helpdesk queue.`;
}

export const STATUS_LABEL: Record<HelpdeskStatus, string> = {
  open: "Open",
  in_progress: "In progress",
  waiting: "Waiting on requester",
  resolved: "Resolved",
  closed: "Closed",
};

/** What the requester sees — "waiting on requester" reads as "waiting on you" from their side. */
export const REQUESTER_STATUS_LABEL: Record<HelpdeskStatus, string> = {
  open: "Received",
  in_progress: "Being looked at",
  waiting: "Waiting on you",
  resolved: "Resolved",
  closed: "Closed",
};

export const PRIORITY_LABEL: Record<HelpdeskPriority, string> = { low: "Low", medium: "Medium", high: "High", urgent: "Urgent" };

export const CATEGORY_LABEL: Record<HelpdeskCategory, string> = {
  general: "General",
  shift: "Shifts & rosters",
  pay: "Pay",
  leave: "Leave",
  technical: "App or login problem",
  compliance: "Compliance & documents",
  care: "Care & supports",
  billing: "Invoices & billing",
  access: "Access & permissions",
  other: "Other",
};

/** Categories each kind of requester is offered (staff see all). */
export const REQUESTER_CATEGORIES: Record<Exclude<RequesterKind, "staff">, HelpdeskCategory[]> = {
  worker: ["general", "shift", "pay", "leave", "technical", "compliance", "other"],
  participant: ["general", "care", "billing", "technical", "access", "other"],
  family: ["general", "care", "billing", "technical", "access", "other"],
};

export const KIND_LABEL: Record<RequesterKind, string> = { worker: "Worker", participant: "Participant", family: "Family", staff: "Staff" };

export const CHANNEL_LABEL: Record<HelpdeskChannel, string> = {
  portal: "Portal", app: "App", phone: "Phone", email: "Email", in_person: "In person",
};

export const isActive = (s: HelpdeskStatus) => s !== "resolved" && s !== "closed";

/** "due in 3 h" / "overdue by 2 h" / "responded" for the first-response target. */
export function responseLine(t: Pick<HelpdeskTicket, "first_response_at" | "first_response_due" | "status">, now = Date.now()): string {
  if (t.first_response_at) return "Responded";
  if (!isActive(t.status)) return "No reply needed";
  const diffH = Math.round((new Date(t.first_response_due).getTime() - now) / 3_600_000);
  if (diffH >= 0) return diffH === 0 ? "Reply due within the hour" : `Reply due in ${diffH} h`;
  return `Reply overdue by ${Math.abs(diffH)} h`;
}

const ERRORS: Record<string, string> = {
  helpdesk_not_enabled: "Your organisation hasn't switched on the Helpdesk, so requests can't be raised here. Message your manager or care team instead.",
  no_support_contacts: "Your organisation has no admin or manager set up to receive support requests, so it wasn't sent. Contact your organisation directly.",
  already_resolved: "That request is already resolved.",
  invalid_status: "Unknown filter.",
  not_authorised: "You don't have access to the helpdesk.",
  unauthenticated: "Please sign in again.",
  subject_required: "Give the request a short subject (at least 3 characters).",
  subject_too_long: "Keep the subject under 200 characters.",
  description_too_long: "The details are too long — keep them under 5,000 characters.",
  too_many_requests: "You've raised 20 requests today. Add to one of your open requests instead.",
  ticket_not_found: "That request no longer exists or isn't yours.",
  ticket_closed: "This request is closed. Raise a new one if you still need help.",
  message_required: "Write a message first.",
  message_too_long: "Keep the message under 5,000 characters.",
  invalid_assignee: "Only managers and admins of this organisation can be assigned.",
  requester_not_found: "That person isn't in this organisation.",
  invalid_requester: "Choose who the request is for.",
};

export function helpdeskError(message: string | undefined | null): string {
  const m = message ?? "";
  for (const key of Object.keys(ERRORS)) if (m.includes(key)) return ERRORS[key];
  return m || "Something went wrong — please try again.";
}
