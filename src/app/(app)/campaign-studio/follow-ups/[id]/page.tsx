import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { RiNotReady } from "@/components/revenue-intelligence/shared";
import { SequenceDetail } from "@/components/followups/sequence-detail";
import { SequenceEditor } from "@/components/followups/sequence-editor";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getSequence, listFollowupOrigins } from "@/lib/data/conversations";
import { getClientSender } from "@/lib/data/client-sender";
import { DAILY_RUN_HOUR_UK, registeredSenderIdentity } from "@/lib/followups/templates";
import { liveConfig } from "@/lib/live/config";

export const metadata: Metadata = { title: "Follow-up sequence" };

export default function SequencePage({ params }: PageProps<"/campaign-studio/follow-ups/[id]">) {
  if (IS_DEMO_MODE) return (<><PageHeader title="Follow-up sequence" /><RiNotReady what="Follow-ups" /></>);
  return <Suspense fallback={<Skeleton className="h-96 rounded-2xl" />}><Live params={params} /></Suspense>;
}

async function Live({ params }: { params: PageProps<"/campaign-studio/follow-ups/[id]">["params"] }) {
  const { id } = await params;
  const staff = await requireStaff();
  const seq = await getSequence(id);
  if (seq === "not_ready") return (<><PageHeader title="Follow-up sequence" /><RiNotReady what="Follow-ups" /></>);
  if (!seq) notFound();
  const canEdit = canEditClients(staff.role);
  const [origins, sender] = await Promise.all([canEdit && ["draft", "paused"].includes(seq.status) ? listFollowupOrigins(seq.clientId) : Promise.resolve([]), getClientSender(seq.clientId)]);
  // Real sending needs the server switch here AND the database switch (checked again on every claim).
  const live = liveConfig().followups;
  // The daily scheduler's UK run hour (NRR 11S runs once a day; set NRR_FOLLOWUP_RUN_HOUR_UK if its Make schedule changes).
  const h = Number(process.env.NRR_FOLLOWUP_RUN_HOUR_UK);
  const runHour = Number.isInteger(h) && h >= 0 && h <= 23 ? h : DAILY_RUN_HOUR_UK;
  return (
    <>
      <PageHeader title={seq.name} description={`Follows up ${seq.originName}. ${live ? "Sending is switched on: an approved step is sent for real." : "Sending is switched off on this server: steps can only be simulated."}`} />
      <p className="-mt-2 mb-4 text-sm"><Link href={`/campaign-studio/follow-ups?client=${seq.clientId}`} className="font-semibold text-brand underline">All follow-ups</Link>
        {" · "}<Link href={`/campaign-studio/personalisation?kind=followup_sequence&id=${seq.id}`} className="font-semibold text-brand underline" data-testid="pz-link">Preview personalised messages and exclusions</Link></p>
      <SequenceDetail seq={seq} canEdit={canEdit} live={live} runHour={runHour} now={new Date().toISOString()} />
      {origins.length > 0 && (
        <details className="mt-6"><summary className="cursor-pointer text-sm font-semibold text-navy">Edit steps and limits (withdraws approval)</summary>
          <div className="mt-3"><SequenceEditor clientId={seq.clientId} clientName={seq.clientName} origins={origins} existing={seq} senderEmail={registeredSenderIdentity(sender === "not_ready" ? null : sender)} smsSender={`${seq.clientName || "Client"} mobile`} /></div></details>
      )}
    </>
  );
}
