import { QUICK_ACTIONS } from "@/lib/atlas/contract";
import type { Metadata } from "next";
import { Suspense } from "react";
import { Bot, Database } from "lucide-react";
import { AtlasWorkspace } from "@/components/atlas/atlas-workspace";
import { AtlasEnvironment, AtlasNotice, AtlasWorkspaceSkeleton } from "@/components/atlas/atlas-environment";
import { requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { listClientOptions } from "@/lib/data/contacts";
import { getAtlasMessages, getPendingAtlasRun, listAtlasConversations } from "@/lib/data/atlas";
import { atlasMakeEnabled } from "@/lib/atlas/provider";

export const metadata: Metadata = { title: "Atlas" };

export default function AtlasPage({ searchParams }: PageProps<"/atlas">) {
  return (
    <AtlasEnvironment title="Atlas — AI Revenue Manager" description="Ask where revenue is being lost, which leads matter most and what to do next. Atlas advises; you decide and act.">
      <Suspense fallback={<AtlasWorkspaceSkeleton />}>
        {IS_DEMO_MODE ? (
          <AtlasNotice icon={<Bot className="size-5" />} title="Atlas needs live data">
            <p>Atlas answers from a client&apos;s real customers, replies, campaigns and revenue, so it isn&apos;t available in demo mode.</p>
          </AtlasNotice>
        ) : <Live searchParams={searchParams} />}
      </Suspense>
    </AtlasEnvironment>
  );
}

async function Live({ searchParams }: { searchParams: PageProps<"/atlas">["searchParams"] }) {
  const staff = await requireStaff();
  const params = await searchParams;
  const [conversations, clients] = await Promise.all([listAtlasConversations(), listClientOptions()]);
  if (conversations === "not_ready") {
    return (
      <AtlasNotice icon={<Database className="size-5" />} title="Atlas isn't set up in this database yet">
        <p>Atlas&apos;s database changes are prepared but haven&apos;t been applied to this database, so Atlas can&apos;t answer questions here yet.</p>
        <p className="mt-1">Nothing is lost, and the rest of the dashboard works as before.</p>
      </AtlasNotice>
    );
  }
  const requested = typeof params.c === "string" ? params.c : null;
  const activeId = requested && conversations.some((c) => c.id === requested) ? requested : null;
  const [messages, pendingRun] = activeId ? await Promise.all([getAtlasMessages(activeId), getPendingAtlasRun(activeId)]) : [[], null];
  return (
    <AtlasWorkspace
      clients={clients.filter((c) => !c.archived).map((c) => ({ id: c.id, businessName: c.businessName }))}
      conversations={conversations}
      activeId={activeId}
      messages={messages}
      pendingRun={pendingRun}
      isAdmin={staff.role === "owner" || staff.role === "admin"}
      suggested={typeof params.ask === "string" && QUICK_ACTIONS.some((q) => q.type === params.ask) ? params.ask : null}
      focus={focusFor(params)}
      providerLabel={atlasMakeEnabled() ? "Connected to the Atlas AI scenario." : "Using built-in rules (the Atlas AI scenario isn't connected)."}
    />
  );
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function focusFor(params: Record<string, string | string[] | undefined>): { type: "explain_opportunity" | "explain_customer"; label: string; prompt: string } | null {
  const id = (k: string) => (typeof params[k] === "string" && UUID_RE.test(params[k] as string) ? (params[k] as string) : null);
  if (params.ask === "explain_opportunity" && id("opportunity")) return { type: "explain_opportunity", label: "Explain this opportunity", prompt: `Explain opportunity ${id("opportunity")}.` };
  if (params.ask === "explain_customer" && id("contact")) return { type: "explain_customer", label: "Explain this customer", prompt: `Explain customer ${id("contact")}.` };
  return null;
}
