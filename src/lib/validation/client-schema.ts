import { z } from "zod";
import { NDIS_NUMBER_MESSAGE, NDIS_NUMBER_RE } from "@/lib/ndis-number";

// AU NDIS participant number: NINE digits, starting with "43".
// Source: NDIS myplace provider portal — Bulk payment requests (ndis.gov.au/media/4014).
// This was previously /^43\d{8}$/ — ten digits — which rejected every genuine number. Staff worked
// around it by padding to 10, which saves and invoices fine and then fails at claim export
// (ndis-bulk-claim.ts requires exactly 9), i.e. AFTER the service has been delivered and billed.
// Keep this in lockstep with the claim validator; they describe the same government identifier.
const NDIS_NUMBER_REGEX = NDIS_NUMBER_RE;
// AU postcode: 4 digits
const AU_POSTCODE_REGEX = /^\d{4}$/;
// AU phone (mobile or landline)
const AU_PHONE_REGEX = /^(\+?61|0)[2-478](?:[\s-]?\d){8}$/;
// Block angle brackets in free text
const SAFE_TEXT_REGEX = /^[^<>]*$/;

const optionalStr = (schema: z.ZodString) =>
  z.preprocess((v) => (typeof v === "string" ? v.trim() : v), schema.or(z.literal("")).optional().nullable());

export const clientFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters")
    .max(120, "Name is too long")
    .regex(SAFE_TEXT_REGEX, "Name cannot contain < or > characters"),
  email: optionalStr(z.string().email("Please enter a valid email address").max(255)),
  phone: optionalStr(z.string().regex(AU_PHONE_REGEX, "Enter a valid Australian phone (e.g. 0412 345 678)")),
  // Spaces/dashes are stripped before the check ("43 123 4567" is how people write it).
  ndis_number: z.preprocess(
    (v) => (typeof v === "string" ? v.replace(/[\s-]/g, "") : v),
    z.string().regex(NDIS_NUMBER_REGEX, NDIS_NUMBER_MESSAGE).or(z.literal("")).optional().nullable(),
  ),
  zip_code: optionalStr(z.string().regex(AU_POSTCODE_REGEX, "Postcode must be 4 digits")),
  date_of_birth: z
    .string()
    .optional()
    .nullable()
    .refine((val) => {
      if (!val) return true;
      const d = new Date(val);
      return !isNaN(d.getTime()) && d.getTime() < Date.now() && d.getFullYear() > 1900;
    }, "Date of birth must be a real past date"),
  // Free-text fields with XSS guard
  company: optionalStr(z.string().max(200).regex(SAFE_TEXT_REGEX, "Cannot contain < or > characters")),
  address: optionalStr(z.string().max(300).regex(SAFE_TEXT_REGEX, "Cannot contain < or > characters")),
  city: optionalStr(z.string().max(100).regex(SAFE_TEXT_REGEX, "Cannot contain < or > characters")),
  state: optionalStr(z.string().max(100)),
  primary_disability: optionalStr(z.string().max(200).regex(SAFE_TEXT_REGEX, "Cannot contain < or > characters")),
  notes: optionalStr(z.string().max(2000).regex(SAFE_TEXT_REGEX, "Cannot contain < or > characters")),
  plan_manager_email: optionalStr(z.string().email("Invalid email").max(255)),
  plan_manager_phone: optionalStr(z.string().regex(AU_PHONE_REGEX, "Enter a valid Australian phone")),
  support_coordinator_email: optionalStr(z.string().email("Invalid email").max(255)),
  support_coordinator_phone: optionalStr(z.string().regex(AU_PHONE_REGEX, "Enter a valid Australian phone")),
});

export type ClientFormData = z.infer<typeof clientFormSchema>;

export function validateClientForm(data: Record<string, unknown>) {
  return clientFormSchema.safeParse(data);
}
