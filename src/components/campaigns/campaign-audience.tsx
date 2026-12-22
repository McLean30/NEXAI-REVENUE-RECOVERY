"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { AlertTriangle, CheckCircle2, CloudUpload, Download, FlaskConical, Layers, Loader2, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { formatDateTime, formatNumber } from "@/lib/format";
import { BucketCounts } from "@/components/segments/segment-counts";
import { exportCampaignAudienceAction, getCampaignAudienceAction, syncCampaignAudienceAction } from "@/lib/actions/segment-campaigns";
import { defaultSkippedOverlaps, type CampaignAudience } from "@/lib/segmentation/audience";
import type { DemoCampaignDraft } from "@/lib/data/demo-campaign-store";

/**
 * Phase 6: who this campaign is for. Counts come live from the campaign's own
 * segment. After the owner reviews them, the verified eligible members can be
 * synced (through Make.com NRR 05) into this campaign's OWN Brevo contact list,
 * or downloaded as a CSV as a manual fallback. Nothing here sends, schedules or
 * changes a Brevo campaign.
 */
export function CampaignAudiencePanel({ draft }: { draft: DemoCampaignDraft }) {
  const { toast } = useToast();
  const id = useId();
  const [audience, setAudience] = useState<CampaignAudience | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<"sync" | "csv" | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    getCampaignAudienceAction(draft.id).then((r) => {
      if (cancelled) return;
      if (r.ok) {
        setAudience(r.data);
        setError(null);
        // Default: leave out people already in a campaign that has a Brevo list or draft.
        if (r.data.linked) setSkip(new Set(defaultSkippedOverlaps(r.data.overlaps)));
      } else setError(r.message);
    }).catch(() => { if (!cancelled) setError("The audience couldn't be loaded. Check your connection and refresh."); });
    return () => { cancelled = true; };
  }, [draft.id, reload]);

  const input = () => ({ campaignId: draft.id, skipCampaignIds: [...skip], confirmed: true as const });

  async function sync() {
    setBusy("sync");
    const r = await syncCampaignAudienceAction(input())
      .catch(() => ({ ok: false as const, code: "network", message: "The server couldn't be reached. Nothing was synced." }));
    setBusy(null);
    if (!r.ok) return toast({ tone: "error", title: "Audience not synced", description: r.message });
    toast({ tone: "success", title: "Brevo list ready", description: `${formatNumber(r.data.recipients)} verified eligible recipients are in Brevo list ${r.data.listId}. Nothing was sent or scheduled.` });
    setConfirmed(false);
    setReload((n) => n + 1);
  }

  async function exportCsv() {
    setBusy("csv");
    const r = await exportCampaignAudienceAction(input())
      .catch(() => ({ ok: false as const, code: "network", message: "The server couldn't be reached. Nothing was exported." }));
    setBusy(null);
    if (!r.ok) return toast({ tone: "error", title: "Not exported", description: r.message });
    const url = URL.createObjectURL(new Blob([r.data.csv], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: r.data.fileName });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast({ tone: "success", title: "Reviewed audience exported", description: `${formatNumber(r.data.recipients)} verified eligible recipients. Import it into a new Brevo list yourself; nothing was sent.` });
    setConfirmed(false);
    setReload((n) => n + 1);
  }

  return (
    <Card data-testid="campaign-audience">
      <CardHeader title="Audience for this campaign" description="Only this campaign's segment. The whole database is never used." icon={<Users className="size-[18px]" />} />
      <CardBody className="space-y-4">
        <p className="text-sm"><Link href={`/campaign-studio/personalisation?kind=email_campaign&id=${draft.id}`} className="font-semibold text-brand underline" data-testid="pz-link">
          Preview personalised messages and exclusions</Link></p>
        {error ? (
          <p className="text-sm text-[#a3261d]">{error}</p>
        ) : !audience ? (
          <p className="flex items-center gap-2 text-sm text-muted"><Loader2 className="size-4 animate-spin" aria-hidden /> Counting…</p>
        ) : !audience.linked ? (
          <div className="rounded-xl bg-canvas p-4 text-sm text-muted" data-testid="audience-unlinked">
            <p className="font-semibold text-navy">No segment linked</p>
            <p className="mt-1">This draft was created before segments, so it has no audience and no recipients can be prepared for it. To target a group, create a campaign for a segment on Customer Databases.</p>
          </div>
        ) : (
          <>
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className="text-muted">Campaign</dt><dd className="font-semibold text-navy">{audience.campaignName}</dd></div>
              <div><dt className="text-muted">Target segment</dt><dd><Link href={`/customer-databases/segments/${audience.segmentId}`} className="font-semibold text-brand hover:underline">{audience.segmentName}</Link>{audience.segmentArchived && <Badge tone="slate" className="ml-2">Archived</Badge>}</dd></div>
              <div><dt className="text-muted">Brevo list</dt><dd className="break-words text-navy" data-testid="audience-list">{audience.lastSync ? `List ${audience.lastSync.list_id}: ${audience.lastSync.list_name}` : "Not created yet"}</dd></div>
              <div><dt className="text-muted">Brevo draft</dt><dd className="text-navy">{draft.brevoDraft ? `Unsent draft ${draft.brevoDraft.campaignId}` : "Not created yet"}</dd></div>
              <div><dt className="text-muted">Excluded by you</dt><dd className="text-navy">{formatNumber(audience.excluded)}</dd></div>
            </dl>
            <BucketCounts counts={audience} />
            {audience.testInboxes > 0 && (
              audience.testInboxes === audience.eligible ? (
                <p className="flex gap-2 rounded-xl bg-[#fff6e5] p-3 text-xs text-[#6b3a00]" data-testid="audience-test-only">
                  <FlaskConical className="mt-0.5 size-4 shrink-0" aria-hidden />
                  Test-only audience: all {formatNumber(audience.testInboxes)} eligible recipients are controlled test inboxes you own. Use it to test the Brevo workflow, not for real customer marketing.
                </p>
              ) : (
                <p className="flex gap-2 rounded-xl bg-[#fdeeee] p-3 text-xs text-[#912018]" data-testid="audience-mixed">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                  This audience mixes {formatNumber(audience.testInboxes)} controlled test inbox{audience.testInboxes === 1 ? "" : "es"} with {formatNumber(audience.eligible - audience.testInboxes)} real customer{audience.eligible - audience.testInboxes === 1 ? "" : "s"}, so it can&rsquo;t be synced or exported. Change one group&rsquo;s status in Marketing eligibility first.
                </p>
              )
            )}
            <p className="text-xs text-muted">
              Matching customers: {formatNumber(audience.total)}. Only the {formatNumber(audience.eligible)} verified eligible can be in the audience; {formatNumber(audience.total - audience.eligible)} unverified, ineligible or suppressed customers are left out.
            </p>

            {audience.overlaps.length > 0 && (
              <fieldset className="rounded-xl border border-[#fbdca4] bg-[#fff6e5] p-4" data-testid="audience-overlaps">
                <legend className="flex items-center gap-1.5 px-1 text-sm font-semibold text-[#8a4b00]"><Layers className="size-4" aria-hidden /> Overlaps with other campaigns</legend>
                <p className="text-xs text-[#6b3a00]">These customers are also in another draft campaign&rsquo;s segment. Ticked campaigns&rsquo; people are left out of this audience so nobody is emailed twice. Campaigns that already have a Brevo list or draft are ticked for you.</p>
                <ul className="mt-2 space-y-1.5">
                  {audience.overlaps.map((o) => (
                    <li key={o.campaignId}>
                      <label className="flex min-h-10 items-center gap-2 text-sm text-[#6b3a00]">
                        <input type="checkbox" className="size-4 shrink-0" checked={skip.has(o.campaignId)} onChange={(e) => setSkip((s) => { const x = new Set(s); if (e.target.checked) x.add(o.campaignId); else x.delete(o.campaignId); return x; })} />
                        <span>{o.campaignName}: {formatNumber(o.total)} shared ({formatNumber(o.eligible)} verified eligible){o.hasSyncedAudience ? " · has a Brevo list" : o.hasBrevoDraft ? " · has a Brevo draft" : ""}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
            )}

            {audience.lastSync && (
              <p className="flex gap-2 rounded-xl bg-[#e8f6f3] p-3 text-xs text-[#0f5c4d]" data-testid="audience-last-sync">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>
                  Synced {formatNumber(audience.lastSync.recipients)} recipients to Brevo list {audience.lastSync.list_id} on {formatDateTime(audience.lastSync.synced_at)}
                  {audience.lastSync.left_out_overlap > 0 ? ` (${formatNumber(audience.lastSync.left_out_overlap)} left out as overlaps)` : ""}.
                  {" "}In Brevo, choose this list as the draft&rsquo;s recipients when you are ready, and send it yourself.
                </span>
              </p>
            )}
            {audience.lastExport && (
              <p className="text-xs text-muted" data-testid="audience-last-export">
                Last CSV export: {formatNumber(audience.lastExport.recipients)} recipients on {formatDateTime(audience.lastExport.exported_at)}
                {audience.lastExport.left_out_overlap > 0 ? ` (${formatNumber(audience.lastExport.left_out_overlap)} left out as overlaps)` : ""}.
              </p>
            )}

            {audience.eligible === 0 ? (
              <p className="flex gap-2 rounded-xl bg-canvas p-3 text-sm text-muted" data-testid="audience-none-eligible">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[#8a4b00]" aria-hidden />
                No member of this segment is eligible for marketing, so there is no audience to prepare yet. Check Marketing eligibility on Customer Databases first.
              </p>
            ) : (
              <div className="space-y-3 rounded-xl border border-line p-4" data-testid="audience-prepare">
                <p className="text-sm text-navy">
                  <strong>Prepare the Brevo audience (owner only).</strong> Sends this segment&rsquo;s verified eligible members (email, first name, last name; one per address) to the
                  campaign&rsquo;s own Brevo list <span className="break-words font-semibold">&ldquo;{audience.listName}&rdquo;</span> in the folder &ldquo;{audience.folderName}&rdquo;.
                  {audience.lastSync ? " Syncing again replaces that list's contacts with the current audience." : " The list is created on the first sync."}
                  {" "}Nothing is sent or scheduled, and no Brevo campaign is changed.
                </p>
                <label className="flex items-start gap-2 text-sm text-navy">
                  <input id={`${id}-ok`} type="checkbox" className="mt-0.5 size-4 shrink-0" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                  I have reviewed the counts and overlaps above, and this audience is for this campaign only.
                </label>
                {audience.syncConfigured ? (
                  <Button onClick={sync} loading={busy === "sync"} disabled={!confirmed || busy !== null} icon={<CloudUpload className="size-4" aria-hidden />}>
                    {audience.lastSync ? "Update the Brevo list" : "Sync audience to Brevo"}
                  </Button>
                ) : (
                  <p className="text-xs text-muted" data-testid="audience-sync-off">Automatic Brevo sync isn&rsquo;t connected yet (NRR 05). Use the CSV fallback below.</p>
                )}
                <details className="rounded-lg bg-canvas p-3" open={!audience.syncConfigured}>
                  <summary className="cursor-pointer text-sm font-semibold text-navy">Optional fallback: download as CSV</summary>
                  <p className="mt-2 text-xs text-muted">
                    The same reviewed audience as a CSV (EMAIL, FIRSTNAME, LASTNAME) to import into a new, dedicated Brevo list by hand. It isn&rsquo;t uploaded anywhere. Keep the file private and delete it after importing.
                  </p>
                  <Button className="mt-2" variant="secondary" onClick={exportCsv} loading={busy === "csv"} disabled={!confirmed || busy !== null} icon={<Download className="size-4" aria-hidden />}>Export reviewed audience (CSV)</Button>
                </details>
              </div>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}
