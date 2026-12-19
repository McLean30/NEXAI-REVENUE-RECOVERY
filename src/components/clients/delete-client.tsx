"use client";

import { useId, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { formatNumber } from "@/lib/format";
import { deleteClientAction, getClientDeletionSummaryAction } from "@/lib/actions/client-deletion";
import { BREVO_STATUS_LABELS, DELETION_NOTICE_KEY, type ClientDeletionReport, type ClientDeletionSummary } from "@/lib/clients/deletion";

const pounds = (pence: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(pence / 100);

/**
 * Owner/admin only: permanently delete a client and every NRR record that
 * belongs to it. The modal shows what will go, requires the exact business
 * name, and keeps NRR deletion and external Brevo clean-up clearly separate.
 */
export function DeleteClientButton({ clientId, businessName }: { clientId: string; businessName: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState<ClientDeletionSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [cleanupBrevo, setCleanupBrevo] = useState(false);
  const [busy, setBusy] = useState(false);

  async function start() {
    setOpen(true); setSummary(null); setLoadError(null); setTyped(""); setCleanupBrevo(false);
    const r = await getClientDeletionSummaryAction(clientId)
      .catch(() => ({ ok: false as const, code: "network", message: "The server couldn't be reached. Nothing was deleted." }));
    if (r.ok) setSummary(r.data);
    else setLoadError(r.message);
  }

  const name = summary?.businessName ?? businessName;
  const matches = !!summary && typed.trim() === name.trim();

  async function confirm() {
    if (!matches || busy) return;
    setBusy(true);
    const r = await deleteClientAction({ clientId, confirmName: typed, cleanupBrevo })
      .catch(() => ({ ok: false as const, code: "network", message: "The server couldn't be reached. Check the Clients page to see whether the client still exists." }));
    setBusy(false);
    if (!r.ok) {
      toast({ tone: "error", title: "Client not deleted", description: r.message });
      if (r.code === "not_found") { setOpen(false); router.replace("/clients"); router.refresh(); }
      return;
    }
    try { window.sessionStorage.setItem(DELETION_NOTICE_KEY, JSON.stringify(r.data)); } catch { /* the toast still reports it */ }
    deletionNotices.notify();
    toast({ tone: "success", title: "Client permanently deleted", description: `${r.data.businessName} and all of its Revenue Recovery records were removed.` });
    setOpen(false);
    router.replace("/clients");
    router.refresh();
  }

  const c = summary?.counts;
  const brevoCount = summary ? summary.brevo.lists.length + summary.brevo.drafts.length : 0;
  return (
    <>
      <Button variant="danger" onClick={start} icon={<Trash2 className="size-4" aria-hidden />} data-testid="delete-client">Delete client</Button>
      <ConfirmDialog
        open={open}
        title={`Permanently delete ${name}?`}
        icon={<Trash2 className="size-5 text-[#c2352b]" />}
        confirmLabel="Delete permanently"
        confirmVariant="danger"
        confirmDisabled={!matches}
        loading={busy}
        onCancel={() => { if (!busy) setOpen(false); }}
        onConfirm={confirm}
        description={
          <>This deletes the client and <strong>every Revenue Recovery record that belongs to it</strong>. It can&rsquo;t be undone. Archive the client instead if you may need the records later.</>
        }
      >
        {loadError ? (
          <p className="rounded-xl bg-[#fdecea] p-3 text-sm text-[#a3261d]" data-testid="delete-load-error">{loadError}</p>
        ) : !summary || !c ? (
          <p className="flex items-center gap-2 text-sm text-muted"><Loader2 className="size-4 animate-spin" aria-hidden /> Counting what will be deleted…</p>
        ) : (
          <div className="space-y-4" data-testid="delete-summary">
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-xl bg-canvas p-3 text-sm">
              <Count label="Customer records" value={c.contacts} />
              <Count label="Imports" value={c.imports} />
              <Count label="Segments" value={c.segments} />
              <Count label="Campaigns" value={c.campaigns} />
              <Count label="Replies and leads" value={c.replies} />
              <Count label="Lead actions" value={c.leadActions} />
              <Count label="Revenue records" value={c.revenueEntries} />
              <Count label="Analyses" value={c.analyses} />
            </dl>
            {(summary.salesPence > 0 || summary.commissionPence > 0) && (
              <p className="text-xs text-muted">Removes {pounds(summary.salesPence)} of recovered sales and {pounds(summary.commissionPence)} of commission from the portfolio totals.</p>
            )}
            <p className="text-xs text-muted">Also removed: eligibility reviews and evidence, suppressions, segment memberships and exclusions, campaign strategies and copy, notes, notifications and this client&rsquo;s activity history.</p>

            <div className="rounded-xl border border-line p-3" data-testid="delete-brevo">
              <p className="flex items-center gap-1.5 text-sm font-semibold text-navy"><ExternalLink className="size-4" aria-hidden /> Brevo (outside Revenue Recovery)</p>
              {brevoCount === 0 ? (
                <p className="mt-1 text-xs text-muted">No Brevo lists or drafts are recorded for this client.</p>
              ) : (
                <>
                  <p className="mt-1 text-xs text-muted">Deleting here doesn&rsquo;t remove anything from Brevo. These were created for this client:</p>
                  <ul className="mt-2 space-y-1 text-xs text-ink">
                    {summary.brevo.lists.map((l) => <li key={`l${l.listId}`}>Contact list {l.listId}{l.listName ? `: ${l.listName}` : ""}</li>)}
                    {summary.brevo.drafts.map((d) => <li key={`d${d.brevoCampaignId}`}>Draft campaign {d.brevoCampaignId}: {d.campaignName}</li>)}
                  </ul>
                  {summary.brevoCleanupAvailable ? (
                    <label className="mt-2 flex items-start gap-2 text-sm text-navy">
                      <input type="checkbox" className="mt-0.5 size-4 shrink-0" checked={cleanupBrevo} onChange={(e) => setCleanupBrevo(e.target.checked)} />
                      Also ask the Brevo clean-up scenario to delete these lists and unsent drafts. Brevo contacts are never deleted.
                    </label>
                  ) : (
                    <p className="mt-2 text-xs text-muted">Automatic Brevo clean-up isn&rsquo;t connected, so remove these in Brevo yourself afterwards. They&rsquo;ll be listed on the Clients page. Brevo contacts are never deleted.</p>
                  )}
                </>
              )}
            </div>

            <div>
              <label htmlFor={`${id}-name`} className="text-sm font-semibold text-navy">Type <span className="select-all font-bold">{name}</span> to confirm</label>
              <input
                id={`${id}-name`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false}
                className="mt-1.5 block min-h-11 w-full rounded-xl border border-line bg-surface px-3 text-base text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                aria-describedby={`${id}-hint`}
              />
              <p id={`${id}-hint`} className="mt-1 text-xs text-muted">{matches ? "Name matches." : "The delete button stays disabled until the name matches exactly."}</p>
            </div>
          </div>
        )}
      </ConfirmDialog>
    </>
  );
}

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div className="min-w-0"><dt className="truncate text-xs text-muted">{label}</dt><dd className="font-semibold text-navy">{formatNumber(value)}</dd></div>
  );
}

/* ------------------------------------------------- notice on the Clients page */

const listeners = new Set<() => void>();
const deletionNotices = {
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
  notify() { listeners.forEach((l) => l()); },
  read(): string | null { try { return window.sessionStorage.getItem(DELETION_NOTICE_KEY); } catch { return null; } },
  clear() { try { window.sessionStorage.removeItem(DELETION_NOTICE_KEY); } catch { /* nothing stored */ } listeners.forEach((l) => l()); },
};

function parseReport(raw: string | null): ClientDeletionReport | null {
  if (!raw) return null;
  try { const r = JSON.parse(raw) as ClientDeletionReport; return r && typeof r.businessName === "string" ? r : null; } catch { return null; }
}

/** Shown once on the Clients page after a deletion: what was removed, and what (if anything) to remove in Brevo. */
export function DeletedClientNotice() {
  const raw = useSyncExternalStore(deletionNotices.subscribe, deletionNotices.read, () => null);
  const report = parseReport(raw);
  if (!report) return null;
  const { brevo } = report;
  const open = brevo.items.filter((i) => i.status !== "deleted" && i.status !== "not_found");
  return (
    <div role="status" className="mb-6 rounded-2xl border border-[#bfe5dc] bg-[#e8f6f3] p-4 text-sm text-[#0f5c4d]" data-testid="deleted-client-notice">
      <div className="flex items-start gap-3">
        <CheckCircle2 className="mt-0.5 size-5 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{report.businessName} was permanently deleted from Revenue Recovery.</p>
          <p className="mt-0.5 text-xs">
            Removed {formatNumber(report.deleted.contacts ?? 0)} customer records, {formatNumber(report.deleted.campaigns ?? 0)} campaigns,{" "}
            {formatNumber(report.deleted.replies ?? 0)} replies and {formatNumber(report.deleted.revenue_entries ?? 0)} revenue records.
          </p>
          {brevo.items.length > 0 && (
            <div className="mt-3 rounded-xl bg-surface p-3 text-ink" data-testid="deleted-client-brevo">
              <p className="flex items-center gap-1.5 font-semibold text-navy"><AlertTriangle className="size-4 text-[#8a4b00]" aria-hidden /> Brevo (outside Revenue Recovery)</p>
              <p className="mt-1 text-xs text-muted">
                {brevo.cleanup === "requested" ? "Brevo clean-up was requested. Only items Brevo confirmed are marked deleted."
                  : brevo.cleanup === "failed" ? "Brevo clean-up didn't answer properly, so nothing in Brevo is confirmed as deleted."
                  : brevo.cleanup === "not_configured" ? "Automatic Brevo clean-up isn't connected."
                  : "Brevo clean-up wasn't requested."}
                {open.length > 0 ? ` Remove the items below in Brevo (folder "${brevo.folderName}"). Never delete shared contacts.` : ""}
              </p>
              <ul className="mt-2 space-y-1 text-xs">
                {brevo.items.map((i) => (
                  <li key={`${i.type}${i.id}`} data-status={i.status}>
                    {i.type === "list" ? "Contact list" : "Draft campaign"} {i.id} ({i.name}): <strong>{BREVO_STATUS_LABELS[i.status]}</strong>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <button type="button" onClick={() => deletionNotices.clear()} className="grid size-9 shrink-0 place-items-center rounded-lg hover:bg-white/60" aria-label="Dismiss">
          <X className="size-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}
