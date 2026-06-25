import { z } from "zod";

// AU NDIS number: 10 digits starting with "43"
const NDIS_NUMBER_REGEX = /^43\d{8}$/;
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
  ndis_number: optionalStr(
    z.string().regex(NDIS_NUMBER_REGEX, "NDIS number must be 10 digits starting with 43"),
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
