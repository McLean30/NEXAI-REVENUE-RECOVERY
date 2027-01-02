import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { Badge } from "@/components/ui/badge";
import { RiNotReady } from "@/components/revenue-intelligence/shared";
import { ClientPicker } from "@/components/customer-intelligence/shared";
import { resolveClient } from "@/components/customer-intelligence/page-utils";
import { SequenceEditor } from "@/components/followups/sequence-editor";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { listFollowupOrigins, listSequences } from "@/lib/data/conversations";
import { getClientSender } from "@/lib/data/client-sender";
import { registeredSenderIdentity } from "@/lib/followups/templates";

export const metadata: Metadata = { title: "Follow-ups" };

export default function FollowupsPage({ searchParams }: PageProps<"/campaign-studio/follow-ups">) {
  return (
    <>
      <PageHeader title="Non-responder follow-ups" description="Follow up customers who didn't respond to a sent campaign: by default on Day 4 and Day 8 after the original email. You approve the exact steps, timings and audience in advance; any reply, unsubscribe or STOP stops the remaining steps." />
      <p className="-mt-2 mb-4 text-sm"><Link href="/campaign-studio" className="font-semibold text-brand underline">Back to Campaign Studio</Link></p>
      {IS_DEMO_MODE ? <RiNotReady what="Follow-ups" /> : <Suspense fallback={<Skeleton className="h-96 rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>}
    </>
  );
}

async function Live({ searchParams }: { searchParams: PageProps<"/campaign-studio/follow-ups">["searchParams"] }) {
  const staff = await requireStaff();
  const { clients, client } = await resolveClient((await searchParams).client);
  if (!client) return <p className="text-sm text-muted">Add a client first.</p>;
  const [seqs, origins, sender] = await Promise.all([listSequences(client.id), listFollowupOrigins(client.id), getClientSender(client.id)]);
  if (seqs === "not_ready") return <RiNotReady what="Follow-ups" />;
  return (
    <div className="space-y-6">
      <ClientPicker action="/campaign-studio/follow-ups" clients={clients} clientId={client.id} />
      <section aria-labelledby="seq-h">
        <h2 id="seq-h" className="mb-2 text-[15px] font-semibold text-navy">Sequences</h2>
        {seqs.length === 0 ? <p className="rounded-2xl border border-line bg-surface p-4 text-sm text-muted">No follow-up sequences. By default nothing follows up.</p> : (
          <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-card">
            {seqs.map((s) => (
              <li key={s.id}><Link href={`/campaign-studio/follow-ups/${s.id}`} className="flex flex-wrap items-center gap-2 px-4 py-3 hover:bg-ice/60">
                <span className="font-semibold text-navy">{s.name}</span><Badge tone={s.status === "active" ? "teal" : s.status === "draft" ? "slate" : "amber"}>{s.status}</Badge>
                <span className="text-xs text-muted">after {s.originName} · v{s.version}{s.approvedVersion === s.version ? " (approved)" : ""}</span>
                <span className="ml-auto text-xs text-muted">{Object.entries(s.counts).map(([k, v]) => `${v} ${k}`).join(" · ") || "no customers yet"}</span>
              </Link></li>))}
          </ul>
        )}
      </section>
      {canEditClients(staff.role) && (
        <section aria-labelledby="new-h">
          <h2 id="new-h" className="mb-2 text-[15px] font-semibold text-navy">New sequence</h2>
          <SequenceEditor clientId={client.id} clientName={client.name} origins={origins} existing={null} senderEmail={registeredSenderIdentity(sender === "not_ready" ? null : sender)} smsSender={`${client.name} mobile`} />
        </section>
      )}
    </div>
  );
}
