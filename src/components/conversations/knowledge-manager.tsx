"use client";

import { useState } from "react";
import { BookOpen } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAction } from "@/components/revenue-intelligence/use-action";
import { knowledgeTransitionAction, saveKnowledgeAction } from "@/lib/actions/conversations";
import type { Knowledge } from "@/lib/data/conversations";

const KINDS: Record<string, string> = { service: "Service", coverage_area: "Coverage area", hours: "Opening hours", price: "Approved price range", faq: "FAQ", tone: "Tone of voice", exclusion: "Exclusion (we don't do this)", escalation: "Escalation contact" };
const input = "mt-1 block w-full rounded-xl border border-line px-3 py-2 text-sm";
const money = (p: number | null) => (p === null ? "" : (p / 100).toFixed(2));

/** Client knowledge: write a draft, submit for review, an owner/admin publishes. Atlas uses only published records. */
export function KnowledgeManager({ clientId, records, isAdmin, canEdit }: { clientId: string; records: Knowledge[]; isAdmin: boolean; canEdit: boolean }) {
  const { run, pending, error } = useAction();
  const [editing, setEditing] = useState<Knowledge | null>(null);
  const [kind, setKind] = useState("faq");
  const [form, setForm] = useState({ title: "", body: "", serviceKey: "", min: "", max: "" });
  const start = (k: Knowledge | null) => { setEditing(k); setKind(k?.kind ?? "faq"); setForm({ title: k?.title ?? "", body: k?.body ?? "", serviceKey: k?.serviceKey ?? "", min: money(k?.priceMinPence ?? null), max: money(k?.priceMaxPence ?? null) }); };
  const pence = (v: string) => (v.trim() === "" ? null : Math.round(Number(v) * 100));
  return (
    <div className="space-y-6">
      {canEdit && (
        <form className="space-y-3 rounded-2xl border border-line bg-surface p-4 shadow-card" onSubmit={(e) => { e.preventDefault();
          run(() => saveKnowledgeAction({ id: editing?.id ?? null, clientId, kind, serviceKey: form.serviceKey || null, title: form.title, body: form.body,
            priceMinPence: kind === "price" ? pence(form.min) : null, priceMaxPence: kind === "price" ? pence(form.max) : null }), { success: editing?.status === "published" ? "New draft version saved" : "Draft saved", onDone: () => start(null) }); }}>
          <h2 className="text-[15px] font-semibold text-navy">{editing ? `Edit "${editing.title}"${editing.status === "published" ? " (creates a new draft version)" : ""}` : "Add knowledge"}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-semibold text-muted">Type<select className={input} value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="text-xs font-semibold text-muted">Title<input className={input} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required minLength={2} maxLength={120} /></label>
          </div>
          <label className="block text-xs font-semibold text-muted">Text<textarea className={`${input} min-h-20`} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} required minLength={2} maxLength={2000} /></label>
          {(kind === "price" || kind === "service") && <label className="block text-xs font-semibold text-muted">Service key (e.g. boiler)<input className={input} value={form.serviceKey} onChange={(e) => setForm({ ...form, serviceKey: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "") })} maxLength={40} /></label>}
          {kind === "price" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-semibold text-muted">From (£)<input className={input} inputMode="decimal" value={form.min} onChange={(e) => setForm({ ...form, min: e.target.value })} required /></label>
              <label className="text-xs font-semibold text-muted">To (£)<input className={input} inputMode="decimal" value={form.max} onChange={(e) => setForm({ ...form, max: e.target.value })} required /></label>
            </div>
          )}
          {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
          <div className="flex gap-2"><Button type="submit" loading={pending}>Save draft</Button>{editing && <Button variant="ghost" onClick={() => start(null)}>Cancel</Button>}</div>
        </form>
      )}
      {records.length === 0 ? <p className="flex items-center gap-2 text-sm text-muted"><BookOpen className="size-4" aria-hidden />No knowledge yet. Atlas will say when it can&apos;t answer.</p> : (
        <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-card">
          {records.map((k) => (
            <li key={k.id} className="p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-navy">{k.title}</span><Badge tone="slate">{KINDS[k.kind] ?? k.kind}</Badge><span className="text-xs text-muted">v{k.version}</span>
                <Badge tone={k.status === "published" ? "teal" : k.status === "in_review" ? "amber" : "slate"}>{k.status.replace("_", " ")}</Badge>
              </div>
              <p className="mt-1 whitespace-pre-wrap text-sm">{k.body}</p>
              {k.kind === "price" && k.priceMinPence !== null && <p className="text-sm font-semibold">£{(k.priceMinPence / 100).toLocaleString("en-GB")} – £{((k.priceMaxPence ?? 0) / 100).toLocaleString("en-GB")}</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                {canEdit && k.status !== "retired" && <Button size="sm" variant="ghost" onClick={() => start(k)}>Edit</Button>}
                {canEdit && k.status === "draft" && <Button size="sm" variant="secondary" onClick={() => run(() => knowledgeTransitionAction({ id: k.id, action: "submit" }), { success: "Submitted for review" })}>Submit for review</Button>}
                {isAdmin && k.status === "in_review" && <Button size="sm" onClick={() => run(() => knowledgeTransitionAction({ id: k.id, action: "publish" }), { success: "Published" })}>Publish</Button>}
                {canEdit && k.status === "in_review" && <Button size="sm" variant="ghost" onClick={() => run(() => knowledgeTransitionAction({ id: k.id, action: "return" }), { success: "Returned to draft" })}>Return to draft</Button>}
                {isAdmin && k.status === "published" && <Button size="sm" variant="ghost" onClick={() => run(() => knowledgeTransitionAction({ id: k.id, action: "retire" }), { success: "Retired" })}>Retire</Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
