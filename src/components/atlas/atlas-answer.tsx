import { AlertTriangle, CircleHelp, Lightbulb, MessageSquareQuote, PoundSterling, ShieldCheck, Target } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { formatMinor, MONEY_KIND_LABELS, type AtlasResponse } from "@/lib/atlas/contract";

const PRIORITY_TONE: Record<string, Tone> = { urgent: "rose", high: "amber", medium: "sky", low: "slate" };
const CONF_LABEL: Record<string, string> = { high: "High confidence", medium: "Medium confidence", low: "Low confidence" };

/** One structured Atlas answer. Advisory only: nothing here performs an action. */
export function AtlasAnswer({ r, provider }: { r: AtlasResponse; provider: "mock" | "make" | null }) {
  const knownMoney = r.financials.filter((f) => f.amount_minor !== null);
  return (
    <article className="space-y-4 rounded-2xl border border-line bg-white p-4 shadow-[var(--shadow-card)] sm:p-5" aria-label="Atlas answer">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 text-[15px] leading-relaxed font-semibold text-navy [overflow-wrap:anywhere]">{r.summary}</p>
        <span className="flex shrink-0 flex-wrap gap-1.5">
          <Badge tone={PRIORITY_TONE[r.priority]}>{r.priority[0].toUpperCase() + r.priority.slice(1)} priority</Badge>
          {provider === "mock" && <Badge tone="slate" dot={false}>Built-in rules</Badge>}
        </span>
      </header>
      {r.analysis && <p className="text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">{r.analysis}</p>}

      {r.warnings.length > 0 && (
        <ul className="space-y-1.5 rounded-xl bg-[#fff6e5] p-3 text-sm text-[#6b3a00]">
          {r.warnings.map((w, i) => <li key={i} className="flex gap-2"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />{w}</li>)}
        </ul>
      )}

      {r.recommendations.length > 0 && (
        <section>
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted uppercase"><Lightbulb className="size-3.5" aria-hidden />Recommendations</h3>
          <ul className="grid gap-2 md:grid-cols-2">
            {r.recommendations.map((x, i) => (
              <li key={i} className="rounded-xl border border-line p-3 text-sm">
                <p className="font-semibold text-navy">{x.title}</p>
                <p className="mt-1 text-ink">{x.detail}</p>
                <p className="mt-2 flex flex-wrap gap-1.5"><Badge tone={PRIORITY_TONE[x.priority]} dot={false}>{x.priority}</Badge><Badge tone="slate" dot={false}>{CONF_LABEL[x.confidence]}</Badge></p>
                {x.evidence.length > 0 && <p className="mt-1.5 text-xs text-muted">Evidence: {x.evidence.join("; ")}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {r.opportunities.length > 0 && (
        <section>
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted uppercase"><Target className="size-3.5" aria-hidden />Opportunities</h3>
          <ul className="grid gap-2 md:grid-cols-2">
            {r.opportunities.map((o, i) => (
              <li key={i} className="rounded-xl border border-line bg-canvas p-3 text-sm">
                <p className="font-semibold text-navy">{o.title}</p>
                <p className="mt-1 text-ink">{o.description}</p>
                <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  <div><dt className="inline text-muted">Customers: </dt><dd className="inline font-semibold text-navy">{o.customer_count ?? "Not known"}</dd></div>
                  {o.value && <div><dt className="inline text-muted">{MONEY_KIND_LABELS[o.value.kind]}: </dt><dd className="inline font-semibold text-navy">{formatMinor(o.value)}</dd></div>}
                </dl>
                <p className="mt-2 flex flex-wrap gap-1.5"><Badge tone={PRIORITY_TONE[o.priority]} dot={false}>{o.priority}</Badge><Badge tone="slate" dot={false}>{CONF_LABEL[o.confidence]}</Badge></p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {r.suggested_message && (
        <section className="rounded-xl border border-dashed border-brand/40 bg-brand-50 p-3 text-sm">
          <h3 className="mb-1 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-brand uppercase"><MessageSquareQuote className="size-3.5" aria-hidden />Suggested {r.suggested_message.channel === "sms" ? "SMS" : "email"} wording</h3>
          <p className="whitespace-pre-line text-ink [overflow-wrap:anywhere]">{r.suggested_message.text}</p>
          <p className="mt-2 text-xs text-muted">A suggestion only — it is not sent. Copy it into a campaign draft, where it needs checking and approval.</p>
        </section>
      )}

      {r.suggested_actions.length > 0 && (
        <section>
          <h3 className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">Suggested next steps (for you to decide)</h3>
          <ul className="flex flex-wrap gap-2 text-sm">{r.suggested_actions.map((a, i) => <li key={i} className="rounded-full bg-canvas px-3 py-1 text-navy">{a.label}</li>)}</ul>
        </section>
      )}

      <section>
        <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted uppercase"><PoundSterling className="size-3.5" aria-hidden />Financial summary</h3>
        <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-2">
          {r.financials.map((f) => (
            <div key={f.kind} className="flex justify-between gap-3 border-b border-line/60 py-1">
              <dt className="text-muted">{MONEY_KIND_LABELS[f.kind]}</dt>
              <dd className={f.amount_minor === null ? "text-muted" : "font-semibold text-navy"} title={f.basis}>{formatMinor(f)}</dd>
            </div>
          ))}
        </dl>
        {knownMoney.length === 0 && <p className="mt-1 text-xs text-muted">No financial figures are recorded yet. Unknown values are shown as &ldquo;Not known&rdquo;, never as £0.</p>}
      </section>

      {r.missing_information.length > 0 && (
        <details className="text-sm">
          <summary className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-brand"><CircleHelp className="size-3.5" aria-hidden />Missing information ({r.missing_information.length})</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-muted">{r.missing_information.map((m, i) => <li key={i}>{m}</li>)}</ul>
        </details>
      )}
      {r.supporting_evidence.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-xs font-semibold text-brand">Supporting evidence</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-muted">{r.supporting_evidence.map((m, i) => <li key={i}>{m}</li>)}</ul>
        </details>
      )}
      <p className="flex items-center gap-1.5 border-t border-line pt-3 text-xs text-muted"><ShieldCheck className="size-3.5" aria-hidden />Atlas advises only. It can&apos;t send messages, approve campaigns, change suppressions, appointments, payments or permissions.{r.requires_human_review ? " A person must review this before acting." : ""}</p>
    </article>
  );
}
