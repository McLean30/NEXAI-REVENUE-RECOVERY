"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Archive, Bot, Loader2, MessageSquarePlus, Send, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Select, Textarea } from "@/components/ui/form-controls";
import { EmptyState } from "@/components/ui/misc";
import { useToast } from "@/components/ui/toast";
import { archiveAtlasConversationAction, askAtlasAction, checkAtlasRunAction, startAtlasConversationAction } from "@/lib/actions/atlas";
import { QUICK_ACTIONS, type AtlasRequestType } from "@/lib/atlas/contract";
import type { AtlasConversationSummary, AtlasMessageView } from "@/lib/data/atlas";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AtlasAnswer } from "./atlas-answer";

export function AtlasWorkspace({
  clients, conversations, activeId, messages, isAdmin, providerLabel, suggested = null, focus = null,
}: {
  clients: { id: string; businessName: string }[];
  conversations: AtlasConversationSummary[];
  activeId: string | null;
  messages: AtlasMessageView[];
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
  const [slowRun, setSlowRun] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [, startTransition] = useTransition();
  const active = conversations.find((c) => c.id === activeId) ?? null;
  const clientName = (cid: string | null) => (cid === null ? "All clients" : clients.find((c) => c.id === cid)?.businessName ?? "Client");

  async function newConversation(): Promise<string | null> {
    const r = await startAtlasConversationAction(scope === "all" ? null : scope);
    if (!r.ok) { toast({ tone: "error", title: "Couldn't start", description: r.message }); return null; }
    router.push(`/atlas?c=${r.data.id}`);
    return r.data.id;
  }

  async function ask(message: string, requestType: AtlasRequestType) {
    let convId = active?.id ?? null;
    if (!convId) convId = await newConversation();
    if (!convId) return;
    setPending(message);
    const r = await askAtlasAction({ conversationId: convId, message, requestType });
    setPending(null);
    if (!r.ok) { toast({ tone: "error", title: "Atlas couldn't answer", description: r.message }); return; }
    setText("");
    if (r.data.status === "pending") setSlowRun(r.data.requestId);
    startTransition(() => router.refresh());
  }

  async function checkSlow() {
    if (!slowRun) return;
    setChecking(true);
    const r = await checkAtlasRunAction(slowRun);
    setChecking(false);
    if (!r.ok) {
      if (r.code === "finished") setSlowRun(null);
      toast({ tone: r.code === "finished" ? "success" : "error", title: r.code === "finished" ? "Already answered" : "No answer yet", description: r.message });
      startTransition(() => router.refresh());
      return;
    }
    if (r.data.status === "answered") { setSlowRun(null); startTransition(() => router.refresh()); }
    else toast({ tone: "success", title: "Atlas is still working", description: "Check again in a moment. The question won't be sent twice." });
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
      <aside className="min-w-0 space-y-4">
        <Card>
          <CardBody className="space-y-3">
            <Field id={`${id}-s`} label="Client" required>
              <Select id={`${id}-s`} value={scope} onChange={(e) => setScope(e.target.value)}>
                {isAdmin && <option value="all">All clients</option>}
                {clients.map((c) => <option key={c.id} value={c.id}>{c.businessName}</option>)}
              </Select>
            </Field>
            <Button className="w-full" variant="secondary" icon={<MessageSquarePlus className="size-4" aria-hidden />} onClick={newConversation} disabled={!scope}>New conversation</Button>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="History" />
          {conversations.length === 0 ? <p className="px-5 pb-5 text-sm text-muted">No conversations yet.</p> : (
            <ul className="max-h-[28rem] divide-y divide-line overflow-auto border-t border-line">
              {conversations.map((c) => (
                <li key={c.id}>
                  <Link href={`/atlas?c=${c.id}`} aria-current={c.id === activeId ? "page" : undefined}
                    className={cn("block px-4 py-2.5 text-sm hover:bg-canvas", c.id === activeId && "bg-ice/60")}>
                    <span className="block truncate font-medium text-navy">{c.title}</span>
                    <span className="block text-xs text-muted">{clientName(c.clientId)} · {formatDateTime(c.updatedAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </aside>

      <section className="min-w-0 space-y-4" aria-label="Conversation">
        <Card>
          <CardHeader
            title={active ? active.title : "Ask Atlas"}
            description={active ? `${clientName(active.clientId)} · ${providerLabel}` : `Your AI revenue manager. ${providerLabel}`}
            icon={<Bot className="size-[18px]" />}
            action={active ? <Button size="sm" variant="ghost" icon={<Archive className="size-4" aria-hidden />} onClick={async () => { await archiveAtlasConversationAction(active.id); router.push("/atlas"); }}>Archive</Button> : undefined}
          />
          <CardBody className="space-y-3">
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">Quick actions</p>
            <div className="flex flex-wrap gap-2">
              {focus && (
                <button type="button" disabled={pending !== null || !scope} onClick={() => ask(focus.prompt, focus.type)}
                  className="rounded-full border border-brand bg-brand px-3 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-brand-600 disabled:opacity-50">
                  {focus.label}
                </button>
              )}
              {[...QUICK_ACTIONS].sort((a, b) => Number(b.type === suggested) - Number(a.type === suggested)).map((q) => (
                <button key={q.type} type="button" disabled={pending !== null || !scope}
                  onClick={() => ask(q.prompt, q.type)}
                  className={q.type === suggested
                    ? "rounded-full border border-brand bg-brand px-3 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-brand-600 disabled:opacity-50"
                    : "rounded-full border border-line bg-white px-3 py-1.5 text-sm font-medium text-navy transition-colors hover:border-brand/50 hover:bg-brand-50 disabled:opacity-50"}>
                  {q.label}
                </button>
              ))}
            </div>
          </CardBody>
        </Card>

        {messages.length === 0 && !pending ? (
          <Card><EmptyState icon={<Sparkles className="size-6" />} title="Start with a quick action" description="Atlas reads the client's customers, quotations, replies, campaigns, revenue and SMS health, and suggests what to do. It never acts on its own." /></Card>
        ) : (
          <ol className="space-y-4">
            {messages.map((m) => (
              <li key={m.id} className={m.role === "operator" ? "flex justify-end" : ""}>
                {m.role === "operator" ? (
                  <p className="max-w-[85%] rounded-2xl rounded-br-md bg-brand px-4 py-2 text-sm text-white [overflow-wrap:anywhere]">{m.content}</p>
                ) : m.response ? <AtlasAnswer r={m.response} provider={m.provider} /> : <p className="text-sm text-muted">{m.content}</p>}
              </li>
            ))}
            {slowRun && !pending && (
              <li className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-white p-3 text-sm" aria-live="polite">
                <Loader2 className="size-4 animate-spin text-brand" aria-hidden />
                <span className="flex-1">Atlas is taking longer than usual. Your question won&apos;t be sent twice.</span>
                <Button size="sm" variant="secondary" loading={checking} onClick={checkSlow}>Check for answer</Button>
              </li>
            )}
            {pending && (
              <>
                <li className="flex justify-end"><p className="max-w-[85%] rounded-2xl rounded-br-md bg-brand px-4 py-2 text-sm text-white">{pending}</p></li>
                <li className="flex items-center gap-2 text-sm text-muted" aria-live="polite"><Loader2 className="size-4 animate-spin" aria-hidden />Atlas is thinking…</li>
              </>
            )}
          </ol>
        )}

        <form className="sticky bottom-20 rounded-2xl border border-line bg-white p-3 shadow-[var(--shadow-pop)] lg:bottom-4" onSubmit={(e) => { e.preventDefault(); if (text.trim()) ask(text.trim(), "chat"); }}>
          <label htmlFor={`${id}-q`} className="sr-only">Ask Atlas</label>
          <div className="flex items-end gap-2">
            <Textarea id={`${id}-q`} rows={2} value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} placeholder="Ask about customers, leads, campaigns or revenue…" className="min-h-0 flex-1" />
            <Button type="submit" loading={pending !== null} disabled={!text.trim() || !scope} icon={<Send className="size-4" aria-hidden />}>Ask</Button>
          </div>
        </form>
      </section>
    </div>
  );
}
