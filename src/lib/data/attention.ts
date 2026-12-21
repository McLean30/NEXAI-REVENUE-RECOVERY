import "server-only";
import { requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "./supabase-clients";
import { gatherAtlasFacts, type AtlasFacts } from "@/lib/atlas/facts";
import { mockAtlas } from "@/lib/atlas/mock-provider";
import { assessDevice, type HealthAssessment } from "@/lib/sms/device-health";

/*
 * The dashboard's cross-client action queue: only figures the database can
 * support. Every part is optional — a section whose data isn't available
 * (e.g. the SMS migration isn't applied) is null and simply not shown.
 */

export interface AttentionItem {
  key: string;
  label: string;
  count: number;
  href: string;
  tone: "rose" | "amber" | "sky" | "teal" | "slate";
  detail?: string;
}

export interface AttentionQueue {
  clientId: string | null;
  clients: { id: string; name: string }[];
  items: AttentionItem[];
  facts: AtlasFacts;
  smsHealth: { label: string; assessment: HealthAssessment }[] | null;
  sms: { active: number; uncertain: number; sentMessages: number; delivered: number; failed: number } | null;
  atlas: { title: string; detail: string; priority: string }[];
  isAdmin: boolean;
}

export async function getAttentionQueue(clientParam: unknown): Promise<AttentionQueue> {
  const staff = await requireStaff();
  const isAdmin = staff.role === "owner" || staff.role === "admin";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createSupabaseServerClient()) as any;
  const { data: cl } = await supabase.from("nrr_clients").select("id, business_name").neq("status", "archived").order("business_name");
  const clients = ((cl ?? []) as { id: string; business_name: string }[]).map((c) => ({ id: c.id, name: c.business_name }));
  const clientId = typeof clientParam === "string" && isUuid(clientParam) && clients.some((c) => c.id === clientParam) ? clientParam : null;
  const facts = await gatherAtlasFacts(supabase, clientId);
  const q = (clientId ? `?client=${clientId}` : "");
  const items: AttentionItem[] = [];
  const r = facts.replies;
  if (r) {
    if (r.urgent) items.push({ key: "urgent", label: "Urgent replies (incl. safety)", count: r.urgent, href: "/replies-leads", tone: "rose" });
    if (r.unread) items.push({ key: "unread", label: "Unread replies", count: r.unread, href: "/replies-leads", tone: "amber" });
    if (r.callbacks) items.push({ key: "callbacks", label: "Callback requests", count: r.callbacks, href: "/replies-leads", tone: "amber" });
    if (r.followUpDue) items.push({ key: "follow", label: "Follow-ups due", count: r.followUpDue, href: "/replies-leads", tone: "amber" });
    if (r.awaitingHandover) items.push({ key: "handover", label: "Leads ready to hand over", count: r.awaitingHandover, href: "/replies-leads", tone: "sky" });
  }
  // Build 3 conversation counts: only what the tiles above don't already show (no duplicates).
  {
    const { data: na, error } = await supabase.rpc("nrr_needs_attention", { p_client_id: clientId });
    if (!error && na) {
      const n = na as Record<string, number>;
      const conv = "/replies-leads/conversations";
      for (const it of items) if (["urgent", "unread", "callbacks"].includes(it.key)) it.href = it.key === "urgent" ? `${conv}?review=1` : it.key === "unread" ? `${conv}?unread=1` : conv;
      if (n.send_problems) items.unshift({ key: "send-problems", label: "Replies or follow-ups failed or uncertain", count: n.send_problems, href: conv, tone: "rose", detail: "Reconcile before any retry" });
      if (isAdmin && n.review_queue) items.unshift({ key: "review-queue", label: "Messages in the review queue", count: n.review_queue, href: "/replies-leads/review", tone: "rose" });
      if (n.replies_awaiting_approval) items.push({ key: "approve", label: "Reply drafts awaiting approval", count: n.replies_awaiting_approval, href: conv, tone: "sky" });
      if (n.handover_overdue) items.push({ key: "client-updates", label: "Client updates overdue after handover", count: n.handover_overdue, href: conv, tone: "amber" });
      if (n.followups_due) items.push({ key: "sequence-due", label: "Follow-up steps due for approval", count: n.followups_due, href: "/campaign-studio/follow-ups", tone: "sky" });
      if (n.followups_held) items.push({ key: "sequence-held", label: "Follow-ups held for a person", count: n.followups_held, href: "/campaign-studio/follow-ups", tone: "slate" });
    }
  }
  if (facts.quotations?.expiringSoon) items.push({ key: "quotes", label: "Quotations expiring in 30 days", count: facts.quotations.expiringSoon, href: "/atlas", tone: "sky" });
  if (facts.customers?.serviceOverdue) items.push({ key: "overdue", label: "Customers past their service date", count: facts.customers.serviceOverdue, href: `/customer-databases${q}`, tone: "slate" });

  let sms: AttentionQueue["sms"] = null;
  {
    const scoped = (x: { eq: (c: string, v: string) => unknown }) => (clientId ? x.eq("client_id", clientId) : x);
    const { data: camps, error } = await scoped(supabase.from("nrr_sms_campaigns").select("state").limit(1000)) as { data: { state: string }[] | null; error: unknown };
    if (!error && camps) {
      const { data: msgs } = await scoped(supabase.from("nrr_sms_messages").select("status").limit(10000)) as { data: { status: string }[] | null };
      const m = msgs ?? [];
      sms = {
        active: camps.filter((c) => ["queued", "sending", "preparing", "approval"].includes(c.state)).length,
        uncertain: camps.filter((c) => c.state === "uncertain").length,
        sentMessages: m.filter((x) => x.status !== "simulated").length,
        delivered: m.filter((x) => x.status === "delivered").length,
        failed: m.filter((x) => ["failed", "expired", "rejected"].includes(x.status)).length,
      };
      if (sms.uncertain) items.unshift({ key: "sms-uncertain", label: "SMS campaigns needing reconciliation", count: sms.uncertain, href: "/campaign-studio/sms", tone: "rose", detail: "Never resent automatically" });
    }
  }

  let smsHealth: AttentionQueue["smsHealth"] = null;
  if (isAdmin) {
    const { data: devices, error } = await supabase.from("nrr_sms_devices").select("id, label").limit(10);
    if (!error && devices) {
      smsHealth = [];
      for (const d of devices as { id: string; label: string }[]) {
        const { data: chk } = await supabase.from("nrr_sms_device_checks").select("*").eq("device_id", d.id).order("observed_at", { ascending: false }).limit(1);
        const k = chk?.[0];
        const a = assessDevice(k ? { device_id: d.id, observed_at: k.observed_at, online: k.online, battery_percent: k.battery_percent, charging: k.charging, connectivity: k.connectivity, signal_bars: k.signal_bars, sending_available: k.sending_available, pending_messages: k.pending_messages, failed_last_hour: k.failed_last_hour } : null);
        smsHealth.push({ label: d.label, assessment: a });
        if (a.level === "critical") items.unshift({ key: `dev-${d.id}`, label: `SMS phone "${d.label}" critical`, count: a.critical.length, href: "/sms-health", tone: "rose", detail: a.critical[0] });
      }
    }
  }

  const briefing = mockAtlas({
    request_id: "dashboard", conversation_id: "dashboard", operator_id: staff.userId, client_id: clientId, campaign_id: null, customer_id: null,
    request_type: "morning_briefing", message: "", simulation_mode: true,
  }, facts);
  const atlas = briefing.recommendations.slice(0, 3).map((x) => ({ title: x.title, detail: x.detail, priority: x.priority }));

  return { clientId, clients, items, facts, smsHealth, sms, atlas, isAdmin };
}
