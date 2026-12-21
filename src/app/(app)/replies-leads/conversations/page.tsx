import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { RiNotReady } from "@/components/revenue-intelligence/shared";
import { ConversationFilters, ConversationList } from "@/components/conversations/conversation-list";
import { RefreshBar } from "@/components/conversations/refresh-bar";
import { RepliesTabs } from "@/components/conversations/shared";
import { NeedsAttentionStrip } from "@/components/conversations/needs-attention";
import { requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getNeedsAttention, listConversations } from "@/lib/data/conversations";
import { listClients } from "@/lib/data/supabase-clients";

export const metadata: Metadata = { title: "Conversations" };

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v.slice(0, 80) : "");

export default function ConversationsPage({ searchParams }: PageProps<"/replies-leads/conversations">) {
  return (
    <>
      <PageHeader title="Replies & Leads" description="Every customer's email and SMS history in one thread. You read, decide and personally approve every reply; nothing is sent automatically." />
      {IS_DEMO_MODE ? <RiNotReady what="Conversations" /> : (
        <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>
      )}
    </>
  );
}

async function Live({ searchParams }: { searchParams: PageProps<"/replies-leads/conversations">["searchParams"] }) {
  const staff = await requireStaff();
  const isAdmin = staff.role === "owner" || staff.role === "admin";
  const p = await searchParams;
  const values = { q: one(p.q), client: one(p.client), channel: one(p.channel), priority: one(p.priority), owner: one(p.owner), status: one(p.status), unread: one(p.unread), review: one(p.review) };
  const [items, clients, attention] = await Promise.all([
    listConversations({ q: values.q, clientId: values.client || null, channel: values.channel as "email" | "sms" | "", priority: values.priority || undefined,
      owner: values.owner || undefined, status: values.status || undefined, unread: values.unread === "1", review: values.review === "1" }),
    listClients(), getNeedsAttention(values.client || null),
  ]);
  const loadedAt = new Date().toISOString();
  if (items === "not_ready") return (<><RepliesTabs active="conversations" isAdmin={isAdmin} /><RiNotReady what="Conversations" /></>);
  const query = new URLSearchParams(Object.entries(values).filter(([, v]) => v)).toString();
  return (
    <>
      <RepliesTabs active="conversations" isAdmin={isAdmin} reviewCount={attention !== "not_ready" ? attention.review_queue : undefined} />
      {attention !== "not_ready" && <NeedsAttentionStrip counts={attention} isAdmin={isAdmin} />}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">{items.length} conversation{items.length === 1 ? "" : "s"}{items.filter((i) => i.unread).length ? ` · ${items.filter((i) => i.unread).length} unread` : ""}</p>
        <RefreshBar loadedAt={loadedAt} />
      </div>
      <ConversationFilters clients={clients.filter((c) => c.status !== "archived").map((c) => ({ id: c.id, name: c.businessName }))} values={values} />
      <ConversationList items={items} query={query ? `?${query}` : ""} />
    </>
  );
}
