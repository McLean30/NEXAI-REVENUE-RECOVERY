import Link from "next/link";
import { AlertTriangle, ArrowUpRight, CircleHelp, Lightbulb, MessageSquareQuote, PoundSterling, ShieldCheck, Target } from "lucide-react";
import { formatMinor, MONEY_KIND_LABELS, POTENTIAL_MONEY_KINDS, type AtlasResponse } from "@/lib/atlas/contract";
import { SECTION_LINKS } from "@/lib/atlas/links";
import { cn } from "@/lib/utils";
import { styles } from "./visual/atlas-styles";

type Tone = "rose" | "amber" | "sky" | "slate";
const PRIORITY_TONE: Record<string, Tone> = { urgent: "rose", high: "amber", medium: "sky", low: "slate" };
const CONF_LABEL: Record<string, string> = { high: "High confidence", medium: "Medium confidence", low: "Low confidence" };
const Tag = ({ tone, children }: { tone: Tone; children: React.ReactNode }) => <span className={styles.tag} data-tone={tone}>{children}</span>;

/** Only dashboard paths; record links were checked against the facts when the answer was stored. */
const RECORD_LINK = /^\/(replies-leads\/conversations|revenue-intelligence\/(quotations|diary|jobs)|customer-intelligence\/opportunities|campaign-studio\/follow-ups)\/[0-9a-f-]{36}(#[a-z]+)?$/;
const safeLink = (l: string | null | undefined) => (l && (RECORD_LINK.test(l) || SECTION_LINKS.has(l)) ? l : null);
const OpenLink = ({ href }: { href: string | null }) => href ? (
  <Link href={href} className={cn(styles.summaryLink, "inline-flex min-h-11 items-center gap-1 text-sm sm:min-h-0")}>Open<ArrowUpRight className="size-3.5" aria-hidden /></Link>
) : null;

/** Each warning once (older stored answers may repeat one). */
const uniqueWarnings = (ws: string[]) => {
  const seen = new Set<string>();
  return ws.filter((w) => { const k = w.toLowerCase().replace(/[^a-z0-9£]+/g, " ").trim(); if (!k || seen.has(k)) return false; seen.add(k); return true; });
};

/** One structured Atlas answer. Advisory only: nothing here performs an action. */
export function AtlasAnswer({ r, provider }: { r: AtlasResponse; provider: "mock" | "make" | null }) {
  const knownMoney = r.financials.filter((f) => f.amount_minor !== null);
  const potential = r.financials.filter((f) => POTENTIAL_MONEY_KINDS.has(f.kind));
  const confirmed = r.financials.filter((f) => !POTENTIAL_MONEY_KINDS.has(f.kind) && f.kind !== "historical_revenue");
  const history = r.financials.filter((f) => f.kind === "historical_revenue");
  const warnings = uniqueWarnings(r.warnings);
  return (
    <article className={cn(styles.answer, "space-y-5 p-4 sm:p-6")} aria-label="Atlas answer">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <p className={cn(styles.answerTitle, "min-w-0 text-[15px] leading-relaxed font-semibold [overflow-wrap:anywhere]")}>{r.summary}</p>
        <span className="flex shrink-0 flex-wrap gap-1.5">
          <Tag tone={PRIORITY_TONE[r.priority]}>{r.priority[0].toUpperCase() + r.priority.slice(1)} priority</Tag>
          {provider === "mock" && <Tag tone="slate">Built-in rules</Tag>}
        </span>
      </header>
      {r.analysis && <p className="text-sm leading-relaxed [overflow-wrap:anywhere]">{r.analysis}</p>}

      {warnings.length > 0 && (
        <ul className={cn(styles.warn, "space-y-1.5")}>
          {warnings.map((w, i) => <li key={i} className="flex gap-2"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />{w}</li>)}
        </ul>
      )}

      {r.recommendations.length > 0 && (
        <section>
          <h3 className={styles.sectionLabel}><Lightbulb className="size-3.5" aria-hidden />Recommendations</h3>
          <ul className="grid gap-2 md:grid-cols-2">
            {r.recommendations.map((x, i) => (
              <li key={i} className={styles.tile}>
                <p className={styles.tileTitle}>{x.title}</p>
                <p className="mt-1 leading-relaxed">{x.detail}</p>
                {x.value && x.value.amount_minor !== null && (
                  <p className="mt-1.5 text-xs"><span className={styles.muted}>{POTENTIAL_MONEY_KINDS.has(x.value.kind) ? "Potential: " : `${MONEY_KIND_LABELS[x.value.kind]}: `}</span><span className={cn(styles.strong, "tabular-nums")}>{formatMinor(x.value)}</span></p>
                )}
                <p className="mt-2 flex flex-wrap items-center gap-1.5"><Tag tone={PRIORITY_TONE[x.priority]}>{x.priority}</Tag><Tag tone="slate">{CONF_LABEL[x.confidence]}</Tag><OpenLink href={safeLink(x.link)} /></p>
                {x.evidence.length > 0 && (
                  <details className="mt-1.5 text-xs"><summary className={styles.summaryLink}>Evidence</summary><ul className={cn(styles.muted, "mt-1 list-disc space-y-0.5 pl-4")}>{x.evidence.map((e, j) => <li key={j}>{e}</li>)}</ul></details>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {r.opportunities.length > 0 && (
        <section>
          <h3 className={styles.sectionLabel}><Target className="size-3.5" aria-hidden />Opportunities</h3>
          <ul className="grid gap-2 md:grid-cols-2">
            {r.opportunities.map((o, i) => (
              <li key={i} className={styles.tile}>
                <p className={styles.tileTitle}>{o.title}</p>
                <p className="mt-1 leading-relaxed">{o.description}</p>
                <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  <div><dt className={cn(styles.muted, "inline")}>Customers: </dt><dd className={cn(styles.strong, "inline")}>{o.customer_count ?? "Not known"}</dd></div>
                  {o.value && <div><dt className={cn(styles.muted, "inline")}>{MONEY_KIND_LABELS[o.value.kind]}: </dt><dd className={cn(styles.strong, "inline tabular-nums")}>{formatMinor(o.value)}</dd></div>}
                </dl>
                <p className="mt-2 flex flex-wrap items-center gap-1.5"><Tag tone={PRIORITY_TONE[o.priority]}>{o.priority}</Tag><Tag tone="slate">{CONF_LABEL[o.confidence]}</Tag><OpenLink href={safeLink(o.link)} /></p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {r.suggested_message && (
        <section className={styles.suggested}>
          <h3 className={styles.sectionLabel}><MessageSquareQuote className="size-3.5" aria-hidden />Suggested {r.suggested_message.channel === "sms" ? "SMS" : "email"} wording</h3>
          <p className="whitespace-pre-line text-[#e3ecf7] [overflow-wrap:anywhere]">{r.suggested_message.text}</p>
          <p className={cn(styles.muted, "mt-2 text-xs")}>A suggestion only — it is not sent. Copy it into a campaign draft, where it needs checking and approval.</p>
        </section>
      )}

      {r.suggested_actions.length > 0 && (
        <section>
          <h3 className={styles.sectionLabel}>Suggested next steps (for you to decide)</h3>
          <ul className="flex flex-wrap gap-2 text-sm">{r.suggested_actions.map((a, i) => <li key={i} className={styles.step}>{a.label}</li>)}</ul>
        </section>
      )}

      {r.financials.length > 0 && (
        <section>
          <h3 className={styles.sectionLabel}><PoundSterling className="size-3.5" aria-hidden />Financial summary</h3>
          {confirmed.length > 0 && (
            <>
              <p className={cn(styles.muted, "mt-1 text-xs font-medium tracking-wide uppercase")}>Confirmed</p>
              <dl className="grid gap-x-6 gap-y-0.5 text-sm sm:grid-cols-2">
                {confirmed.map((f) => (
                  <div key={f.kind} className={styles.money}>
                    <dt className={styles.muted}>{MONEY_KIND_LABELS[f.kind]}</dt>
                    <dd className={f.amount_minor === null ? styles.muted : styles.strong} title={f.basis}>{formatMinor(f)}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          {potential.some((f) => f.amount_minor !== null) && (
            <>
              <p className={cn(styles.muted, "mt-3 text-xs font-medium tracking-wide uppercase")}>Potential (not yet won)</p>
              <dl className="grid gap-x-6 gap-y-0.5 text-sm sm:grid-cols-2">
                {potential.filter((f) => f.amount_minor !== null).map((f) => (
                  <div key={f.kind} className={styles.money}>
                    <dt className={styles.muted}>{MONEY_KIND_LABELS[f.kind]}</dt>
                    <dd className={styles.strong} title={f.basis}>{formatMinor(f)}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          {history.length > 0 && (
            <>
              <p className={cn(styles.muted, "mt-3 text-xs font-medium tracking-wide uppercase")}>History (imported records)</p>
              <dl className="grid gap-x-6 gap-y-0.5 text-sm sm:grid-cols-2">
                {history.map((f) => (
                  <div key={f.kind} className={styles.money}>
                    <dt className={styles.muted}>{MONEY_KIND_LABELS[f.kind]}</dt>
                    <dd className={f.amount_minor === null ? styles.muted : styles.strong} title={f.basis}>{formatMinor(f)}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          {knownMoney.length === 0 && <p className={cn(styles.muted, "mt-1 text-xs")}>No financial figures are recorded yet. Unknown values are shown as &ldquo;Not known&rdquo;, never as £0.</p>}
        </section>
      )}

      {r.missing_information.length > 0 && (
        <details className="text-sm">
          <summary className={cn(styles.summaryLink, "flex items-center gap-1.5")}><CircleHelp className="size-3.5" aria-hidden />Missing information ({r.missing_information.length})</summary>
          <ul className={cn(styles.muted, "mt-2 list-disc space-y-1 pl-5")}>{r.missing_information.map((m, i) => <li key={i}>{m}</li>)}</ul>
        </details>
      )}
      {r.supporting_evidence.length > 0 && (
        <details className="text-sm">
          <summary className={styles.summaryLink}>How Atlas worked this out</summary>
          <ul className={cn(styles.muted, "mt-2 list-disc space-y-1 pl-5")}>{r.supporting_evidence.map((m, i) => <li key={i}>{m}</li>)}</ul>
        </details>
      )}
      <p className={styles.footnote}><ShieldCheck className="size-3.5 shrink-0" aria-hidden />Atlas advises only. It can&apos;t send messages, approve campaigns, change suppressions, appointments, payments or permissions.{r.requires_human_review ? " A person must review this before acting." : ""}</p>
    </article>
  );
}
