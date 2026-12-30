/**
 * Internal customer fields that CSV columns can be mapped to, plus the
 * header aliases used to suggest mappings automatically. Suggestions are only
 * suggestions: the user reviews and confirms every mapping before import.
 */

export type ContactFieldKey =
  | "email"
  | "first_name"
  | "last_name"
  | "full_name"
  | "customer_reference"
  | "phone"
  | "mobile"
  | "previous_service"
  | "previous_category"
  | "customer_type"
  | "last_purchase_date"
  | "notes"
  | "marketing_consent"
  | "consent_date"
  | "consent_source"
  | "marketing_preference"
  | "last_marketing_contact_date"
  | "sms_marketing_consent"
  | "sms_consent_date"
  | "postcode"
  | "next_service_due"
  | "last_completed_service"
  | "last_service_date"
  | "customer_value"
  | "quote_reference";

/** What to do with a CSV column. */
export type ColumnTarget = ContactFieldKey | "__additional" | "__ignore";

export interface ContactFieldDef {
  key: ContactFieldKey;
  label: string;
  description: string;
  kind: "email" | "text" | "date" | "consent" | "money";
  maxLength?: number;
  aliases: string[];
}

export const CONTACT_FIELDS: ContactFieldDef[] = [
  { key: "email", label: "Email address", description: "One per customer. Customers without one can be kept by telephone.", kind: "email", aliases: ["email", "emailaddress", "e-mail", "customeremail", "mail", "emailaddr", "contactemail", "clientemail", "emails"] },
  { key: "first_name", label: "First name", description: "", kind: "text", maxLength: 100, aliases: ["firstname", "forename", "givenname", "first"] },
  { key: "last_name", label: "Last name", description: "", kind: "text", maxLength: 100, aliases: ["lastname", "surname", "familyname", "last"] },
  { key: "full_name", label: "Full name (split into first/last)", description: "Used when there is a single name column.", kind: "text", maxLength: 200, aliases: ["name", "customername", "fullname", "clientname", "contactname", "customer", "client", "contact"] },
  { key: "customer_reference", label: "Customer reference", description: "The client's own ID for the customer.", kind: "text", maxLength: 100, aliases: ["customerref", "customerreference", "customerid", "reference", "ref", "accountnumber", "accountno", "customernumber", "clientid", "id", "customerno", "accountref", "custref", "customercode", "clientref", "clientreference", "accountid", "custno", "customerid"] },
  { key: "phone", label: "Telephone", description: "", kind: "text", maxLength: 40, aliases: ["phone", "telephone", "tel", "phonenumber", "contactnumber", "telephonenumber", "phoneno", "telno", "landline", "homephone", "homenumber", "workphone"] },
  { key: "mobile", label: "Mobile number (SMS)", description: "A mobile that can receive texts. Having a mobile never means the customer can be sent marketing texts.", kind: "text", maxLength: 40, aliases: ["mobile", "mobilenumber", "mobilephone", "mobileno", "mob", "mobno", "cell", "cellphone", "cellnumber", "smsnumber", "textnumber", "mobileforsms", "smsmobile", "sms", "textmobile", "mobilenumbersms", "personalmobile", "mobiletelephone", "mobilephonenumber"] },
  { key: "previous_service", label: "Previous service or product", description: "What they bought or had done.", kind: "text", maxLength: 200, aliases: ["lastjob", "service", "lastservice", "previousservice", "jobtype", "product", "lastproduct", "treatment", "servicetype", "lastpurchaseitem", "previousproduct", "job", "previouswork", "workdone", "lastwork", "services", "servicesprovided", "jobdescription", "itempurchased", "treatmenttype", "purchase", "lastworkdone"] },
  { key: "previous_category", label: "Purchase category", description: "Broad category of the last purchase.", kind: "text", maxLength: 120, aliases: ["category", "servicecategory", "productcategory", "purchasecategory", "previouscategory", "jobcategory"] },
  { key: "customer_type", label: "Customer type", description: "e.g. Residential, Commercial, New, Returning.", kind: "text", maxLength: 60, aliases: ["customertype", "type", "accounttype", "clienttype"] },
  { key: "last_purchase_date", label: "Last purchase date", description: "Never estimated: blank if unknown.", kind: "date", aliases: ["lastpurchase", "lastpurchasedate", "lastvisit", "lastappointment", "lastjobdate", "lastorderdate", "lastbooking", "purchasedate", "lastvisitdate", "jobdate", "lastinvoice", "lastinvoicedate", "invoicedate", "lastorder", "lastworkdate", "datelastseen", "lastseen"] },
  { key: "notes", label: "Customer notes", description: "", kind: "text", maxLength: 2000, aliases: ["notes", "note", "comments", "comment", "customernotes"] },
  { key: "marketing_consent", label: "Marketing consent status", description: "e.g. Yes / No / Unsubscribed / Soft opt-in.", kind: "consent", aliases: ["marketingconsent", "consent", "optin", "marketingoptin", "emailconsent", "subscribed", "marketing", "marketingstatus", "emailoptin", "newsletter", "emailmarketing", "consentstatus"] },
  { key: "consent_date", label: "Consent date", description: "", kind: "date", aliases: ["consentdate", "optindate", "dateofconsent", "consentgiven", "subscribeddate"] },
  { key: "consent_source", label: "Consent source", description: "Where consent was collected.", kind: "text", maxLength: 300, aliases: ["consentsource", "optinsource", "signupsource", "source", "leadsource"] },
  { key: "marketing_preference", label: "Marketing preference", description: "", kind: "text", maxLength: 300, aliases: ["marketingpreference", "preferences", "contactpreference", "preference", "communicationpreference"] },
  { key: "sms_marketing_consent", label: "SMS marketing consent", description: "e.g. Yes / No / STOP. Never verified from a file: it needs review.", kind: "consent", aliases: ["smsconsent", "smsoptin", "textconsent", "textoptin", "smsmarketing", "textmarketing", "smsmarketingconsent", "smspermission", "textpermission", "smsoptout"] },
  { key: "sms_consent_date", label: "SMS consent date", description: "", kind: "date", aliases: ["smsconsentdate", "smsoptindate", "textconsentdate"] },
  { key: "postcode", label: "Postcode", description: "Used for location filters.", kind: "text", maxLength: 10, aliases: ["postcode", "postalcode", "zip", "zipcode", "post", "pc"] },
  { key: "next_service_due", label: "Next service due", description: "Future dates are allowed here.", kind: "date", aliases: ["nextservice", "nextservicedue", "nextservicedate", "servicedue", "duedate", "renewaldate", "nextdue", "nextvisit", "nextappointmentdue", "motdue"] },
  { key: "last_completed_service", label: "Last completed service", description: "Work actually completed (e.g. \"annual boiler service\"). Used in personalised messages; never a quotation.", kind: "text", maxLength: 200, aliases: ["lastcompletedservice", "completedservice", "servicecompleted", "lastjob", "lastjobdescription", "workcompleted", "lastworkcompleted", "lastservicecompleted"] },
  { key: "last_service_date", label: "Last service date", description: "When that work was completed. Never estimated: blank if unknown.", kind: "date", aliases: ["lastservicedate", "lastserviced", "servicedate", "dateoflastservice", "lastservice", "servicecompleteddate", "servicecompleted", "jobcompleteddate", "completeddate", "datecompleted", "previousservicedate", "lastservicedon"] },
  { key: "customer_value", label: "Historical customer value (£)", description: "Total the customer has spent, if known. Blank stays unknown, never £0.", kind: "money", aliases: ["totalspend", "lifetimevalue", "ltv", "customervalue", "totalspent", "totalvalue", "spend", "revenue", "historicalvalue"] },
  { key: "quote_reference", label: "Outstanding quotation reference", description: "Separate several with commas or semicolons.", kind: "text", maxLength: 500, aliases: ["quote", "quoteref", "quotereference", "quotationref", "quotation", "quotationreference", "quoteno", "quotenumber", "estimateref", "estimate", "outstandingquote", "openquote"] },
  { key: "last_marketing_contact_date", label: "Last marketing contact date", description: "Only if the client actually knows it.", kind: "date", aliases: ["lastmarketingcontact", "lastemailed", "lastcontacted", "lastcontactdate", "lastmarketingemail", "lastemaildate", "lastcampaigndate"] },
];

export const FIELD_BY_KEY = Object.fromEntries(CONTACT_FIELDS.map((f) => [f.key, f])) as Record<ContactFieldKey, ContactFieldDef>;

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Per import. One import is committed in a single transaction, so it stays within the database time limit. */
export const MAX_ROWS = 5_000;
export const MAX_COLUMNS = 100;
/** Rows in the file including blank lines (keeps spreadsheet row numbers within range). */
export const MAX_FILE_ROWS = 10_000;
export const MAX_ADDITIONAL_FIELDS = 20;
export const IMPORT_BATCH_SIZE = 500;

export function normaliseHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Suggest a target for each header. Each internal field is suggested at most
 * once (first matching column wins); everything else defaults to "ignore" so
 * nothing is imported without the user choosing it.
 */
export function suggestMapping(headers: string[]): ColumnTarget[] {
  const used = new Set<ContactFieldKey>();
  const exact = headers.map((h) => {
    const n = normaliseHeader(h);
    const field = CONTACT_FIELDS.find((f) => !used.has(f.key) && f.aliases.includes(n));
    if (field) used.add(field.key);
    return field?.key ?? null;
  });
  // Second pass: looser "contains" matches for headers like "Customer Email Address".
  return exact.map((target, i): ColumnTarget => {
    if (target) return target;
    const n = normaliseHeader(headers[i]);
    if (!used.has("email") && n.includes("email")) {
      used.add("email");
      return "email";
    }
    if (!used.has("last_service_date") && /service/.test(n) && /(last|previous|date|completed)/.test(n) && !/(next|due)/.test(n)) {
      used.add("last_service_date");
      return "last_service_date";
    }
    if (!used.has("last_purchase_date") && /(last|previous).*(date|visit|purchase|job)/.test(n) && !n.includes("marketing") && !n.includes("contact")) {
      used.add("last_purchase_date");
      return "last_purchase_date";
    }
    return "__ignore";
  });
}

export interface MappingProblem {
  code: "no_email" | "duplicate_target" | "name_conflict";
  message: string;
}

export function checkMapping(mapping: ColumnTarget[]): MappingProblem[] {
  const problems: MappingProblem[] = [];
  const counts = new Map<ColumnTarget, number>();
  for (const t of mapping) counts.set(t, (counts.get(t) ?? 0) + 1);
  if (!counts.has("email") && !counts.has("phone") && !counts.has("mobile")) {
    problems.push({ code: "no_email", message: "Choose which column contains the email address (or, if the file has no emails, the telephone or mobile number)." });
  }
  for (const [t, n] of counts) {
    if (t !== "__ignore" && t !== "__additional" && n > 1) {
      problems.push({ code: "duplicate_target", message: `"${FIELD_BY_KEY[t].label}" is mapped from ${n} columns. Map each field from one column only.` });
    }
  }
  if (counts.has("full_name") && (counts.has("first_name") || counts.has("last_name"))) {
    problems.push({ code: "name_conflict", message: "Use either a full-name column or first/last name columns, not both." });
  }
  return problems;
}
