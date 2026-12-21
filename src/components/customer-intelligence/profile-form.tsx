"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { saveContactIntelAction } from "@/lib/actions/customer-intelligence";
import { useAction } from "@/components/revenue-intelligence/use-action";

export function ContactIntelForm({ contactId, intel, staff, canEdit }: {
  contactId: string;
  intel: { tags: string[]; assigned_to: string | null; next_action: string | null; next_action_on: string | null; notes: string | null } | null;
  staff: { id: string; name: string }[];
  canEdit: boolean;
}) {
  const [f, setF] = useState({ tags: (intel?.tags ?? []).join(", "), assigned: intel?.assigned_to ?? "", next: intel?.next_action ?? "", nextOn: intel?.next_action_on ?? "", notes: intel?.notes ?? "" });
  const { run, pending, error } = useAction();
  return (
    <form className="grid gap-3" onSubmit={(e) => {
      e.preventDefault();
      run(() => saveContactIntelAction({ contactId, tags: f.tags.split(",").map((t) => t.trim()).filter(Boolean), assignedTo: f.assigned || null, nextAction: f.next || null, nextActionOn: f.nextOn || null, notes: f.notes || null }), { success: "Saved" });
    }}>
      <Field id="ci-tags" label="Tags" hint="Comma-separated; usable in segments"><Input id="ci-tags" disabled={!canEdit} value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} /></Field>
      <Field id="ci-assigned" label="Assigned to"><Select id="ci-assigned" disabled={!canEdit} value={f.assigned} onChange={(e) => setF({ ...f, assigned: e.target.value })}><option value="">Unassigned</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
      <Field id="ci-next" label="Next action"><Input id="ci-next" disabled={!canEdit} value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} maxLength={300} /></Field>
      <Field id="ci-next-on" label="By"><Input id="ci-next-on" type="date" disabled={!canEdit} value={f.nextOn} onChange={(e) => setF({ ...f, nextOn: e.target.value })} /></Field>
      <Field id="ci-notes" label="Notes"><Textarea id="ci-notes" rows={3} disabled={!canEdit} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} maxLength={4000} /></Field>
      {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
      {canEdit && <Button type="submit" size="sm" className="justify-self-start" loading={pending}>Save</Button>}
    </form>
  );
}
