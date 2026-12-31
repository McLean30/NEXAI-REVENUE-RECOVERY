"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Archive, Bot, Loader2, MessageSquarePlus, Send, Sparkles } from "lucide-react";
import { useToast } from "@/components/ui/toast";
import { archiveAtlasConversationAction, askAtlasAction, checkAtlasRunAction, startAtlasConversationAction } from "@/lib/actions/atlas";
import { QUICK_ACTIONS, type AtlasRequestType } from "@/lib/atlas/contract";
import type { AtlasConversationSummary, AtlasMessageView } from "@/lib/data/atlas";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AtlasAnswer } from "./atlas-answer";
import { useAtlasVisual } from "./visual/atlas-visual-context";
import { styles } from "./visual/atlas-styles";

/** Event timestamps for the visual state (only ever called from handlers and effects). */
const stamp = () => Date.now();

function AButton({ primary, loading, icon, children, className, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean; loading?: boolean; icon?: ReactNode }) {
  return (
    <button type="button" {...rest} disabled={disabled || loading} aria-busy={loading || undefined} className={cn(primary ? styles.buttonPrimary : styles.button, className)}>
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function AtlasWorkspace({
  clients, conversations, activeId, messages, isAdmin, providerLabel, suggested = null, focus = null, pendingRun = null,
}: {
  clients: { id: string; businessName: string }[];
  conversations: AtlasConversationSummary[];
  activeId: string | null;
  messages: AtlasMessageView[];
  /** A request in this conversation Atlas is still working on (checked for automatically). */
  pendingRun?: string | null;
  isAdmin: boolean;
  providerLabel: string;
  /** A quick action suggested by the page that linked here; shown first and highlighted (never run automatically). */
  suggested?: string | null;
  /** A record-specific question (explain an opportunity or a customer), offered first; never run automatically. */
  focus?: { type: AtlasRequestType; label: string; prompt: string } | null;
}) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [scope, setScope] = useState<string>(clients[0]?.id ?? (isAdmin ? "all" : ""));
  const [text, setText] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [slowRun, setSlowRun] = useState<string | null>(pendingRun);
  const [checking, setChecking] = useState(false);
  /** After this many automatic checks (about 4 minutes) the page stops and offers a manual check. */
  const [autoChecks, setAutoChecks] = useState(0);
  const MAX_AUTO_CHECKS = 20;
  // Opening another conversation that has a request in progress picks it up too.
  const [seenPending, setSeenPending] = useState(pendingRun);
  if (pendingRun !== seenPending) {
    setSeenPending(pendingRun);
    if (pendingRun) { setSlowRun(pendingRun); setAutoChecks(0); }
  }
  const [, startTransition] = useTransition();
  const active = conversations.find((c) => c.id === activeId) ?? null;
  const clientName = (cid: string | null) => (cid === null ? "All clients" : clients.find((c) => c.id === cid)?.businessName ?? "Client");

  // --- Visual state: mirrors real application state only --------------------
  const visual = useAtlasVisual();
  const [typingAt, setTypingAt] = useState(0);
  const [focused, setFocused] = useState(false);
  const [failedAt, setFailedAt] = useState(0);
  const [answeredAt, setAnsweredAt] = useState(0);
  const [now, setNow] = useState(0);
  const answerCount = messages.filter((m) => m.role !== "operator").length;
  const seen = useRef({ conv: activeId, count: answerCount });
  const askedIn = useRef<string | null>(null);
  useEffect(() => {
    // A new Atlas answer arrived in the conversation on screen (including the first
    // answer of a conversation just started from here).
    const before = seen.current.conv === activeId ? seen.current.count : askedIn.current === activeId ? 0 : answerCount;
    if (answerCount > before) setAnsweredAt(Date.now());
    seen.current = { conv: activeId, count: answerCount };
  }, [activeId, answerCount]);
  const recentTyping = focused && text.trim() !== "" && now - typingAt < 1400;
  const [asking, setAsking] = useState(false);
  const visualState = asking || pending !== null || slowRun !== null ? "thinking"
    : failedAt > 0 && now - failedAt < 7000 ? "error"
    : answeredAt > 0 && now - answeredAt < 2200 ? "responding"
    : recentTyping ? "typing" : "idle";
  useEffect(() => {
    // Re-evaluate the time-bounded states (typing pause, answer wave, error tint).
    const t = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => { visual.setVisualState(visualState); }, [visual, visualState]);
  const conversationOnScreen = messages.length > 0 || pending !== null || active !== null;
  // Every quick action stays available; once a conversation is open the list is shortened
  // (suggested first) so the conversation itself is the focus.
  const orderedActions = [...QUICK_ACTIONS].sort((a, b) => Number(b.type === suggested) - Number(a.type === suggested));
  const [showAllActions, setShowAllActions] = useState(false);
  const visibleActions = conversationOnScreen ? 6 : 12;
  useEffect(() => { visual.setCompact(conversationOnScreen); }, [visual, conversationOnScreen]);
  useEffect(() => () => { visual.setVisualState("idle"); }, [visual]);

  async function newConversation(): Promise<string | null> {
    const r = await startAtlasConversationAction(scope === "all" ? null : scope);
    if (!r.ok) { setFailedAt(stamp()); toast({ tone: "error", title: "Couldn't start", description: r.message }); return null; }
    router.push(`/atlas?c=${r.data.id}`);
    return r.data.id;
  }

  async function ask(message: string, requestType: AtlasRequestType) {
    setAsking(true);
    try {
      await askInner(message, requestType);
    } finally {
      setAsking(false);
    }
  }

  async function askInner(message: string, requestType: AtlasRequestType) {
    let convId = active?.id ?? null;
    if (!convId) convId = await newConversation();
    if (!convId) return;
    askedIn.current = convId;
    setPending(message);
    setFailedAt(0);
    const r = await askAtlasAction({ conversationId: convId, message, requestType });
    setPending(null);
    if (!r.ok) { setFailedAt(stamp()); toast({ tone: "error", title: "Atlas couldn't answer", description: r.message }); return; }
    setText("");
    if (r.data.status === "pending") setSlowRun(r.data.requestId);
    startTransition(() => router.refresh());
  }

  // Reads the answer of the run already started — never starts it again — so checking
  // automatically is safe: each check waits up to ~12 s on the server for Make to finish.
  async function checkSlow(manual = false) {
    if (!slowRun) return;
    setChecking(true);
    const r = await checkAtlasRunAction(slowRun);
    setChecking(false);
    if (!r.ok) {
      if (r.code === "finished") { setSlowRun(null); startTransition(() => router.refresh()); return; }
      if (manual || r.code !== "uncertain") {
        setSlowRun(null);
        toast({ tone: "error", title: "No answer", description: r.message });
        startTransition(() => router.refresh());
        return;
      }
    }
    if (r.ok && r.data.status === "answered") { setSlowRun(null); setAutoChecks(0); startTransition(() => router.refresh()); return; }
    if (manual) { setAutoChecks(0); toast({ tone: "success", title: "Atlas is still working", description: "It'll keep checking. The question won't be sent twice." }); }
    else setAutoChecks((n) => n + 1);
  }
  useEffect(() => {
    if (!slowRun || checking || autoChecks >= MAX_AUTO_CHECKS) return;
    const t = window.setTimeout(() => { void checkSlow(); }, autoChecks === 0 ? 300 : 1500);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slowRun, checking, autoChecks]);

  return (
    <div className="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
      <aside className="min-w-0 space-y-4">
        <div className={cn(styles.panel, "space-y-3 p-4")}>
          <div>
            <label htmlFor={`${id}-s`} className={styles.label}>Client <span aria-hidden className="text-[#ff9db0]">*</span></label>
            <select id={`${id}-s`} required value={scope} onChange={(e) => setScope(e.target.value)} className={styles.select}>
              {isAdmin && <option value="all">All clients</option>}
              {clients.map((c) => <option key={c.id} value={c.id}>{c.businessName}</option>)}
            </select>
          </div>
          <AButton className="w-full" icon={<MessageSquarePlus className="size-4" aria-hidden />} onClick={newConversation} disabled={!scope}>New conversation</AButton>
        </div>
        <div className={styles.panel}>
          <h2 className={cn(styles.panelTitle, "px-4 py-3")}>History</h2>
          {conversations.length === 0 ? <p className={cn(styles.muted, "px-4 pb-4 text-sm")}>No conversations yet.</p> : (
            <ul className={styles.history}>
              {conversations.map((c) => (
                <li key={c.id}>
                  <Link href={`/atlas?c=${c.id}`} aria-current={c.id === activeId ? "page" : undefined} className={styles.historyItem}>
                    <span className="block truncate font-medium text-[#f1f7ff]">{c.title}</span>
                    <span className={cn(styles.muted, "block text-xs")}>{clientName(c.clientId)} · {formatDateTime(c.updatedAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>

      <section className="min-w-0 space-y-4" aria-label="Conversation">
        <div className={cn(styles.panel, "p-4 sm:p-5")}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl border border-[#00d9ff]/30 bg-[#00d9ff]/10 text-[#9af5ff]" aria-hidden><Bot className="size-[18px]" /></span>
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-[#f1f7ff] [overflow-wrap:anywhere]">{active ? active.title : "Ask Atlas"}</h2>
                <p className={cn(styles.muted, "mt-0.5 text-sm")}>{active ? `${clientName(active.clientId)} · ${providerLabel}` : `Your AI revenue manager. ${providerLabel}`}</p>
              </div>
            </div>
            {active && <AButton icon={<Archive className="size-4" aria-hidden />} onClick={async () => { await archiveAtlasConversationAction(active.id); router.push("/atlas"); }}>Archive</AButton>}
          </div>
          <p className={cn(styles.label, "mt-4")}>Quick actions</p>
          <div className="flex flex-wrap gap-2">
            {focus && (
              <button type="button" disabled={pending !== null || !scope} onClick={() => ask(focus.prompt, focus.type)} className={cn(styles.chip, styles.chipStrong)}>
                {focus.label}
              </button>
            )}
            {orderedActions.slice(0, showAllActions ? orderedActions.length : visibleActions).map((q) => (
              <button key={q.type} type="button" disabled={pending !== null || !scope} onClick={() => ask(q.prompt, q.type)}
                className={cn(styles.chip, q.type === suggested && styles.chipStrong)}>
                {q.label}
              </button>
            ))}
            {orderedActions.length > visibleActions && (
              <button type="button" aria-expanded={showAllActions} onClick={() => setShowAllActions((v) => !v)} className={cn(styles.chip, "text-[#9af5ff]")}>
                {showAllActions ? "Fewer quick actions" : `More quick actions (${orderedActions.length - visibleActions})`}
              </button>
            )}
          </div>
        </div>

        {messages.length === 0 && !pending ? (
          <div className={cn(styles.panel, "flex flex-col items-center px-6 py-8 text-center")}>
            <span className="grid size-11 place-items-center rounded-2xl border border-[#00d9ff]/30 bg-[#00d9ff]/10 text-[#9af5ff]" aria-hidden><Sparkles className="size-5" /></span>
            <h3 className="mt-3 text-base font-semibold text-[#f1f7ff]">Start with a quick action</h3>
            <p className={cn(styles.muted, "mt-1 max-w-md text-sm leading-relaxed")}>Atlas reads the client&apos;s customers, quotations, replies, campaigns, revenue and SMS health, and suggests what to do. It never acts on its own.</p>
          </div>
        ) : (
          <ol className="space-y-4">
            {messages.map((m) => (
              <li key={m.id} className={m.role === "operator" ? "flex justify-end" : ""}>
                {m.role === "operator" ? (
                  <p className={styles.bubble}>{m.content}</p>
                ) : m.response ? <AtlasAnswer r={m.response} provider={m.provider} /> : <p className={cn(styles.muted, "text-sm")}>{m.content}</p>}
              </li>
            ))}
            {slowRun && !pending && (
              <li className={cn(styles.panel, styles.status)} aria-live="polite">
                <span className={styles.pulseDot} aria-hidden />
                <span className="flex-1">{autoChecks < MAX_AUTO_CHECKS
                  ? "Atlas is still working — the answer will appear here automatically. Your question won't be sent twice."
                  : "Atlas is taking much longer than usual. Your question won't be sent twice."}</span>
                {autoChecks >= MAX_AUTO_CHECKS && <AButton loading={checking} onClick={() => checkSlow(true)}>Check for answer</AButton>}
              </li>
            )}
            {pending && (
              <>
                <li className="flex justify-end"><p className={styles.bubble}>{pending}</p></li>
                <li className={cn(styles.status, "px-1")} aria-live="polite"><span className={styles.pulseDot} aria-hidden />Atlas is thinking…</li>
              </>
            )}
          </ol>
        )}

        <form className={styles.composer} onSubmit={(e) => { e.preventDefault(); if (text.trim()) ask(text.trim(), "chat"); }}>
          <label htmlFor={`${id}-q`} className="sr-only">Ask Atlas</label>
          <div className="flex items-end gap-2">
            <textarea id={`${id}-q`} rows={2} value={text} maxLength={2000} placeholder="Ask about customers, leads, campaigns or revenue…"
              onChange={(e) => { setText(e.target.value); const t = stamp(); setTypingAt(t); setNow(t); }}
              onFocus={(e) => { setFocused(true); const el = e.currentTarget; window.setTimeout(() => el.scrollIntoView({ block: "nearest" }), 300); }}
              onBlur={() => setFocused(false)}
              className={cn(styles.textarea, "min-h-0 flex-1")} />
            <AButton type="submit" primary loading={pending !== null} disabled={!text.trim() || !scope} icon={<Send className="size-4" aria-hidden />}>Ask</AButton>
          </div>
        </form>
      </section>
    </div>
  );
}
