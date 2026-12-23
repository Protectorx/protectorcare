// Aged Care Act 2024: the Statement of Rights, and provider registration categories.
//
// Sources, checked on 23 December 2026 (see migration 20261223140400_aged_care_statement_of_rights.sql):
// - Aged Care Act 2024 s 23 (Statement of Rights), compilation C2026C00490 of 31 October 2026; the section is unchanged
//   since the Act was made on 2 December 2024. https://www.legislation.gov.au/C2024A00104/latest/text
// - Aged Care Rules 2025 s 155-15 (give information about the rights and a copy of the Statement, and help the person
//   understand them, before or when services start), s 154-2 (keep records 7 years), s 11-5 (the categories),
//   compilation F2026C01343 of 2 December 2026. https://www.legislation.gov.au/F2025L01173/latest/text
// - Aged Care Quality and Safety Commission, "About provider registration" (category numbers 1 to 6 and their service
//   types). https://www.agedcarequality.gov.au/providers/provider-registration/about-provider-registration
//
// The rights below are a plain-language paraphrase of each subsection of s 23, not the legislative text; the full text
// is linked. When s 23 changes, add a version row by migration and update STATEMENT_VERSION and RIGHTS together.

/** Must match the newest row of public.aged_care_rights_statement_versions. */
export const STATEMENT_VERSION = "aca2024-s23";

export const STATEMENT_SOURCE = {
  title: "Statement of Rights, Aged Care Act 2024 (section 23)",
  url: "https://www.legislation.gov.au/C2024A00104/latest/text",
  compilation: "compilation C2026C00490, 31 October 2026",
  checked: "2026-12-23",
  commissionUrl: "https://www.agedcarequality.gov.au",
} as const;

export interface Right { ref: string; text: string }
export interface RightsGroup { heading: string; rights: Right[] }

/** Section 23, one plain-language line per subsection, under the Act's six headings. */
export const RIGHTS: readonly RightsGroup[] = [
  {
    heading: "Your choices and independence",
    rights: [
      { ref: "23(1)", text: "You make the choices and decisions about your own life: which of your approved aged care services you use, how and when they are delivered and by whom, and what happens with your money and belongings. You can have support to make those decisions, and have them respected. You can choose to take risks, including for your quality of life, your social life and your relationships." },
    ],
  },
  {
    heading: "Fair access",
    rights: [
      { ref: "23(2)", text: "Your need for care is assessed, and reassessed, in a way that is culturally safe, takes account of trauma, and suits people living with dementia or other cognitive impairment. You can get palliative and end-of-life care when you need it." },
    ],
  },
  {
    heading: "Quality and safe care",
    rights: [
      { ref: "23(3)", text: "You are treated with dignity and respect, safely and fairly, without discrimination. Your identity, culture, spirituality and diversity are valued and supported. Your care is culturally safe, accessible, and given by workers with the right qualifications, skills and experience." },
      { ref: "23(4)", text: "You are free from every kind of violence, abuse, neglect, exploitation, coercion, sexual misconduct and degrading or inhumane treatment, and your care meets the requirements the Act places on providers." },
    ],
  },
  {
    heading: "Privacy and information",
    rights: [
      { ref: "23(5)", text: "Your privacy is respected and your personal information is protected." },
      { ref: "23(6)", text: "You can ask for, and be given, records and information about your rights and about the services you receive, including what they cost." },
    ],
  },
  {
    heading: "Being heard, and raising concerns safely",
    rights: [
      { ref: "23(7)", text: "You are told about your services in a way you understand, and you can say what you think about them and be listened to." },
      { ref: "23(8)", text: "You can communicate in the language or way you prefer, with interpreters and communication aids when you need them." },
      { ref: "23(9)", text: "When something goes wrong, your provider talks with you openly and supports you. You can make a complaint in a way that is easy to use, without fear of being punished for it, and have it dealt with fairly and quickly." },
    ],
  },
  {
    heading: "Support, the people who matter to you, and staying connected",
    rights: [
      { ref: "23(10)", text: "You can be supported by an advocate or another person you choose, including to understand your rights, share your views, make decisions, give feedback or complain." },
      { ref: "23(11)", text: "The people who matter to you, such as carers, visitors and volunteers, are recognised and respected." },
      { ref: "23(12)", text: "If you want to, you get the chance and the help to stay connected with the people and pets who are important to you (including safe visits), with your community and the activities you enjoy, and, for Aboriginal and Torres Strait Islander people, with community, Country and Island Home." },
      { ref: "23(13)", text: "You can see, whenever you choose, a person you have named, or a person named by an appropriate authority." },
    ],
  },
];

/** What the rights mean for the provider, in plain language (Act s 24, Rules s 155-15). */
export const PROVIDER_DUTY_NOTE =
  "These rights apply when you use, or are seeking, government-funded aged care. Your provider must take all reasonable " +
  "and proportionate steps to act in line with them; sometimes a right has to be balanced against other people's rights " +
  "or other laws. Your provider must give you a copy of this Statement and help you understand it before, or when, your " +
  "services start. If you think your rights have not been respected, you can raise it with your provider or complain to " +
  "the Aged Care Quality and Safety Commission.";

// ── records ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type CopyFormat = "printed" | "electronic" | "in_app" | "easy_read" | "translated" | "accessible" | "other";
export type ExplainedHow = "in_person" | "phone" | "video" | "with_interpreter" | "other";
export type Acknowledgement = "in_app" | "signed" | "verbal" | "declined" | "none";
export type ReceivedBy = "self" | "supporter" | "legal_decision_maker" | "other_person";

export const COPY_FORMATS: { value: Exclude<CopyFormat, "in_app">; label: string }[] = [
  { value: "printed", label: "Printed copy" },
  { value: "electronic", label: "Emailed or electronic copy" },
  { value: "easy_read", label: "Easy Read copy" },
  { value: "translated", label: "Translated copy" },
  { value: "accessible", label: "Accessible format (large print, audio, braille)" },
  { value: "other", label: "Other" },
];
export const EXPLAINED_HOW: { value: ExplainedHow; label: string }[] = [
  { value: "in_person", label: "In person" },
  { value: "phone", label: "By phone" },
  { value: "video", label: "By video call" },
  { value: "with_interpreter", label: "With an interpreter" },
  { value: "other", label: "Other" },
];
export const ACKNOWLEDGEMENTS: { value: Exclude<Acknowledgement, "in_app">; label: string }[] = [
  { value: "signed", label: "Signed a copy" },
  { value: "verbal", label: "Acknowledged it out loud" },
  { value: "declined", label: "Chose not to acknowledge it" },
  { value: "none", label: "Not asked or not able to" },
];
export const RECEIVED_BY: { value: ReceivedBy; label: string }[] = [
  { value: "self", label: "The older person" },
  { value: "supporter", label: "Their registered supporter" },
  { value: "legal_decision_maker", label: "Their guardian, attorney or other legal decision-maker" },
  { value: "other_person", label: "Another person they chose (family, friend, advocate)" },
];

const label = <T extends string>(list: { value: T; label: string }[], v: string | null | undefined) =>
  list.find((x) => x.value === v)?.label ?? (v ?? "");
export const copyFormatLabel = (v: string | null | undefined) => (v === "in_app" ? "Read in the app" : label(COPY_FORMATS, v));
export const explainedHowLabel = (v: string | null | undefined) => label(EXPLAINED_HOW, v);
export const acknowledgementLabel = (v: string | null | undefined) => (v === "in_app" ? "Acknowledged in the app" : label(ACKNOWLEDGEMENTS, v));
export const receivedByLabel = (v: string | null | undefined) => label(RECEIVED_BY, v);

export interface RightsRecord {
  id: string;
  client_id: string;
  statement_version: string;
  given_on: string;
  copy_given: boolean;
  copy_format: CopyFormat | null;
  explained: boolean;
  explained_how: ExplainedHow | null;
  language: string | null;
  acknowledgement: Acknowledgement;
  received_by: ReceivedBy;
  received_by_name: string | null;
  relationship: string | null;
  source: "staff" | "portal";
  notes: string | null;
  supersedes: string | null;
  recorded_by: string;
  recorded_at: string;
}

/** Records nobody has corrected, newest first. */
export function currentRecords<R extends Pick<RightsRecord, "id" | "supersedes" | "given_on" | "recorded_at">>(rows: R[]): R[] {
  const replaced = new Set(rows.map((r) => r.supersedes).filter((x): x is string => !!x));
  return rows
    .filter((r) => !replaced.has(r.id))
    .sort((a, b) => (a.given_on === b.given_on ? b.recorded_at.localeCompare(a.recorded_at) : b.given_on.localeCompare(a.given_on)));
}

export interface RightsStatus {
  /** Earliest day a copy was given, among current records of the current version. */
  copyGivenOn: string | null;
  explainedOn: string | null;
  acknowledgedOn: string | null;
  /** Rules s 155-15: a copy given AND help to understand it. */
  met: boolean;
  /** Something is recorded, but only for an older version of the Statement. */
  olderVersionOnly: boolean;
  count: number;
}

/** What the current records of one client add up to. */
export function rightsStatus(rows: Pick<RightsRecord, "id" | "supersedes" | "given_on" | "recorded_at" | "copy_given" | "explained" | "acknowledgement" | "statement_version">[], version = STATEMENT_VERSION): RightsStatus {
  const cur = currentRecords(rows);
  const now = cur.filter((r) => r.statement_version === version);
  const earliest = (pred: (r: (typeof now)[number]) => boolean) =>
    now.filter(pred).map((r) => r.given_on).sort()[0] ?? null;
  const copyGivenOn = earliest((r) => r.copy_given);
  const explainedOn = earliest((r) => r.explained);
  const acknowledgedOn = earliest((r) => r.acknowledgement === "in_app" || r.acknowledgement === "signed" || r.acknowledgement === "verbal");
  return {
    copyGivenOn, explainedOn, acknowledgedOn,
    met: !!copyGivenOn && !!explainedOn,
    olderVersionOnly: now.length === 0 && cur.length > 0,
    count: cur.length,
  };
}

export interface RightsForm {
  given_on: string;
  copy_given: boolean;
  copy_format: string;
  explained: boolean;
  explained_how: string;
  acknowledgement: string;
  received_by: string;
  received_by_name: string;
  relationship: string;
  language: string;
  notes: string;
}

/** The same rules the database enforces, checked before sending so the person gets a plain message. */
export function validateRightsForm(f: RightsForm, today: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.given_on)) return "Enter the date it happened.";
  if (f.given_on > today) return "The date can't be in the future.";
  if (f.given_on < "2025-11-01") return "The Statement of Rights started on 1 November 2025.";
  if (!f.copy_given && !f.explained) return "Record that a copy was given, that it was explained, or both.";
  if (f.copy_given && !COPY_FORMATS.some((x) => x.value === f.copy_format)) return "Choose how the copy was given.";
  if (f.explained && !EXPLAINED_HOW.some((x) => x.value === f.explained_how)) return "Choose how it was explained.";
  if (!ACKNOWLEDGEMENTS.some((x) => x.value === f.acknowledgement)) return "Choose whether it was acknowledged.";
  if (!RECEIVED_BY.some((x) => x.value === f.received_by)) return "Choose who received it.";
  const name = f.received_by_name.trim().replace(/\s+/g, " ");
  if (f.received_by !== "self" && (name.length < 2 || name.length > 160)) return "Enter the name of the person who received it.";
  if (f.relationship.trim().length > 80) return "Keep the relationship under 80 characters.";
  if (f.language.trim() && (f.language.trim().length < 2 || f.language.trim().length > 60)) return "Enter the language in 2 to 60 characters, or leave it blank.";
  if (f.notes.length > 2000) return "Keep the notes under 2,000 characters.";
  return null;
}

/** The fields describeRecord reads (staff rows and the portal's list both have them). */
export interface RecordLine {
  copy_given: boolean; copy_format: string | null; explained: boolean; explained_how: string | null;
  acknowledgement: string; received_by: string; received_by_name: string | null; relationship: string | null;
}

/** One line for a record, for staff lists and the portal. */
export function describeRecord(r: RecordLine): string {
  const parts: string[] = [];
  if (r.copy_given) parts.push(`copy given (${copyFormatLabel(r.copy_format).toLowerCase()})`);
  if (r.explained) parts.push(`explained ${explainedHowLabel(r.explained_how).toLowerCase()}`);
  parts.push(acknowledgementLabel(r.acknowledgement).toLowerCase());
  const who = r.received_by === "self"
    ? "the older person"
    : `${r.received_by_name ?? "someone"}${r.relationship ? ` (${r.relationship})` : ""}`;
  const s = parts.join(", ");
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}; received by ${who}.`;
}

// ── registration categories ────────────────────────────────────────────────────────────────────────────────────────
export interface RegistrationCategory {
  key: string;
  /** The Commission's category number; the subscription trial has none. */
  number: number | null;
  name: string;
  serviceTypes: string;
  /** Aged Care Rules 2025 s 109-5: audit findings are needed to register in this category. */
  auditRequired: boolean;
}

/** Aged Care Act 2024 s 11(3) and Aged Care Rules 2025 s 11-5, in the order of the database's key list. */
export const REGISTRATION_CATEGORIES: readonly RegistrationCategory[] = [
  { key: "home_and_community", number: 1, name: "Home and community services", auditRequired: false,
    serviceTypes: "Domestic assistance; home maintenance and repairs; meals; transport" },
  { key: "assistive_technology_home_modifications", number: 2, name: "Assistive technology and home modifications", auditRequired: false,
    serviceTypes: "Equipment and products; home adjustments" },
  { key: "advisory_and_support", number: 3, name: "Advisory and support services", auditRequired: false,
    serviceTypes: "Hoarding and squalor assistance; social support and community engagement" },
  { key: "personal_and_care_support", number: 4, name: "Personal and care support in the home or community", auditRequired: true,
    serviceTypes: "Allied health and therapy; personal care; nutrition; therapeutic services for independent living; respite; care management; restorative care management" },
  { key: "nursing_and_transition", number: 5, name: "Nursing and transition care", auditRequired: true,
    serviceTypes: "Nursing care; assistance with transition care" },
  { key: "residential_care", number: 6, name: "Residential care", auditRequired: true,
    serviceTypes: "Residential accommodation; everyday living; clinical care; non-clinical care" },
  { key: "subscription_trial", number: null, name: "Subscription trial", auditRequired: false,
    serviceTypes: "Home support services under the subscription trial (Aged Care Rules 2025 s 11-5(f))" },
];

export const categoryName = (key: string) => {
  const c = REGISTRATION_CATEGORIES.find((x) => x.key === key);
  if (!c) return key;
  return c.number ? `Category ${c.number}: ${c.name}` : c.name;
};

export interface AgedCareRegistration {
  tenant_id: string;
  categories: string[];
  registered_from: string | null;
  registered_until: string | null;
  updated_at: string;
}

/** "ended", "due" (within 90 days), "ok", or null when no end date is recorded. */
export function registrationPeriodState(until: string | null, today: string): "ended" | "due" | "ok" | null {
  if (!until) return null;
  if (until < today) return "ended";
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 90);
  return until <= d.toISOString().slice(0, 10) ? "due" : "ok";
}
