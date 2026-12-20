"use client";

import Link from "next/link";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  BellRing,
  Database,
  Globe,
  History,
  Mail,
  Megaphone,
  NotebookPen,
  Pencil,
  Phone,
  PhoneCall,
  PoundSterling,
  RefreshCw,
  SearchX,
  StickyNote,
  UserPlus,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { CampaignStatusBadge, ClientStatusBadge, DemoTag } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Breadcrumbs, EmptyState, Skeleton } from "@/components/ui/misc";
import { useToast } from "@/components/ui/toast";
import { summariseClient } from "@/lib/clients/metrics";
import { useClientData } from "@/lib/data/client-data";
import { DeleteClientButton } from "./delete-client";
import { displayUrl, formatDate, formatDateTime, formatNumber, formatPence, formatPercent } from "@/lib/format";
import { CLIENT_STATUS_LABELS, type ActivityType } from "@/lib/types/domain";
import { cn, initials } from "@/lib/utils";

const ACTIVITY_ICONS: Record<ActivityType, LucideIcon> = {
  client_created: UserPlus,
  client_updated: Pencil,
  status_changed: RefreshCw,
  client_archived: Archive,
  client_restored: ArchiveRestore,
  note: StickyNote,
  call: PhoneCall,
  campaign: Megaphone,
};

export function ClientDetail({ clientId }: { clientId: string }) {
  const { ready, clients, activity, campaigns: allCampaigns, performance, repository, mode, canEdit, canDelete, summaries } = useClientData();
  const demo = mode === "demo";
  const tag = demo ? <DemoTag /> : undefined;
  const { toast } = useToast();
  const [dialog, setDialog] = useState<"archive" | "restore" | null>(null);
  const [busy, setBusy] = useState(false);
  const closeDialog = useCallback(() => setDialog(null), []);

  const client = clients.find((c) => c.id === clientId);
  const campaigns = useMemo(
    () => allCampaigns.filter((c) => c.clientId === clientId).sort((a, b) => b.date.localeCompare(a.date)),
    [allCampaigns, clientId],
  );
  const timeline = useMemo(() => activity.filter((a) => a.clientId === clientId).slice(0, 8), [activity, clientId]);

  if (!ready) return <DetailSkeleton />;

  if (!client) {
    return (
      <Card>
        <EmptyState
          icon={<SearchX className="size-6" />}
          headingLevel="h1"
          title="Client not found"
          description={
            demo
              ? "This client doesn't exist in this browser's demo data. It may have been removed when the demo data was reset."
              : "This client doesn't exist, or your account doesn't have access to it."
          }
          action={
            <ButtonLink href="/clients" variant="secondary" icon={<ArrowLeft className="size-4" aria-hidden />}>
              Back to clients
            </ButtonLink>
          }
        />
      </Card>
    );
  }

  const summary = summaries?.[client.id] ?? summariseClient(client, allCampaigns, performance);
  const archived = client.status === "archived";

  async function confirmAction() {
    if (!client || !dialog) return;
    setBusy(true);
    try {
      if (dialog === "archive") {
        await repository.archive(client.id);
        toast({ tone: "success", title: "Client archived", description: `${client.businessName} is hidden from current clients. Its records are kept.` });
      } else {
        const restored = await repository.restore(client.id);
        toast({ tone: "success", title: "Client restored", description: `${restored.businessName} is ${CLIENT_STATUS_LABELS[restored.status].toLowerCase()} again.` });
      }
      setDialog(null);
    } catch (err) {
      toast({
        tone: "error",
        title: "Action failed",
        description: err instanceof Error && err.message ? err.message : "The change could not be saved. Please try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Breadcrumbs items={[{ label: "Clients", href: "/clients" }, { label: client.businessName }]} />

      {/* Workspace header */}
      <header className="mb-6 flex flex-col gap-5 sm:mb-8 md:flex-row md:items-center md:justify-between">
        <div className="flex min-w-0 items-center gap-4">
          <span
            className={cn(
              "grid size-14 shrink-0 place-items-center rounded-2xl font-display text-lg font-bold shadow-card sm:size-16 sm:text-xl",
              archived ? "bg-[#eef2f6] text-muted" : "bg-gradient-to-br from-[#2b8cf0] to-brand text-white",
            )}
            aria-hidden
          >
            {initials(client.businessName)}
          </span>
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-navy sm:text-[28px] sm:leading-tight">{client.businessName}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted">
              <ClientStatusBadge status={client.status} />
              <span>{client.industry}</span>
              <span aria-hidden>·</span>
              <span>Added {formatDate(client.createdAt)}</span>
            </div>
          </div>
        </div>
        {canEdit ? (
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <ButtonLink href={`/clients/${client.id}/edit`} variant="secondary" icon={<Pencil className="size-4" aria-hidden />}>
            Edit
          </ButtonLink>
          {archived ? (
            <Button variant="success" onClick={() => setDialog("restore")} icon={<ArchiveRestore className="size-4" aria-hidden />}>
              Restore
            </Button>
          ) : (
            <Button variant="secondary" onClick={() => setDialog("archive")} icon={<Archive className="size-4" aria-hidden />}>
              Archive
            </Button>
          )}
          {mode === "live" && canDelete && (
            <div className="col-span-2 sm:col-span-1">
              <DeleteClientButton clientId={client.id} businessName={client.businessName} />
            </div>
          )}
        </div>
        ) : (
          <p className="rounded-xl bg-canvas px-3 py-2 text-sm text-muted">Read-only access</p>
        )}
      </header>

      {archived && (
        <div role="status" className="mb-6 flex items-start gap-3 rounded-2xl border border-line bg-[#eef2f6] p-4 text-sm text-[#334155]">
          <Archive className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>
            Archived on {formatDate(client.archivedAt ?? client.updatedAt)}. Archived clients are hidden from current lists and excluded from totals,
            but all records are kept. Restore the client to resume work.
          </p>
        </div>
      )}

      {/* Key figures */}
      <section aria-label="Client performance" className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <MiniStat label="Campaigns" value={formatNumber(summary.campaignCount)} detail={`${summary.activeCampaignCount} active`} />
        <MiniStat label="Interested enquiries" value={formatNumber(summary.interestedEnquiries)} detail={`${summary.bookingsMade} bookings`} />
        <MiniStat label="Revenue recovered" value={formatPence(summary.revenueRecoveredPence)} detail="Verified sales" />
        <MiniStat
          label="Commission owed"
          value={summary.commissionHidden ? "Owners and admins" : formatPence(summary.commissionOutstandingPence, { alwaysShowPence: true })}
          detail={`at ${formatPercent(client.commissionRate)}`}
        />
      </section>

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="min-w-0 space-y-6 xl:col-span-2">
          <Card>
            <CardHeader title="Business overview" icon={<Globe className="size-[18px]" />} />
            <CardBody className="space-y-5">
              <p className="text-[15px] leading-relaxed text-ink">
                {client.businessDescription || <span className="text-muted">No description added yet.</span>}
              </p>
              <div>
                <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">Services offered</h3>
                {client.servicesOffered.length > 0 ? (
                  <ul className="mt-2 flex flex-wrap gap-2">
                    {client.servicesOffered.map((s) => (
                      <li key={s} className="rounded-lg border border-[#cfe6fb] bg-brand-50 px-2.5 py-1 text-sm font-medium text-brand-700">
                        {s}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1 text-sm text-muted">No services listed.</p>
                )}
              </div>
              <div>
                <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">Website</h3>
                <p className="mt-1 text-sm break-all text-navy">
                  {client.websiteUrl ? displayUrl(client.websiteUrl) : <span className="text-muted">Not provided</span>}
                </p>
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="Campaign history"
              description="Campaigns run for this client"
              icon={<Megaphone className="size-[18px]" />}
              action={tag}
            />
            {campaigns.length === 0 ? (
              <EmptyState
                className="py-10"
                icon={<Megaphone className="size-6" />}
                title="No campaigns yet"
                description={demo ? "Campaigns will be created in Campaign Studio from Milestone 3." : "Analyse this client's customer database, then create a campaign draft."}
              />
            ) : (
              <ul className="divide-y divide-line">
                {campaigns.map((c) => (
                  <li key={c.id} className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                    <div className="min-w-0">
                      <p className="font-semibold text-navy">{c.name}</p>
                      <p className="mt-0.5 text-sm text-muted">{c.segment}</p>
                    </div>
                    <div className="flex items-center gap-3 text-sm sm:shrink-0">
                      <CampaignStatusBadge status={c.status} />
                      <span className="whitespace-nowrap text-muted">{formatDate(c.date)}</span>
                      <span className="ml-auto font-semibold whitespace-nowrap text-navy tabular sm:ml-0">
                        {c.interestedEnquiries} <span className="font-normal text-muted">interested</span>
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <div className="grid gap-6 md:grid-cols-2">
            <FutureCard
              tag={tag}
              icon={BellRing}
              title="Interested enquiries"
              milestone={5}
              body={
                <>
                  <p className="font-display text-3xl font-bold text-navy tabular">{summary.interestedEnquiries}</p>
                  <p className="mt-1 text-sm text-muted">
                    Replies showing interest, handed to {client.contactName || "the business owner"} for a personal follow-up.
                  </p>
                </>
              }
              footer={demo ? "Lead-by-lead tracking arrives with the Reply Analyser." : "Each lead, its status and your notes are on Replies & Leads."}
            />
            <FutureCard
              tag={tag}
              icon={Database}
              title="Customer database"
              milestone="2B"
              body={
                <>
                  <p className="font-display text-3xl font-bold text-navy tabular">
                    {client.approxDatabaseSize !== null ? formatNumber(client.approxDatabaseSize) : "—"}
                  </p>
                  <p className="mt-1 text-sm text-muted">Approximate past customers (reported by the client).</p>
                  {!demo && (
                    <Link
                      href={`/customer-databases?client=${client.id}`}
                      className="mt-3 inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-brand hover:underline"
                    >
                      Open customer database
                    </Link>
                  )}
                </>
              }
              footer={demo ? "Customer databases need live mode (secure sign-in and database)." : "Imports, eligibility evidence and suppressions are managed per client."}
            />
          </div>

          <Card>
            <CardHeader
              title="Follow-up activity"
              description="Calls, notes and changes for this client"
              icon={<History className="size-[18px]" />}
              action={tag}
            />
            {timeline.length === 0 ? (
              <EmptyState className="py-10" icon={<History className="size-6" />} title="No activity yet" description="Changes you make to this client will appear here." />
            ) : (
              <ol className="px-5 py-5 sm:px-6">
                {timeline.map((a, i) => {
                  const Icon = ACTIVITY_ICONS[a.type];
                  return (
                    <li key={a.id} className="relative flex gap-4 pb-5 last:pb-0">
                      {i < timeline.length - 1 && <span className="absolute top-9 bottom-0 left-[17px] w-px bg-line" aria-hidden />}
                      <span className="relative grid size-9 shrink-0 place-items-center rounded-full border border-line bg-surface text-brand" aria-hidden>
                        <Icon className="size-4" />
                      </span>
                      <div className="min-w-0 pt-1.5">
                        <p className="text-sm text-navy">{a.summary}</p>
                        <p className="mt-0.5 text-xs text-muted">
                          {a.actor} · <time dateTime={a.occurredAt}>{formatDateTime(a.occurredAt)}</time>
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
            <p className="border-t border-line px-5 py-3 text-xs text-muted sm:px-6">
              {demo
                ? "Logging calls and follow-up tasks will be added in a later milestone."
                : "Shows changes to this client's record. Lead status changes and notes are on Replies & Leads; calls aren't logged here."}
            </p>
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader title="Main contact" icon={<UserRound className="size-[18px]" />} />
            <CardBody className="space-y-3.5">
              <p className="font-semibold text-navy">{client.contactName}</p>
              <ContactRow icon={Mail} label="Email" value={client.contactEmail} />
              <ContactRow icon={Phone} label="Telephone" value={client.contactPhone || "Not provided"} />
              <p className="rounded-xl bg-canvas p-3 text-xs leading-relaxed text-muted">
                Contact details are shown as text only. Nothing in this application sends emails or places calls.
              </p>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Revenue & commission" icon={<PoundSterling className="size-[18px]" />} action={tag} />
            <CardBody>
              <dl className="space-y-3 text-sm">
                <Row label="Agreed commission" value={formatPercent(client.commissionRate)} />
                <Row label="Revenue recovered" value={formatPence(summary.revenueRecoveredPence, { alwaysShowPence: true })} />
                <Row label="Commission earned" value={summary.commissionHidden ? "Owners and admins" : formatPence(summary.commissionEarnedPence, { alwaysShowPence: true })} />
                <Row label={summary.ledger === "revenue_intelligence" ? "Commission received" : "Commission paid"} value={summary.commissionHidden ? "Owners and admins" : formatPence(summary.commissionPaidPence, { alwaysShowPence: true })} />
                <div className="border-t border-line pt-3">
                  <Row label="Outstanding" value={summary.commissionHidden ? "Owners and admins" : formatPence(summary.commissionOutstandingPence, { alwaysShowPence: true })} strong />
                </div>
              </dl>
              <p className="mt-4 text-xs leading-relaxed text-muted">
                {demo
                  ? "Calculated with fixed arithmetic (revenue × rate, rounded to the penny) — never by AI. Manual sales entry arrives in Milestone 6."
                  : summary.ledger === "revenue_intelligence"
                    ? "Verified, attributed payments and the commission ledger in Revenue Intelligence, calculated by the database in whole pence. Older sales on the Revenue history page aren't included."
                    : "Verified, invoiced and paid sales recorded on Revenue & Commissions. Calculated with fixed arithmetic, rounded to the penny — never by AI."}
              </p>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Internal notes" icon={<NotebookPen className="size-[18px]" />} />
            <CardBody>
              <p className="text-sm leading-relaxed whitespace-pre-line text-ink">
                {client.internalNotes || <span className="text-muted">No internal notes.</span>}
              </p>
              <p className="mt-4 text-xs text-muted">Last updated {formatDateTime(client.updatedAt)}</p>
            </CardBody>
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={dialog === "archive"}
        title={`Archive ${client.businessName}?`}
        description="The client will be hidden from current clients and excluded from portfolio totals. Nothing is deleted — you can restore the client at any time."
        confirmLabel="Archive client"
        icon={<Archive className="size-5" />}
        loading={busy}
        onConfirm={confirmAction}
        onCancel={closeDialog}
      />
      <ConfirmDialog
        open={dialog === "restore"}
        title={`Restore ${client.businessName}?`}
        description={`The client will return to ${CLIENT_STATUS_LABELS[client.statusBeforeArchive ?? "paused"].toLowerCase()} status and appear in current clients again.`}
        confirmLabel="Restore client"
        confirmVariant="success"
        icon={<ArchiveRestore className="size-5" />}
        loading={busy}
        onConfirm={confirmAction}
        onCancel={closeDialog}
      />
    </>
  );
}

function MiniStat({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-card">
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className="mt-1.5 font-display text-xl font-bold text-navy tabular sm:text-2xl">{value}</p>
      <p className="mt-1 text-xs text-muted">{detail}</p>
    </div>
  );
}

function FutureCard({ icon: Icon, title, milestone, body, footer, tag }: { icon: LucideIcon; title: string; milestone: number | string; body: ReactNode; footer: string; tag?: ReactNode }) {
  // Milestone tags only mean something in the demo (they describe the build plan).
  const showMilestone = Boolean(tag);
  return (
    <Card className="flex flex-col">
      <CardHeader title={title} icon={<Icon className="size-[18px]" />} action={tag} headingLevel="h2" />
      <CardBody className="flex-1">{body}</CardBody>
      <p className="flex items-center gap-2 border-t border-line px-5 py-3 text-xs text-muted sm:px-6">
        {showMilestone && <span className="rounded-md bg-ice px-1.5 py-0.5 font-semibold text-brand-700">M{milestone}</span>}
        {footer}
      </p>
    </Card>
  );
}

function ContactRow({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: string }) {
  return (
    <div className="flex items-start gap-3 text-sm">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
      <div className="min-w-0">
        <p className="text-xs text-muted">{label}</p>
        <p className="break-all text-navy">{value}</p>
      </div>
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className={cn("text-muted", strong && "font-semibold text-navy")}>{label}</dt>
      <dd className={cn("font-medium text-navy tabular", strong && "text-base font-bold")}>{value}</dd>
    </div>
  );
}

export function DetailSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading client">
      <Skeleton className="mb-4 h-4 w-40" />
      <div className="mb-8 flex items-center gap-4">
        <Skeleton className="size-16 rounded-2xl" />
        <div className="space-y-2">
          <Skeleton className="h-7 w-64" />
          <Skeleton className="h-4 w-40" />
        </div>
      </div>
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-24 rounded-2xl" />
        ))}
      </div>
      <div className="grid gap-6 xl:grid-cols-3">
        <Skeleton className="h-72 rounded-2xl xl:col-span-2" />
        <Skeleton className="h-72 rounded-2xl" />
      </div>
    </div>
  );
}
