"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { AlertTriangle, Download, Layers, Loader2, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { formatDateTime, formatNumber } from "@/lib/format";
import { BucketCounts } from "@/components/segments/segment-counts";
import { exportCampaignAudienceAction, getCampaignAudienceAction } from "@/lib/actions/segment-campaigns";
import type { CampaignAudience } from "@/lib/segmentation/audience";
import type { DemoCampaignDraft } from "@/lib/data/demo-campaign-store";

/**
 * Phase 6: who this campaign is for. Counts come live from the campaign's own
 * segment. The only recipient list is a reviewed export of verified eligible
 * members, for importing into a dedicated Brevo list by hand. Nothing here
 * attaches recipients to a Brevo campaign, sends or schedules anything.
 */
export function CampaignAudiencePanel({ draft }: { draft: DemoCampaignDraft }) {
  const { toast } = useToast();
  const id = useId();
  const [audience, setAudience] = useState<CampaignAudience | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    getCampaignAudienceAction(draft.id).then((r) => {
      if (cancelled) return;
      if (r.ok) {
        setAudience(r.data);
        setError(null);
        // Default: leave out people already in the audience of a campaign that has a Brevo draft.
        if (r.data.linked) setSkip(new Set(r.data.overlaps.filter((o) => o.hasBrevoDraft).map((o) => o.campaignId)));
      } else setError(r.message);
    }).catch(() => { if (!cancelled) setError("The audience couldn't be loaded. Check your connection and refresh."); });
    return () => { cancelled = true; };
  }, [draft.id, reload]);

  async function exportCsv() {
    setBusy(true);
    const r = await exportCampaignAudienceAction({ campaignId: draft.id, skipCampaignIds: [...skip], confirmed: true })
      .catch(() => ({ ok: false as const, code: "network", message: "The server couldn't be reached. Nothing was exported." }));
    setBusy(false);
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
              <div><dt className="text-muted">Brevo draft</dt><dd className="text-navy">{draft.brevoDraft ? `Unsent draft ${draft.brevoDraft.campaignId}, no recipients attached` : "Not created yet"}</dd></div>
              <div><dt className="text-muted">Excluded by you</dt><dd className="text-navy">{formatNumber(audience.excluded)}</dd></div>
            </dl>
            <BucketCounts counts={audience} />
            <p className="text-xs text-muted">
              Matching customers: {formatNumber(audience.total)}. Only the {formatNumber(audience.eligible)} verified eligible can be in a reviewed audience; {formatNumber(audience.total - audience.eligible)} unverified, ineligible or suppressed customers are left out.
            </p>

            {audience.overlaps.length > 0 && (
              <fieldset className="rounded-xl border border-[#fbdca4] bg-[#fff6e5] p-4">
                <legend className="flex items-center gap-1.5 px-1 text-sm font-semibold text-[#8a4b00]"><Layers className="size-4" aria-hidden /> Overlaps with other campaigns</legend>
                <p className="text-xs text-[#6b3a00]">These customers are also in another campaign&rsquo;s segment. Tick a campaign to leave its people out of this export and avoid emailing them twice.</p>
                <ul className="mt-2 space-y-1.5">
                  {audience.overlaps.map((o) => (
                    <li key={o.campaignId}>
                      <label className="flex min-h-10 items-center gap-2 text-sm text-[#6b3a00]">
                        <input type="checkbox" className="size-4" checked={skip.has(o.campaignId)} onChange={(e) => setSkip((s) => { const x = new Set(s); if (e.target.checked) x.add(o.campaignId); else x.delete(o.campaignId); return x; })} />
                        <span>{o.campaignName}: {formatNumber(o.total)} shared ({formatNumber(o.eligible)} verified eligible){o.hasBrevoDraft ? " · has a Brevo draft" : ""}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
            )}

            {audience.lastExport && (
              <p className="text-xs text-muted" data-testid="audience-last-export">
                Last reviewed export: {formatNumber(audience.lastExport.recipients)} recipients on {formatDateTime(audience.lastExport.exported_at)}
                {audience.lastExport.left_out_overlap > 0 ? ` (${formatNumber(audience.lastExport.left_out_overlap)} left out as overlaps)` : ""}.
              </p>
            )}

            {audience.eligible === 0 ? (
              <p className="flex gap-2 rounded-xl bg-canvas p-3 text-sm text-muted" data-testid="audience-none-eligible">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[#8a4b00]" aria-hidden />
                No member of this segment is verified eligible, so there is no audience to export yet. Review eligibility on Customer Databases first.
              </p>
            ) : (
              <div className="space-y-3 rounded-xl border border-line p-4">
                <p className="text-sm text-navy">
                  <strong>Reviewed audience (owner only).</strong> Downloads a CSV of this segment&rsquo;s verified eligible members (email, first name, last name) to import into a <em>new, dedicated</em> Brevo list.
                  It is not uploaded anywhere and doesn&rsquo;t change the Brevo draft. Keep the file private and delete it after importing.
                </p>
                <label className="flex items-start gap-2 text-sm text-navy">
                  <input id={`${id}-ok`} type="checkbox" className="mt-0.5 size-4" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                  I have reviewed the counts and overlaps above, and I will attach this list to this campaign only.
                </label>
                <Button variant="secondary" onClick={exportCsv} loading={busy} disabled={!confirmed} icon={<Download className="size-4" aria-hidden />}>Export reviewed audience (CSV)</Button>
              </div>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}
