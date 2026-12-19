"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { MessageSquarePlus, MessageSquareText } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { EmptyState } from "@/components/ui/misc";
import { useToast } from "@/components/ui/toast";
import { createSmsCampaignAction } from "@/lib/actions/sms";
import { SMS_STATE_LABELS } from "@/lib/sms/workflow";
import { formatDateTime } from "@/lib/format";
import type { SmsCampaignSummary } from "@/lib/data/sms";
import { STATE_TONES } from "./sms-campaign-workspace";

export interface EmailCampaignOption { id: string; clientId: string; name: string }

export function SmsCampaignList({
  campaigns, clients, emailCampaigns, canCreate,
}: {
  campaigns: SmsCampaignSummary[];
  clients: { id: string; businessName: string }[];
  emailCampaigns: EmailCampaignOption[];
  canCreate: boolean;
}) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [clientId, setClientId] = useState(clients[0]?.id ?? "");
  const [name, setName] = useState("");
  const [channel, setChannel] = useState<"sms" | "email_sms">("sms");
  const [linked, setLinked] = useState("");
  const [busy, setBusy] = useState(false);
  const clientEmail = emailCampaigns.filter((e) => e.clientId === clientId);

  return (
    <div className="grid gap-6 xl:grid-cols-3">
      <div className="min-w-0 xl:col-span-2">
        <Card>
          <CardHeader title="SMS campaigns" icon={<MessageSquareText className="size-[18px]" />} />
          <CardBody>
            {campaigns.length === 0 ? (
              <EmptyState icon={<MessageSquareText className="size-6" />} title="No SMS campaigns yet" description="Create one to write a text, check who can receive it and prepare it for approval." />
            ) : (
              <ul className="divide-y divide-line">
                {campaigns.map((c) => (
                  <li key={c.id}>
                    <Link href={`/campaign-studio/sms/${c.id}`} className="flex flex-col gap-1 py-3 hover:bg-canvas sm:flex-row sm:items-center sm:justify-between sm:px-2">
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-navy">{c.name}</span>
                        <span className="block text-xs text-muted">{c.clientName} · updated {formatDateTime(c.updatedAt)}{c.linkedCampaignId ? " · with email campaign" : ""}</span>
                      </span>
                      <span className="flex flex-wrap gap-1.5">
                        {c.testMode && <Badge tone="violet">Test mode</Badge>}
                        <Badge tone={STATE_TONES[c.state]}>{SMS_STATE_LABELS[c.state]}</Badge>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>
      {canCreate && (
        <Card className="min-w-0 self-start">
          <CardHeader title="New SMS campaign" icon={<MessageSquarePlus className="size-[18px]" />} />
          <CardBody>
            <form
              className="space-y-4"
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                const r = await createSmsCampaignAction({ clientId, name, linkedCampaignId: channel === "email_sms" && linked ? linked : null });
                setBusy(false);
                if (!r.ok) { toast({ tone: "error", title: "Not created", description: r.message }); return; }
                router.push(`/campaign-studio/sms/${r.data.id}`);
              }}
            >
              <Field id={`${id}-c`} label="Client" required>
                <Select id={`${id}-c`} value={clientId} onChange={(e) => { setClientId(e.target.value); setLinked(""); }} required>
                  {clients.map((c) => <option key={c.id} value={c.id}>{c.businessName}</option>)}
                </Select>
              </Field>
              <Field id={`${id}-n`} label="Campaign name" required>
                <Input id={`${id}-n`} value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required />
              </Field>
              <fieldset className="space-y-2">
                <legend className="text-sm font-semibold text-navy">Channel</legend>
                <label className="flex items-center gap-2 text-sm"><input type="radio" name="channel" checked={channel === "sms"} onChange={() => setChannel("sms")} /> SMS only</label>
                <label className="flex items-center gap-2 text-sm"><input type="radio" name="channel" checked={channel === "email_sms"} onChange={() => setChannel("email_sms")} /> Email and SMS</label>
                <p className="text-xs text-muted">Email-only campaigns are created in the main Campaign Studio.</p>
              </fieldset>
              {channel === "email_sms" && (
                <Field id={`${id}-l`} label="Email campaign" hint={clientEmail.length ? "The SMS runs alongside this email draft; each channel has its own approval." : "This client has no email draft yet."}>
                  <Select id={`${id}-l`} value={linked} onChange={(e) => setLinked(e.target.value)} disabled={clientEmail.length === 0}>
                    <option value="">Choose…</option>
                    {clientEmail.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                  </Select>
                </Field>
              )}
              <Button type="submit" loading={busy} disabled={!clientId || !name.trim() || (channel === "email_sms" && !linked)}>Create</Button>
            </form>
          </CardBody>
        </Card>
      )}
    </div>
  );
}
