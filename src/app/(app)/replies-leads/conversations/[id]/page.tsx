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
import { ThreadActions, ThreadInbox } from "@/components/conversations/thread-panels";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getLiveState, getThread, listConversations, type ThreadMessage } from "@/lib/data/conversations";
import { ReconcilePanel } from "@/components/conversations/reconcile-panel";
import { cn } from "@/lib/utils";
import { isPlaceholderText } from "@/lib/conversations/placeholder";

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
        {!out && isPlaceholderText(m.body)
          ? <p role="note" className="rounded-xl bg-amber-50 p-2 text-sm text-amber-900">The text of this email wasn&apos;t captured, so it hasn&apos;t been read or analysed. Open the email in Outlook; when it is captured again its text appears here.</p>
          : <SafeText text={m.body} />}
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
  const customer = t.customer.firstName ?? "Customer";
  // The latest messages are shown straight away; older ones are one tap away (the customer's words come first).
  const RECENT = 4;
  const older = t.messages.slice(0, Math.max(0, t.messages.length - RECENT));
  const recent = t.messages.slice(-RECENT);
  const messages = (
    <section id="messages" aria-label="Messages" className="rounded-2xl border border-line bg-canvas p-3">
      {older.length > 0 && (
        <details className="mb-3">
          <summary className="min-h-11 cursor-pointer rounded-xl px-2 py-2 text-sm font-semibold text-brand">Show {older.length} earlier message{older.length === 1 ? "" : "s"}</summary>
          <ol className="mt-2 space-y-3">{older.map((m) => <Message key={m.id} m={m} customer={customer} />)}</ol>
        </details>
      )}
      <ol className="space-y-3">{recent.map((m) => <Message key={m.id} m={m} customer={customer} />)}</ol>
      {t.messages.length === 0 && <p className="p-2 text-sm text-muted">No messages yet.</p>}
      {t.recentReplies.filter((r) => r.status === "uncertain").map((r) => isAdmin
        ? <ReconcilePanel key={r.id} draftId={r.id} conversationId={t.id} channel={r.channel} />
        : <p key={r.id} role="alert" className="mt-2 text-sm text-[#9f1c13]">A reply&apos;s outcome is uncertain. An owner or admin must reconcile it; it won&apos;t be resent.</p>)}
    </section>
  );
  const details = (
    <div className="space-y-3">
      <dl className="grid gap-x-4 gap-y-1 text-sm text-muted sm:grid-cols-2">
        <div><dt className="inline font-semibold text-navy">Email: </dt><dd className="inline break-all">{t.customer.email ?? "—"}{t.optedOut.email ? " (opted out)" : ""}</dd></div>
        <div><dt className="inline font-semibold text-navy">Mobile: </dt><dd className="inline">{t.customer.mobile ?? "—"}{t.optedOut.sms ? " (opted out)" : ""}</dd></div>
        <div><dt className="inline font-semibold text-navy">Campaign: </dt><dd className="inline">{t.originCampaign?.name ?? t.originSmsCampaign?.name ?? "Not linked to a campaign"}</dd></div>
        <div><dt className="inline font-semibold text-navy">Next action: </dt><dd className="inline">{t.nextAction ?? "—"}{t.nextActionDue ? ` (${when(t.nextActionDue)})` : ""}</dd></div>
        <div className="sm:col-span-2"><dt className="inline font-semibold text-navy">Linked: </dt><dd className="inline">
          {t.links.jobs.length} job(s) · {t.links.quotations.length} quotation(s) · {t.links.opportunities.length} opportunit{t.links.opportunities.length === 1 ? "y" : "ies"}
          {" · "}<Link className="text-brand underline" href={`/customer-databases/contacts/${t.contactId}`}>customer profile</Link></dd></div>
      </dl>
      <ThreadActions thread={t} canEdit={canEdit} isAdmin={isAdmin} />
    </div>
  );
  return (
    <>
      <div className="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)] 2xl:grid-cols-[20rem_minmax(0,1fr)]">
        <aside className="hidden max-h-[calc(100vh-7rem)] overflow-y-auto lg:sticky lg:top-4 lg:block" aria-label="Inbox">
          {list !== "not_ready" && <ConversationList items={list.slice(0, 60)} activeId={t.id} compact />}
        </aside>
        <div className="min-w-0 space-y-4">
          <header className="rounded-2xl border border-line bg-surface p-3 shadow-card sm:p-4">
            <div className="flex items-start gap-2">
              <Link href="/replies-leads/conversations" className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-xl px-2 text-sm font-semibold text-brand hover:bg-ice lg:hidden" aria-label="Back to the inbox">
                <ArrowLeft className="size-4" aria-hidden />Inbox
              </Link>
              <div className="min-w-0 flex-1">
                <h1 className="truncate text-lg font-semibold text-navy sm:text-xl">{t.customer.name}</h1>
                <p className="truncate text-sm text-muted">{t.subject ?? t.originCampaign?.name ?? t.originSmsCampaign?.name ?? "Conversation"} · {t.clientName}</p>
              </div>
              <div className="hidden sm:block"><RefreshBar loadedAt={loadedAt} /></div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {[...new Set(t.messages.map((m) => m.channel))].map((ch) => <ChannelBadge key={ch} channel={ch} />)}
              <PriorityBadge priority={t.priority} /><ClassificationBadge value={t.lead?.classification ?? null} />
              {t.unread && <span className="text-xs font-semibold text-brand">Unread</span>}
              {t.needsReview && <ReviewFlag reason={t.reviewReason} />}
            </div>
          </header>
          <ThreadInbox thread={t} canEdit={canEdit} isAdmin={isAdmin} now={loadedAt} live={live} messages={messages} details={details} />
        </div>
      </div>
    </>
  );
}

