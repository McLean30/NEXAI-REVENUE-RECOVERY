"use client";

import { Play } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { runJobNowAction } from "@/lib/actions/customer-intelligence";
import type { JobRun, ScheduledJob } from "@/lib/data/customer-intelligence";
import { useAction } from "@/components/revenue-intelligence/use-action";

const NAMES: Record<ScheduledJob["job"], string> = { daily_opportunity_scan: "Daily opportunity scan", prospect_cleanup: "Expired prospect clean-up" };
const STATUS_TONE: Record<JobRun["status"], "teal" | "amber" | "rose" | "slate"> = { succeeded: "teal", partial: "amber", failed: "rose", skipped: "slate", running: "slate" };

const when = (iso: string | null) => iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" }) : "never";

function summary(r: JobRun): string {
  const x = r.result as Record<string, number | string | undefined>;
  if (r.status === "failed") return r.error ?? "Failed";
  if (r.status === "skipped") return x.reason === "already_running" ? "Skipped: another run was in progress" : "Skipped";
  if (r.job === "daily_opportunity_scan") return `${x.clients_scanned ?? 0} client(s) scanned${Number(x.clients_failed) ? `, ${x.clients_failed} failed` : ""}`;
  return `${x.audits_deleted ?? 0} audit(s), ${x.rows_deleted ?? 0} row(s) and ${x.scenarios_deleted ?? 0} scenario(s) deleted`;
}

/** Owner/admin: the recurring jobs, whether they're on, their last result, and a manual run. */
export function JobsPanel({ jobs, runs, isAdmin }: { jobs: ScheduledJob[]; runs: JobRun[]; isAdmin: boolean }) {
  const { run, pending } = useAction();
  return (
    <div className="space-y-4">
      <ul className="grid gap-3 md:grid-cols-2">
        {jobs.map((j) => (
          <li key={j.job} className="rounded-xl border border-line p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-navy">{NAMES[j.job]}</h3>
              <Badge tone={j.enabled ? "teal" : "slate"}>{j.enabled ? "On" : "Off"}</Badge>
            </div>
            <p className="mt-1 text-sm text-muted">{j.description} {j.cadence === "daily" ? `Daily at ${j.localTime?.slice(0, 5)} UK time.` : "Hourly."}</p>
            <p className="mt-2 text-sm">
              Last run: {j.lastRun ? <><Badge tone={STATUS_TONE[j.lastRun.status]}>{j.lastRun.status}</Badge> {when(j.lastRun.startedAt)} · {summary(j.lastRun)}</> : "never"}
            </p>
            {j.lastRun?.status === "failed" && <p role="alert" className="mt-1 text-sm text-[#b42318]">The last run failed. It won&apos;t retry on its own; check the error and run it manually.</p>}
            {isAdmin && (
              <Button className="mt-3" variant="secondary" size="sm" icon={<Play className="size-4" />} loading={pending}
                onClick={() => run(() => runJobNowAction({ job: j.job }), { success: (d) => `${NAMES[j.job]}: ${d.status}` })}>
                Run now
              </Button>
            )}
          </li>
        ))}
      </ul>
      {runs.length > 0 && (
        <details className="rounded-xl border border-line p-3 text-sm">
          <summary className="cursor-pointer font-medium text-navy">Run history ({runs.length})</summary>
          <ul className="mt-2 divide-y divide-line">
            {runs.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
                <Badge tone={STATUS_TONE[r.status]}>{r.status}</Badge>
                <span className="font-medium">{NAMES[r.job as ScheduledJob["job"]] ?? r.job}</span>
                <span className="text-muted">{r.trigger === "manual" ? "manual" : "scheduled"} · {when(r.startedAt)}{r.durationMs !== null ? ` · ${(r.durationMs / 1000).toFixed(1)}s` : ""}</span>
                <span className="w-full text-muted sm:w-auto">{summary(r)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="text-xs text-muted">Turning a schedule on needs a database change by an owner (see docs/opportunity-scanner.md). Manual runs work while schedules are off. Jobs never contact customers.</p>
    </div>
  );
}
