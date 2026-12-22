import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ArrowLeft } from "lucide-react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { RiNotReady } from "@/components/revenue-intelligence/shared";
import { ConversationList } from "@/components/conversations/conversation-list";
import { RefreshBar } from "@/components/conversations/refresh-bar";
import { ChannelBadge, ClassificationBadge, PriorityBadge, ReviewFlag, SafeText, when } from "@/components/conversations/shared";
import { ThreadActions, ThreadWorkspace } from "@/components/conversations/thread-panels";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getLiveState, getThread, listConversations, type ThreadMessage } from "@/lib/data/conversations";
import { ReconcilePanel } from "@/components/conversations/reconcile-panel";
import { cn } from "@/lib/utils";

/** NRR 07 (SMS) can take up to 55 s to answer now that it looks up each Textbee message id. */
export const maxDuration = 90;

export const metadata: Metadata = { title: "Conversation" };

export default function ConversationPage({ params }: PageProps<"/replies-leads/conversations/[id]">) {
  if (IS_DEMO_MODE) return (<><PageHeader title="Conversation" /><RiNotReady what="Conversations" /></>);
  return <Suspense fallback={<Skeleton className="h-[40rem] rounded-2xl" />}><Live params={params} /></Suspense>;
}

const STATUS_LABEL: Record<string, string> = { simulated: "Simulated: not sent", queued: "Queued", accepted: "Accepted by provider (not yet delivered)", sent: "Sent", delivered: "Delivered", failed: "Failed", uncertain: "Uncertain: check before retrying" };

function Message({ m, customer }: { m: ThreadMessage; customer: string }) {
  const out = m.direction === "outbound";
  return (
    <li className={cn("flex", out ? "justify-end" : "justify-start")}>
      <article className={cn("max-w-[92%] rounded-2xl border p-3 sm:max-w-[80%]", out ? "border-brand/20 bg-brand-50" : "border-line bg-surface")} aria-label={`${out ? "Reply" : customer} ${when(m.occurredAt)}`}>
        <header className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted">
          <ChannelBadge channel={m.channel} />
          <span className="font-semibold text-navy">{out ? (m.kind === "followup" ? "Follow-up" : "Reply") : customer}</span>
          <time dateTime={m.occurredAt}>{when(m.occurredAt)}</time>
          {out && <span className={cn("rounded-full px-2 py-0.5 font-semibold", m.status === "simulated" ? "bg-amber-50 text-amber-900" : m.status === "failed" || m.status === "uncertain" ? "bg-[#fde8e6] text-[#9f1c13]" : "bg-teal-50 text-teal-800")}>{STATUS_LABEL[m.status] ?? m.status}</span>}
        </header>
        {m.subject && <p className="mb-1 text-sm font-semibold text-navy">{m.subject}</p>}
        <SafeText text={m.body} />
        {m.quoted && <details className="mt-2 text-xs text-muted"><summary className="cursor-pointer">Earlier messages (quoted)</summary><SafeText text={m.quoted} className="mt-1 border-l-2 border-line pl-2 text-xs text-muted" /></details>}
        {(m.replyId || m.campaignId) && <p className="mt-1 text-[11px] text-muted">{m.replyId ? "Linked to the lead" : ""}{m.campaignId ? " · from the original campaign" : ""}</p>}
      </article>
    </li>
  );
}

async function Live({ params }: { params: PageProps<"/replies-leads/conversations/[id]">["params"] }) {
  const { id } = await params;
  const staff = await requireStaff();
  const isAdmin = staff.role === "owner" || staff.role === "admin";
  const [t, list, live] = await Promise.all([getThread(id), listConversations({}), getLiveState().catch(() => null)]);
  if (t === "not_ready") return (<><PageHeader title="Conversation" /><RiNotReady what="Conversations" /></>);
  if (!t) notFound();
  const canEdit = canEditClients(staff.role);
  const loadedAt = new Date().toISOString();
  return (
    <>
      <nav aria-label="Back" className="mb-3"><Link href="/replies-leads/conversations" className="inline-flex items-center gap-1 text-sm font-semibold text-brand"><ArrowLeft className="size-4" aria-hidden />All conversations</Link></nav>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_26rem] 2xl:grid-cols-[19rem_minmax(0,1fr)_27rem]">
        <aside className="hidden 2xl:block" aria-label="Other conversations">{list !== "not_ready" && <ConversationList items={list.slice(0, 40)} activeId={t.id} compact />}</aside>
        <div className="min-w-0 space-y-4">
          <header className="rounded-2xl border border-line bg-surface p-4 shadow-card">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h1 className="text-xl font-semibold text-navy">{t.customer.name}</h1>
                <p className="text-sm text-muted">{t.clientName}{t.originCampaign ? ` · ${t.originCampaign.name}` : t.originSmsCampaign ? ` · ${t.originSmsCampaign.name}` : ""}{t.subject ? ` · ${t.subject}` : ""}</p>
              </div>
              <RefreshBar loadedAt={loadedAt} />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <PriorityBadge priority={t.priority} /><ClassificationBadge value={t.lead?.classification ?? null} />
              {t.unread && <span className="text-xs font-semibold text-brand">Unread</span>}
              {t.needsReview && <ReviewFlag reason={t.reviewReason} />}
              <span className="text-xs text-muted">Qualification: {t.qualificationStatus} · Handover: {t.handoverStatus.replace(/_/g, " ")}</span>
            </div>
            <dl className="mt-3 grid gap-x-4 gap-y-1 text-xs text-muted sm:grid-cols-2">
              <div><dt className="inline font-semibold text-navy">Email: </dt><dd className="inline break-all">{t.customer.email ?? "—"}{t.optedOut.email ? " (opted out)" : ""}</dd></div>
              <div><dt className="inline font-semibold text-navy">Mobile: </dt><dd className="inline">{t.customer.mobile ?? "—"}{t.optedOut.sms ? " (opted out)" : ""}</dd></div>
              <div><dt className="inline font-semibold text-navy">Next action: </dt><dd className="inline">{t.nextAction ?? "—"}{t.nextActionDue ? ` (${when(t.nextActionDue)})` : ""}</dd></div>
              <div><dt className="inline font-semibold text-navy">Linked: </dt><dd className="inline">
                {t.links.jobs.length} job(s) · {t.links.quotations.length} quotation(s) · {t.links.opportunities.length} opportunit{t.links.opportunities.length === 1 ? "y" : "ies"}
                {" · "}<Link className="text-brand underline" href={`/customer-databases/contacts/${t.contactId}`}>customer profile</Link></dd></div>
            </dl>
            <div className="mt-3"><ThreadActions thread={t} canEdit={canEdit} isAdmin={isAdmin} /></div>
          </header>
          <nav aria-label="Jump to" className="sticky top-0 z-10 -mx-1 flex gap-1 overflow-x-auto rounded-xl bg-canvas/95 p-1 text-sm backdrop-blur xl:hidden">
            {[["#messages", "Messages"], ["#reply", "Reply"], ["#assist", "Atlas"], ["#qualify", "Qualify"], ["#handover", "Handover"], ["#notes", "Notes"]].map(([h, l]) => (
              <a key={h} href={h} className="shrink-0 rounded-lg px-3 py-1.5 font-semibold text-navy hover:bg-ice">{l}</a>))}
          </nav>
          <section id="messages" aria-label="Messages" className="rounded-2xl border border-line bg-canvas p-3">
            <ol className="space-y-3">{t.messages.map((m) => <Message key={m.id} m={m} customer={t.customer.firstName ?? "Customer"} />)}</ol>
            {t.recentReplies.filter((r) => r.status === "uncertain").map((r) => isAdmin
              ? <ReconcilePanel key={r.id} draftId={r.id} conversationId={t.id} channel={r.channel} />
              : <p key={r.id} role="alert" className="mt-2 text-sm text-[#9f1c13]">A reply&apos;s outcome is uncertain. An owner or admin must reconcile it; it won&apos;t be resent.</p>)}
          </section>
          <div className="xl:hidden"><ThreadWorkspace thread={t} canEdit={canEdit} isAdmin={isAdmin} now={loadedAt} live={live} /></div>
        </div>
        <div className="hidden min-w-0 xl:block"><ThreadWorkspace thread={t} canEdit={canEdit} isAdmin={isAdmin} now={loadedAt} live={live} /></div>
      </div>
    </>
  );
}
