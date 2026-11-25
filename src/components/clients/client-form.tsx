"use client";

import { useRouter } from "next/navigation";
import { Briefcase, CircleAlert, FlaskConical, Handshake, NotebookPen, UserRound } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input, Select, Textarea, describedBy } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import type { ClientRepository } from "@/lib/data/client-repository";
import {
  EMPTY_CLIENT_FORM,
  FICTIONAL_EMAIL_HINT,
  clientToFormValues,
  validateClientField,
  validateClientForm,
  type ClientFormErrors,
  type ClientFormField,
  type ClientFormValues,
} from "@/lib/validation/client";
import { CLIENT_STATUSES, CLIENT_STATUS_LABELS, INDUSTRIES, type Client } from "@/lib/types/domain";

interface ClientFormProps {
  repository: ClientRepository;
  /** Demo mode adds the fictional-data safeguards (reserved email domains + confirmation). */
  demoMode: boolean;
  /** Present when editing an existing client. */
  client?: Client;
}

const FIELD_ORDER: ClientFormField[] = [
  "businessName", "industry", "websiteUrl", "businessDescription", "servicesOffered",
  "contactName", "contactEmail", "contactPhone",
  "approxDatabaseSize", "commissionRate", "status", "internalNotes", "fictionalDataConfirmed",
];

const FIELD_LABELS: Record<ClientFormField, string> = {
  businessName: "Business name",
  industry: "Industry",
  websiteUrl: "Website URL",
  businessDescription: "Business description",
  servicesOffered: "Services offered",
  contactName: "Main contact name",
  contactEmail: "Contact email",
  contactPhone: "Contact telephone",
  approxDatabaseSize: "Approximate database size",
  commissionRate: "Agreed commission",
  status: "Client status",
  internalNotes: "Internal notes",
  fictionalDataConfirmed: "Fictional data confirmation",
};

export function ClientForm({ repository, client, demoMode }: ClientFormProps) {
  const IS_DEMO_MODE = demoMode;
  const router = useRouter();
  const { toast } = useToast();
  const formId = useId();
  const id = (field: ClientFormField) => `${formId}-${field}`;
  const isEdit = Boolean(client);
  const isArchived = client?.status === "archived";

  const [values, setValues] = useState<ClientFormValues>(() => (client ? clientToFormValues(client) : EMPTY_CLIENT_FORM));
  const [errors, setErrors] = useState<ClientFormErrors>({});
  const [touched, setTouched] = useState<Partial<Record<ClientFormField, boolean>>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const summaryRef = useRef<HTMLDivElement>(null);

  // Next.js (Cache Components) keeps recently visited pages mounted but hidden.
  // After a successful save, reset the form when it is hidden so that the next
  // visit to "Add client" starts empty rather than showing the last client.
  // Unsaved drafts are deliberately preserved.
  const resetOnHide = useRef(false);
  useLayoutEffect(() => {
    return () => {
      if (!resetOnHide.current) return;
      resetOnHide.current = false;
      setValues(client ? clientToFormValues(client) : EMPTY_CLIENT_FORM);
      setErrors({});
      setTouched({});
      setSubmitting(false);
      setSubmitError(null);
    };
  }, [client]);


  const opts = { demoMode: IS_DEMO_MODE };

  function setField<K extends ClientFormField>(field: K, value: ClientFormValues[K]) {
    const next = { ...values, [field]: value };
    setValues(next);
    // Re-validate a field live once the user has left it or after a submit attempt.
    if (touched[field] || errors[field]) {
      setErrors((e) => ({ ...e, [field]: validateClientField(field, next, opts) }));
    }
  }

  function onBlur(field: ClientFormField) {
    setTouched((t) => ({ ...t, [field]: true }));
    setErrors((e) => ({ ...e, [field]: validateClientField(field, values, opts) }));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitError(null);
    const result = validateClientForm(values, opts);
    if (!result.success) {
      setErrors(result.errors);
      setTouched(Object.fromEntries(FIELD_ORDER.map((f) => [f, true])));
      // Move focus to the error summary so screen-reader and keyboard users hear it.
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      const saved = client ? await repository.update(client.id, result.data) : await repository.create(result.data);
      resetOnHide.current = true;
      toast({
        tone: "success",
        title: isEdit ? "Client updated" : "Client added",
        description: demoMode ? `${saved.businessName} was saved to this browser's demo data.` : `${saved.businessName} was saved.`,
      });
      router.push(`/clients/${saved.id}`);
    } catch (err) {
      setSubmitting(false);
      setSubmitError(err instanceof Error ? err.message : "Something went wrong while saving. Please try again.");
    }
  }

  const errorList = FIELD_ORDER.filter((f) => errors[f]);
  const ctl = (field: ClientFormField, hasHint = false) => ({
    id: id(field),
    name: field,
    onBlur: () => onBlur(field),
    ...describedBy(id(field), errors[field], hasHint),
  });

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-6">
      {errorList.length > 0 && (
        <div
          ref={summaryRef}
          tabIndex={-1}
          role="alert"
          className="rounded-2xl border border-[#f3c4bf] bg-[#fef3f2] p-4 outline-none focus-visible:ring-4 focus-visible:ring-[#d1453b]/20"
        >
          <p className="flex items-center gap-2 font-semibold text-[#912018]">
            <CircleAlert className="size-4" aria-hidden />
            Please fix {errorList.length === 1 ? "1 problem" : `${errorList.length} problems`} before saving
          </p>
          <ul className="mt-2 space-y-1 pl-6 text-sm text-[#912018]">
            {errorList.map((f) => (
              <li key={f} className="list-disc">
                <a href={`#${id(f)}`} className="underline underline-offset-2 hover:no-underline">
                  {FIELD_LABELS[f]}
                </a>
                : {errors[f]}
              </li>
            ))}
          </ul>
        </div>
      )}

      {submitError && (
        <div role="alert" className="rounded-2xl border border-[#f3c4bf] bg-[#fef3f2] p-4 text-sm text-[#912018]">
          {submitError}
        </div>
      )}

      <FormSection icon={<Briefcase className="size-[18px]" />} title="Business details" description="Who the client is and what they sell.">
        <Field id={id("businessName")} label="Business name" required error={errors.businessName} className="md:col-span-2">
          <Input {...ctl("businessName")} value={values.businessName} onChange={(e) => setField("businessName", e.target.value)} autoComplete="organization" placeholder="e.g. Harbourview Plumbing Ltd" />
        </Field>
        <Field id={id("industry")} label="Industry" required error={errors.industry}>
          <Select {...ctl("industry")} value={values.industry} onChange={(e) => setField("industry", e.target.value as ClientFormValues["industry"])}>
            <option value="" disabled>
              Choose an industry
            </option>
            {INDUSTRIES.map((i) => (
              <option key={i} value={i}>
                {i}
              </option>
            ))}
          </Select>
        </Field>
        <Field id={id("websiteUrl")} label="Website URL" error={errors.websiteUrl} hint="https:// is added automatically if missing.">
          <Input {...ctl("websiteUrl", true)} value={values.websiteUrl} onChange={(e) => setField("websiteUrl", e.target.value)} inputMode="url" autoComplete="url" placeholder="www.business.example" />
        </Field>
        <Field id={id("businessDescription")} label="Business description" error={errors.businessDescription} className="md:col-span-2">
          <Textarea {...ctl("businessDescription")} value={values.businessDescription} onChange={(e) => setField("businessDescription", e.target.value)} rows={3} placeholder="A short overview of the business, its customers and its area." />
        </Field>
        <Field id={id("servicesOffered")} label="Services offered" error={errors.servicesOffered} hint="One per line, or separated by commas." className="md:col-span-2">
          <Textarea {...ctl("servicesOffered", true)} value={values.servicesOffered} onChange={(e) => setField("servicesOffered", e.target.value)} rows={3} placeholder={"Annual servicing\nInstallations\nRepairs"} />
        </Field>
      </FormSection>

      <FormSection icon={<UserRound className="size-[18px]" />} title="Main contact" description="The person Nexai speaks with about campaigns and results.">
        <Field id={id("contactName")} label="Main contact name" required error={errors.contactName}>
          <Input {...ctl("contactName")} value={values.contactName} onChange={(e) => setField("contactName", e.target.value)} autoComplete="off" placeholder="e.g. Alex Morgan" />
        </Field>
        <Field id={id("contactEmail")} label="Contact email" required error={errors.contactEmail} hint={IS_DEMO_MODE ? FICTIONAL_EMAIL_HINT : undefined}>
          <Input {...ctl("contactEmail", IS_DEMO_MODE)} type="email" value={values.contactEmail} onChange={(e) => setField("contactEmail", e.target.value)} inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder={IS_DEMO_MODE ? "name@business.example" : "name@business.co.uk"} />
        </Field>
        <Field id={id("contactPhone")} label="Contact telephone" error={errors.contactPhone} hint={IS_DEMO_MODE ? "Demo tip: use fictional numbers such as 01632 960 000 or 07700 900 000." : undefined}>
          <Input {...ctl("contactPhone", IS_DEMO_MODE)} type="tel" value={values.contactPhone} onChange={(e) => setField("contactPhone", e.target.value)} inputMode="tel" autoComplete="off" placeholder="01632 960 123" />
        </Field>
      </FormSection>

      <FormSection icon={<Handshake className="size-[18px]" />} title="Commercial terms" description="The agreement Nexai works under for this client.">
        <Field id={id("approxDatabaseSize")} label="Approximate database size" error={errors.approxDatabaseSize} hint="Number of past customers the business holds.">
          <Input {...ctl("approxDatabaseSize", true)} value={values.approxDatabaseSize} onChange={(e) => setField("approxDatabaseSize", e.target.value)} inputMode="numeric" placeholder="e.g. 1,500" />
        </Field>
        <Field id={id("commissionRate")} label="Agreed commission (%)" required error={errors.commissionRate} hint="Percentage of qualifying, verified sales. Up to 50%.">
          <div className="relative">
            <Input {...ctl("commissionRate", true)} value={values.commissionRate} onChange={(e) => setField("commissionRate", e.target.value)} inputMode="decimal" placeholder="10" className="pr-9" />
            <span className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-sm font-semibold text-muted" aria-hidden>
              %
            </span>
          </div>
        </Field>
        <Field
          id={id("status")}
          label="Client status"
          required
          error={errors.status}
          hint={isArchived ? "This client is archived. Restore it from the client page to change its status." : "Archiving is done from the client page."}
        >
          <Select {...ctl("status", true)} value={values.status} disabled={isArchived} onChange={(e) => setField("status", e.target.value as ClientFormValues["status"])}>
            {CLIENT_STATUSES.filter((s) => s !== "archived" || isArchived).map((s) => (
              <option key={s} value={s}>
                {CLIENT_STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
        </Field>
      </FormSection>

      <FormSection icon={<NotebookPen className="size-[18px]" />} title="Internal notes" description="Visible to Nexai staff only. Never shared with the client or their customers.">
        <Field id={id("internalNotes")} label="Internal notes" error={errors.internalNotes} className="md:col-span-2">
          <Textarea {...ctl("internalNotes")} value={values.internalNotes} onChange={(e) => setField("internalNotes", e.target.value)} rows={4} placeholder="Preferences, agreements, reminders…" />
        </Field>
      </FormSection>

      {IS_DEMO_MODE && (
        <div className="rounded-2xl border border-[#f1d9a6] bg-[#fff8ea] p-4 sm:p-5">
          <div className="flex gap-3">
            <FlaskConical className="mt-0.5 size-5 shrink-0 text-[#b26a00]" aria-hidden />
            <div className="min-w-0">
              <p className="font-semibold text-[#6b3d00]">Demo mode safeguard</p>
              <p className="mt-1 text-sm leading-relaxed text-[#7a4a0a]">
                There is no secure database yet. Records are stored in this browser&apos;s local storage only. Enter fictional details only.
              </p>
              <label htmlFor={id("fictionalDataConfirmed")} className="mt-3 flex min-h-11 cursor-pointer items-start gap-3 text-sm font-medium text-[#4a2a00]">
                <input
                  id={id("fictionalDataConfirmed")}
                  type="checkbox"
                  checked={values.fictionalDataConfirmed}
                  onChange={(e) => setField("fictionalDataConfirmed", e.target.checked)}
                  {...describedBy(id("fictionalDataConfirmed"), errors.fictionalDataConfirmed)}
                  className="mt-0.5 size-5 shrink-0 cursor-pointer rounded border-line-strong accent-brand"
                />
                I confirm these details are fictional and contain no real client or customer information.
              </label>
              {errors.fictionalDataConfirmed && (
                <p id={`${id("fictionalDataConfirmed")}-error`} className="mt-1 flex items-center gap-1.5 text-xs font-medium text-[#b42318]">
                  <CircleAlert className="size-3.5" aria-hidden />
                  {errors.fictionalDataConfirmed}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-col-reverse gap-2 border-t border-line pt-6 sm:flex-row sm:justify-end">
        <ButtonLink href={client ? `/clients/${client.id}` : "/clients"} variant="secondary" aria-disabled={submitting || undefined}>
          Cancel
        </ButtonLink>
        <Button type="submit" loading={submitting} size="md">
          {submitting ? "Saving…" : isEdit ? "Save changes" : "Add client"}
        </Button>
      </div>
    </form>
  );
}

function FormSection({ icon, title, description, children }: { icon: ReactNode; title: string; description: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <Card>
      <section aria-labelledby={headingId} className="grid gap-6 p-5 sm:p-6 lg:grid-cols-[minmax(0,15rem)_1fr] lg:gap-10">
        <div className="flex items-start gap-3 lg:flex-col">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-ice text-brand" aria-hidden>
            {icon}
          </span>
          <div>
            <h2 id={headingId} className="text-[15px] font-semibold text-navy">
              {title}
            </h2>
            <p className="mt-0.5 text-sm leading-relaxed text-muted">{description}</p>
          </div>
        </div>
        <div className="grid gap-5 md:grid-cols-2">{children}</div>
      </section>
    </Card>
  );
}
