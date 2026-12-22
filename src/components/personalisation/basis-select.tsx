"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Field, Select } from "@/components/ui/form-controls";
import { setPersonalisationBasisAction } from "@/lib/actions/personalisation";

export const BASIS_LABELS = {
  first_name: "First name only (no service history)",
  completed_service: "Completed service (from jobs or the customer record)",
  quote: "Previous quotation (outstanding, expired or lost)",
} as const;

/** Which verified facts every recipient must have. Changing it withdraws any approval. */
export function BasisSelect({ kind, id, basis }: { kind: "email_campaign" | "sms_campaign"; id: string; basis: keyof typeof BASIS_LABELS }) {
  const [value, setValue] = useState(basis);
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={(e) => {
      e.preventDefault();
      start(async () => {
        const r = await setPersonalisationBasisAction({ kind, id, basis: value });
        setMsg(r.ok ? (r.data.changed ? "Saved. Approval was withdrawn: review and approve again." : "No change.") : r.message);
        if (r.ok) router.refresh();
      });
    }}>
      <Field id="pz-basis" label="Every recipient must have" required className="sm:min-w-80">
        <Select id="pz-basis" value={value} onChange={(e) => setValue(e.target.value as keyof typeof BASIS_LABELS)}>
          {Object.entries(BASIS_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </Select>
      </Field>
      <Button type="submit" loading={pending} disabled={value === basis}>Save requirement</Button>
      {msg && <p role="status" className="text-sm text-muted">{msg}</p>}
    </form>
  );
}
