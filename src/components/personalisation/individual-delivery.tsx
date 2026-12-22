"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Select } from "@/components/ui/form-controls";
import { useAction } from "@/components/revenue-intelligence/use-action";
import { approveIndividualAction, sendIndividualBatchAction, setDeliveryModeAction } from "@/lib/actions/individual-email";

type Mode = "brevo_campaign" | "individual_personalised";
interface Summary { enabled?: boolean; paused?: boolean; approved_at?: string | null; approved_count?: number | null; approved_fingerprint?: string | null; final_recipients?: number; counts?: Record<string, number> }

/**
 * Email campaign delivery: one Brevo campaign (first name only per recipient) or
 * individually personalised emails (verified history; one email each). Owner/admin.
 */
export function IndividualDelivery({ campaignId, mode, summary, fingerprint, canManage, serverEnabled, unsubscribeReady = false }:
  { campaignId: string; mode: Mode; summary: Summary | null; fingerprint: string | null; canManage: boolean; serverEnabled: boolean; unsubscribeReady?: boolean }) {
  const { run, pending } = useAction();
  const [value, setValue] = useState<Mode>(mode);
  const counts = summary?.counts ?? {};
  const started = Object.entries(counts).some(([k, n]) => k !== "approved" && n > 0);
  const approvedCurrent = !!summary?.approved_at && summary?.approved_fingerprint === fingerprint;
  const finalN = summary?.final_recipients ?? 0;
  const blockers = [
    !serverEnabled && "The server switch NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED is off.",
    !unsubscribeReady && "Unsubscribe links aren't configured (NRR_PUBLIC_BASE_URL, NRR_UNSUBSCRIBE_SECRET).",
    summary && !summary.enabled && "The database switch (personal_email_config) is off.",
    summary?.paused && "Campaign email is paused (emergency stop).",
    mode === "individual_personalised" && !approvedCurrent && "Not approved as it is now.",
  ].filter(Boolean) as string[];
  return (
    <div className="space-y-3" data-testid="individual-delivery">
      <p className="text-sm text-muted">
        A Brevo campaign can only personalise the first name per recipient: Brevo keeps one shared contact per email address, so per-client history can&apos;t be stored there safely.
        Individually personalised emails are rendered here from each customer&apos;s verified history and sent one by one (Brevo transactional): exactly the text previewed below,
        with its own unsubscribe link. Each costs one transactional email in Brevo.
      </p>
      {canManage && !started ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field id="pz-mode" label="Delivery" required className="sm:min-w-80">
            <Select id="pz-mode" value={value} onChange={(e) => setValue(e.target.value as Mode)}>
              <option value="brevo_campaign">Brevo campaign (first name only)</option>
              <option value="individual_personalised">Individually personalised emails (verified history)</option>
            </Select>
          </Field>
          <Button variant="secondary" loading={pending} disabled={value === mode} onClick={() => run(() => setDeliveryModeAction({ campaignId, mode: value }), { success: "Delivery updated: approve again" })}>Save delivery</Button>
        </div>
      ) : <p className="text-sm"><Badge tone="navy">{mode === "individual_personalised" ? "Individually personalised emails" : "Brevo campaign (first name only)"}</Badge></p>}
      {mode === "individual_personalised" && (
        <>
          <p className="text-sm" data-testid="individual-counts">
            {finalN} recipient{finalN === 1 ? "" : "s"} can receive it now = {finalN} individual email{finalN === 1 ? "" : "s"}.
            {approvedCurrent ? ` Approved for ${summary?.approved_count} recipient${summary?.approved_count === 1 ? "" : "s"}.` : ""}
            {Object.keys(counts).length > 0 && ` Progress: ${Object.entries(counts).map(([k, n]) => `${k.replace(/_/g, " ")} ${n}`).join(", ")}.`}
          </p>
          {canManage && !started && (
            <Button variant="secondary" loading={pending} disabled={finalN < 1} onClick={() => run(() => approveIndividualAction({ campaignId, confirmedCount: finalN }), { success: (r) => `Approved for ${r.count} recipients` })}>
              {approvedCurrent ? "Approve again" : `Approve ${finalN} individual email${finalN === 1 ? "" : "s"}`}</Button>
          )}
          {blockers.length > 0
            ? <ul className="list-disc rounded-xl bg-canvas p-3 pl-7 text-xs text-muted" data-testid="individual-blockers">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
            : canManage && <Button loading={pending} onClick={() => run(() => sendIndividualBatchAction({ campaignId }), { success: (r) => `Batch: ${r.accepted} accepted, ${r.uncertain} uncertain, ${r.failed} failed, ${r.withdrawn} withdrawn${r.released ? `, ${r.released} returned to the queue` : ""}` })}>Send next batch (10)</Button>}
        </>
      )}
    </div>
  );
}
