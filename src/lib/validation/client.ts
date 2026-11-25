import { z } from "zod";
import { MAX_COMMISSION_RATE } from "@/lib/commission";
import { CLIENT_STATUSES, INDUSTRIES, type ClientInput } from "@/lib/types/domain";
import { splitList } from "@/lib/utils";

/**
 * Domains reserved for documentation/testing by RFC 2606 / RFC 6761.
 * In demo mode, contact emails must use one of these so that real people's
 * contact details cannot be entered into an unsecured demo environment.
 */
const RESERVED_EMAIL_DOMAINS = ["example.com", "example.org", "example.net"];
const RESERVED_EMAIL_TLDS = ["example", "test", "invalid", "localhost"];

export function isFictionalEmail(email: string): boolean {
  const domain = email.trim().toLowerCase().split("@")[1];
  if (!domain) return false;
  if (RESERVED_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) return true;
  const tld = domain.split(".").pop() ?? "";
  return RESERVED_EMAIL_TLDS.includes(tld);
}

export const FICTIONAL_EMAIL_HINT =
  "Demo mode: use a fictional address ending in .example, .test, or @example.com";

/** Normalise a website: add https:// when the protocol is missing. */
export function normaliseUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function isValidWebsite(value: string): boolean {
  if (!value) return true;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname.includes(".");
  } catch {
    return false;
  }
}

/** UK-friendly phone check: digits with optional +, spaces, brackets and dashes; 10–13 digits. */
function isValidPhone(value: string): boolean {
  if (!value) return true;
  if (!/^[+\d][\d\s()-]*$/.test(value)) return false;
  const digits = value.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 13;
}

const optionalText = (max: number, label: string) =>
  z.string().trim().max(max, `${label} must be ${max} characters or fewer`);

/**
 * Raw form values as typed by the user (all strings / booleans), before
 * transformation into `ClientInput`.
 */
export const clientFormSchema = z.object({
  businessName: z
    .string()
    .trim()
    .min(2, "Enter the business name")
    .max(120, "Business name must be 120 characters or fewer"),
  contactName: z
    .string()
    .trim()
    .min(2, "Enter the main contact's name")
    .max(100, "Contact name must be 100 characters or fewer"),
  contactEmail: z
    .string()
    .trim()
    .min(1, "Enter the contact email address")
    .pipe(z.email("Enter a valid email address, like name@business.example")),
  contactPhone: z
    .string()
    .trim()
    .refine(isValidPhone, "Enter a valid UK telephone number, like 01632 960 123"),
  industry: z.enum(INDUSTRIES, "Choose an industry"),
  websiteUrl: z
    .string()
    .transform(normaliseUrl)
    .refine(isValidWebsite, "Enter a valid website address, like www.business.example"),
  businessDescription: optionalText(1000, "Business description"),
  servicesOffered: optionalText(1000, "Services offered"),
  approxDatabaseSize: z
    .string()
    .trim()
    .refine((v) => v === "" || /^\d[\d,]*$/.test(v), "Enter a whole number, like 1,500")
    .transform((v) => (v === "" ? null : Number(v.replace(/,/g, ""))))
    .refine((v) => v === null || v <= 5_000_000, "Database size looks too large — check the number"),
  commissionRate: z
    .string()
    .trim()
    .min(1, "Enter the agreed commission percentage")
    .refine((v) => /^\d+(\.\d{1,2})?$/.test(v), "Enter a percentage with up to two decimal places, like 7.5")
    .transform(Number)
    .refine((v) => v > 0 && v <= MAX_COMMISSION_RATE, `Commission must be more than 0% and no more than ${MAX_COMMISSION_RATE}%`),
  status: z.enum(CLIENT_STATUSES, "Choose a client status"),
  internalNotes: optionalText(2000, "Internal notes"),
  fictionalDataConfirmed: z.boolean(),
});

export type ClientFormValues = z.input<typeof clientFormSchema>;
export type ClientFormField = keyof ClientFormValues;
export type ClientFormErrors = Partial<Record<ClientFormField, string>>;

export const EMPTY_CLIENT_FORM: ClientFormValues = {
  businessName: "",
  contactName: "",
  contactEmail: "",
  contactPhone: "",
  industry: "" as ClientFormValues["industry"],
  websiteUrl: "",
  businessDescription: "",
  servicesOffered: "",
  approxDatabaseSize: "",
  commissionRate: "",
  status: "prospect",
  internalNotes: "",
  fictionalDataConfirmed: false,
};

export type ValidationResult =
  | { success: true; data: ClientInput }
  | { success: false; errors: ClientFormErrors };

/**
 * Validate client form values. In demo mode two extra safeguards apply:
 * the email must use a reserved fictional domain, and the user must confirm
 * that all details are fictional.
 */
export function validateClientForm(values: ClientFormValues, options: { demoMode: boolean }): ValidationResult {
  const parsed = clientFormSchema.safeParse(values);
  const errors: ClientFormErrors = {};

  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path[0] as ClientFormField | undefined;
      if (field && !errors[field]) errors[field] = issue.message;
    }
  }

  if (options.demoMode) {
    if (!errors.contactEmail && values.contactEmail.trim() && !isFictionalEmail(values.contactEmail)) {
      errors.contactEmail = FICTIONAL_EMAIL_HINT;
    }
    if (!values.fictionalDataConfirmed) {
      errors.fictionalDataConfirmed = "Confirm these details are fictional before saving in demo mode";
    }
  }

  if (!parsed.success || Object.keys(errors).length > 0) return { success: false, errors };

  const v = parsed.data;
  return {
    success: true,
    data: {
      businessName: v.businessName,
      contactName: v.contactName,
      contactEmail: v.contactEmail.toLowerCase(),
      contactPhone: v.contactPhone,
      industry: v.industry,
      websiteUrl: v.websiteUrl,
      businessDescription: v.businessDescription,
      servicesOffered: splitList(v.servicesOffered),
      approxDatabaseSize: v.approxDatabaseSize,
      commissionRate: v.commissionRate,
      status: v.status,
      internalNotes: v.internalNotes,
    },
  };
}

/** Validate a single field (used for on-blur feedback). */
export function validateClientField(
  field: ClientFormField,
  values: ClientFormValues,
  options: { demoMode: boolean },
): string | undefined {
  const result = validateClientForm(values, options);
  return result.success ? undefined : result.errors[field];
}

/** Convert a stored client back into editable form values. */
export function clientToFormValues(client: ClientInput): ClientFormValues {
  return {
    businessName: client.businessName,
    contactName: client.contactName,
    contactEmail: client.contactEmail,
    contactPhone: client.contactPhone,
    industry: client.industry,
    websiteUrl: client.websiteUrl,
    businessDescription: client.businessDescription,
    servicesOffered: client.servicesOffered.join("\n"),
    approxDatabaseSize: client.approxDatabaseSize === null ? "" : String(client.approxDatabaseSize),
    commissionRate: String(client.commissionRate),
    status: client.status,
    internalNotes: client.internalNotes,
    fictionalDataConfirmed: false,
  };
}

/**
 * Server-side validation of an already-transformed ClientInput.
 * Server Actions must never trust data from the browser, even though the
 * form validated it, so every create/update is checked again here.
 */
const clientInputSchema = z
  .object({
    businessName: z.string().trim().min(2).max(120),
    industry: z.enum(INDUSTRIES),
    contactName: z.string().trim().min(2).max(100),
    contactEmail: z.email().max(254),
    contactPhone: z.string().trim().max(30).refine(isValidPhone),
    websiteUrl: z.string().trim().max(300).refine(isValidWebsite),
    businessDescription: z.string().trim().max(1000),
    servicesOffered: z.array(z.string().trim().min(1).max(120)).max(50),
    approxDatabaseSize: z.number().int().min(0).max(5_000_000).nullable(),
    commissionRate: z
      .number()
      .gt(0)
      .max(MAX_COMMISSION_RATE)
      .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, "At most two decimal places"),
    status: z.enum(CLIENT_STATUSES),
    internalNotes: z.string().trim().max(2000),
  })
  .strict();

export function parseClientInput(value: unknown): { success: true; data: ClientInput } | { success: false; message: string } {
  const result = clientInputSchema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    return { success: false, message: `Invalid client details (${issue.path.join(".") || "input"}).` };
  }
  return { success: true, data: { ...result.data, contactEmail: result.data.contactEmail.toLowerCase() } };
}
