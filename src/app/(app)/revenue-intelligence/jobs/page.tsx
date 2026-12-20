import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { Pager, RiNotReady, RiRestricted, RiTabs, Section } from "@/components/revenue-intelligence/shared";
import { NewJobForm, OutcomeEditor, StageBadge } from "@/components/revenue-intelligence/jobs-client";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { isUuid, listClients } from "@/lib/data/supabase-clients";
import { JOB_STAGES, getReplyForJob, jobStageCounts, listAttributionIssues, listJobs, listOutcomes, type JobStage } from "@/lib/data/revenue-intelligence";
import { formatMoney } from "@/lib/revenue/money";
import { formatBusinessDate, londonToday } from "@/lib/revenue/dates";
import { ATTRIBUTION_LABELS, ISSUE_LABELS, JOB_STAGE_LABELS, OUTCOME_LABELS } from "@/lib/revenue/labels";
import { SOURCE_LABELS } from "@/lib/revenue/report-metrics";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Jobs & Payments" };

export default function JobsPage({ searchParams }: PageProps<"/revenue-intelligence/jobs">) {
  return (
    <>
      <PageHeader eyebrow="Revenue intelligence" title="Jobs & Payments"
        description="Follow each lead through to paid work. Payments are kept in a ledger: nothing is overwritten, refunds and corrections are separate entries, and revenue counts only when a payment is verified and the job is attributed." />
      <RiTabs active="/revenue-intelligence/jobs" />
      {IS_DEMO_MODE ? <RiRestricted title="Not available in demo mode" description="Jobs and payments work from real records." /> : (
        <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>
      )}
    </>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
const PAGE_SIZE = 25;
const PIPELINE: JobStage[] = ["lead_received", "qualified", "handed_to_client", "appointment_arranged", "quotation_issued", "accepted", "job_booked", "in_progress", "completed", "invoiced", "partially_paid", "paid"];

async function Live({ searchParams }: { searchParams: PageProps<"/revenue-intelligence/jobs">["searchParams"] }) {
  const staff = await requireStaff();
  const p = await searchParams;
  const tab = (["jobs", "outcomes", "attribution"] as const).find((t) => t === one(p.tab)) ?? "jobs";
  const clientParam = one(p.client);
  const clientId = clientParam && isUuid(clientParam) ? clientParam : null;
  const stageParam = one(p.stage);
  const stage = (JOB_STAGES as readonly string[]).includes(stageParam ?? "") ? (stageParam as JobStage) : null;
  const page = Math.max(0, Number.parseInt(one(p.page) ?? "0", 10) || 0);
  const view = one(p.view) === "pipeline" ? "pipeline" : "table";
  const today = londonToday();
  const replyParam = one(p.reply);
  const prefill = replyParam ? await getReplyForJob(replyParam) : null;
  const [clients, counts, jobs, outcomes, issues] = await Promise.all([
    listClients(),
    jobStageCounts(clientId),
    tab === "jobs" ? listJobs(clientId, view === "pipeline" ? null : stage, view === "pipeline" ? 0 : page, view === "pipeline" ? 200 : PAGE_SIZE) : Promise.resolve(null),
    tab === "outcomes" ? listOutcomes(clientId) : Promise.resolve(null),
    listAttributionIssues(clientId),
  ]);
  if (jobs === "not_ready" || outcomes === "not_ready" || issues === "not_ready") return <RiNotReady what="Jobs and payments" />;
  const canEdit = canEditClients(staff.role);
  const active = clients.filter((c) => c.status !== "archived").map((c) => ({ id: c.id, name: c.businessName }));
  const href = (extra: Record<string, string | null>) => {
    const sp = new URLSearchParams();
    const base: Record<string, string | null> = { tab, client: clientId, stage, view, ...extra };
    for (const [k, v] of Object.entries(base)) if (v) sp.set(k, v);
    return `/revenue-intelligence/jobs?${sp.toString()}`;
  };
  const tabs = [
    { key: "jobs", label: "Jobs", count: Object.values(counts).reduce((a, b) => a + b, 0) },
    { key: "outcomes", label: "Client updates", count: null },
    { key: "attribution", label: "Attribution review", count: issues?.length ?? null },
  ];

  return (
    <div className="space-y-6">
      <form method="get" action="/revenue-intelligence/jobs" className="flex flex-wrap items-end gap-3 rounded-2xl border border-line bg-surface p-4 shadow-card" aria-label="Filter jobs">
        <input type="hidden" name="tab" value={tab} />
        <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-xs font-semibold text-muted">Client
          <select name="client" defaultValue={clientId ?? ""} className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink"><option value="">All clients</option>{active.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </label>
        {tab === "jobs" && (
          <label className="flex min-w-[10rem] flex-1 flex-col gap-1 text-xs font-semibold text-muted">Stage
            <select name="stage" defaultValue={stage ?? ""} className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink"><option value="">All stages</option>{JOB_STAGES.map((s) => <option key={s} value={s}>{JOB_STAGE_LABELS[s]} ({counts[s] ?? 0})</option>)}</select>
          </label>
        )}
        <button type="submit" className="rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600">Apply</button>
      </form>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Jobs sections">
        {tabs.map((t) => (
          <Link key={t.key} role="tab" aria-selected={t.key === tab} href={href({ tab: t.key, page: null, stage: null })}
            className={cn("rounded-xl px-3 py-1.5 text-sm font-semibold", t.key === tab ? "bg-navy text-white" : "border border-line text-navy hover:bg-ice")}>
            {t.label}{t.count !== null ? ` (${t.count})` : ""}
          </Link>
        ))}
      </div>

      {tab === "jobs" && jobs && (
        <>
          <div className="flex flex-wrap gap-2">
            <Link href={href({ view: "table", page: null })} className={cn("rounded-xl px-3 py-1.5 text-sm font-semibold", view === "table" ? "bg-ice text-navy" : "text-muted hover:bg-ice")}>Table</Link>
            <Link href={href({ view: "pipeline", page: null })} className={cn("rounded-xl px-3 py-1.5 text-sm font-semibold", view === "pipeline" ? "bg-ice text-navy" : "text-muted hover:bg-ice")}>Pipeline</Link>
          </div>
          {view === "table" ? (
            <Section title="Jobs" description={`${jobs.total} matching. Values shown are estimates or accepted quotes — revenue is in the payment ledger.`}>
              {jobs.rows.length === 0 ? <p className="text-sm text-muted">No jobs yet.</p> : (
                <div className="space-y-4">
                  <ul className="space-y-2 md:hidden">
                    {jobs.rows.map((j) => (
                      <li key={j.id}>
                        <Link href={`/revenue-intelligence/jobs/${j.id}`} className="block rounded-2xl border border-line bg-surface p-3 hover:border-brand/40">
                          <span className="block font-semibold text-brand">{j.description}</span>
                          <span className="block text-xs text-muted">{j.customerName ?? "No customer linked"} · {j.clientName}</span>
                          <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <StageBadge stage={j.stage} />
                            <Badge tone={j.attributionStatus === "attributed" ? "teal" : j.attributionStatus === "disputed" ? "rose" : "slate"}>{ATTRIBUTION_LABELS[j.attributionStatus]}</Badge>
                            <span className="text-xs tabular-nums text-muted">{j.acceptedValuePence !== null ? formatMoney(j.acceptedValuePence, { whole: true }) : j.estimatedValuePence !== null ? `est. ${formatMoney(j.estimatedValuePence, { whole: true })}` : ""}</span>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  <div className="hidden overflow-x-auto rounded-2xl border border-line md:block">
                    <table className="w-full min-w-[52rem] text-sm">
                      <thead className="bg-canvas text-left text-xs uppercase tracking-wide text-muted"><tr><th className="px-3 py-2">Job</th><th className="px-3 py-2">Customer</th><th className="px-3 py-2">Stage</th><th className="px-3 py-2">Source</th><th className="px-3 py-2">Attribution</th><th className="px-3 py-2 text-right">Accepted / estimate</th><th className="px-3 py-2">Lead</th></tr></thead>
                      <tbody className="divide-y divide-line">
                        {jobs.rows.map((j) => (
                          <tr key={j.id} className="hover:bg-brand-50/50">
                            <td className="px-3 py-2"><Link className="font-semibold text-brand hover:underline" href={`/revenue-intelligence/jobs/${j.id}`}>{j.description}</Link><div className="text-xs text-muted">{j.clientName}{j.externalRef ? ` · ${j.externalRef}` : ""}</div></td>
                            <td className="px-3 py-2">{j.customerName ?? "—"}</td>
                            <td className="px-3 py-2"><StageBadge stage={j.stage} /></td>
                            <td className="px-3 py-2 text-xs">{SOURCE_LABELS[j.attributionSource] ?? j.attributionSource}</td>
                            <td className="px-3 py-2"><Badge tone={j.attributionStatus === "attributed" ? "teal" : j.attributionStatus === "disputed" ? "rose" : "slate"}>{ATTRIBUTION_LABELS[j.attributionStatus]}</Badge></td>
                            <td className="px-3 py-2 text-right tabular-nums">{j.acceptedValuePence !== null ? formatMoney(j.acceptedValuePence, { whole: true }) : j.estimatedValuePence !== null ? <span className="text-muted">est. {formatMoney(j.estimatedValuePence, { whole: true })}</span> : "—"}</td>
                            <td className="px-3 py-2 text-xs">{formatBusinessDate(j.leadReceivedOn)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <Pager page={page} pageSize={PAGE_SIZE} total={jobs.total} hrefFor={(n) => href({ page: String(n) })} />
                </div>
              )}
            </Section>
          ) : (
            <div className="-mx-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
              <div className="flex min-w-max gap-3">
                {PIPELINE.map((s) => {
                  const rows = jobs.rows.filter((j) => j.stage === s);
                  return (
                    <section key={s} className="w-64 shrink-0 rounded-2xl border border-line bg-canvas p-3" aria-label={JOB_STAGE_LABELS[s]}>
                      <header className="mb-2 flex items-center justify-between"><Link href={href({ view: "table", stage: s })} className="text-sm font-semibold text-navy hover:underline">{JOB_STAGE_LABELS[s]}</Link><Badge tone="slate" dot={false}>{counts[s] ?? 0}</Badge></header>
                      <ul className="space-y-2">
                        {rows.slice(0, 15).map((j) => (
                          <li key={j.id}><Link href={`/revenue-intelligence/jobs/${j.id}`} className="block rounded-xl border border-line bg-surface p-2.5 text-sm shadow-card hover:border-brand/40">
                            <span className="block truncate font-semibold text-brand">{j.description}</span><span className="block truncate text-xs text-muted">{j.customerName ?? j.clientName}</span>
                          </Link></li>
                        ))}
                        {(counts[s] ?? 0) > Math.min(rows.length, 15) && <li><Link className="block text-center text-xs font-semibold text-brand" href={href({ view: "table", stage: s })}>View all {counts[s]}</Link></li>}
                        {(counts[s] ?? 0) === 0 && <li className="text-xs text-muted">None</li>}
                      </ul>
                    </section>
                  );
                })}
              </div>
              <p className="mt-2 text-xs text-muted">Cancelled, lost, refunded and disputed jobs: {(counts.cancelled ?? 0) + (counts.lost ?? 0) + (counts.refunded ?? 0) + (counts.disputed ?? 0)}. Counts include every job, not only the cards shown.</p>
            </div>
          )}
          {canEdit && active.length > 0 && <Section title="Add a job" description="Link it to the lead or quotation it came from so it can be attributed." className="scroll-mt-24"><div id="new-job"><NewJobForm clients={active} today={today} prefill={prefill} /></div></Section>}
        </>
      )}

      {tab === "outcomes" && outcomes && (
        <Section title="Client updates" description={`${outcomes.total} handed-over leads waiting to hear how they went. A secure client update link is prepared but switched off: updates are recorded here by your team.`}>
          {outcomes.rows.length === 0 ? <p className="text-sm text-muted">Nothing outstanding.</p> : (
            <ul className="divide-y divide-line">
              {outcomes.rows.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                  <span className="min-w-0">
                    <span className="font-semibold text-navy">{o.clientName || "Lead"}</span> <Badge tone="slate">{OUTCOME_LABELS[o.status]}</Badge>
                    {o.clientOverdue && <Badge tone="rose">Client overdue</Badge>}{o.reviewDue && !o.clientOverdue && <Badge tone="amber">Review due</Badge>}
                    {o.pending && <Badge tone="violet">Client submitted an update</Badge>}
                    <span className="block text-xs text-muted">Handed over {o.daysOutstanding} days ago{o.nextReviewOn ? ` · next review ${formatBusinessDate(o.nextReviewOn)}` : ""}{o.missingInfo.length ? ` · missing: ${o.missingInfo.join(", ").replace(/_/g, " ")}` : ""}</span>
                  </span>
                  <span className="flex gap-2">
                    {o.jobId && <Link className="rounded-xl border border-line px-3 py-1.5 text-sm font-semibold text-navy hover:bg-ice" href={`/revenue-intelligence/jobs/${o.jobId}`}>Job</Link>}
                    <Link className="rounded-xl border border-line px-3 py-1.5 text-sm font-semibold text-navy hover:bg-ice" href={`/replies-leads?reply=${o.replyId}`}>Lead</Link>
                    {canEdit && <OutcomeEditor outcome={{ id: o.id, status: o.status, jobId: o.jobId, pending: o.pending }} />}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {tab === "attribution" && issues && (
        <Section title="Attribution review" description="Items to resolve so revenue is neither missed nor counted twice.">
          {issues.length === 0 ? <p className="text-sm text-muted">No discrepancies.</p> : (
            <ul className="divide-y divide-line">
              {issues.map((i, n) => (
                <li key={`${i.jobId}-${i.issue}-${n}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                  <span className="min-w-0"><span className="font-semibold text-navy">{i.description || "Job"}</span> <Badge tone="amber">{ISSUE_LABELS[i.issue] ?? i.issue}</Badge><span className="block text-xs text-muted">{i.clientName} · {i.detail}</span></span>
                  <Link className="rounded-xl border border-line px-3 py-1.5 text-sm font-semibold text-navy hover:bg-ice" href={`/revenue-intelligence/jobs/${i.jobId}`}>Review</Link>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
    </div>
  );
}
