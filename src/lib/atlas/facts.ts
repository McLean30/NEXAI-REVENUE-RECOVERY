/**
 * The facts Atlas may reason over: aggregate counts and sums only (no
 * customer names, emails or numbers), read as the signed-in user so Row Level
 * Security limits them to clients that user can see. Unknown = null.
 */

export interface AtlasFacts {
  scope: { clientId: string | null; clientName: string | null; clientCount: number };
  generatedAt: string;
  /** Each count is null when it couldn't be read (e.g. a column not in this database) — never 0 for unknown. */
  customers: {
    total: number;
    emailEligible: number | null;
    smsEligible: number | null;
    withMobile: number | null;
    /** Last purchase more than 18 months ago (known dates only). */
    dormant: number | null;
    unknownLastPurchase: number | null;
    serviceDueSoon: number | null;
    serviceOverdue: number | null;
  } | null;
  quotations: { outstanding: number; withValue: number; valueMinor: number | null; expiringSoon: number } | null;
  replies: { unread: number; urgent: number; interested: number; callbacks: number; awaitingHandover: number; followUpDue: number } | null;
  campaigns: { emailDrafts: number | null; smsCampaigns: number | null };
  revenue: {
    entries: number;
    confirmedMinor: number | null;
    commissionEarnedMinor: number | null;
    commissionReceivedMinor: number | null;
    commissionOutstandingMinor: number | null;
    historicalMinor: number | null;
    historicalKnownCustomers: number;
  } | null;
  sms: { devices: number; criticalOrOffline: boolean | null; lastHeartbeatAt: string | null } | null;
  topServices: { label: string; count: number }[];
}

export const DORMANT_MONTHS = 18;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = any;

const missingTable = (e: { code?: string } | null) => e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "42703" || e?.code === "PGRST204" || e?.code === "PGRST202";

async function count(q: Sb): Promise<number | null> {
  const { count: n, error } = await q;
  if (error) return null;
  return n ?? 0;
}

/** Gather facts for one client (or every visible client when clientId is null). */
export async function gatherAtlasFacts(supabase: Sb, clientId: string | null, now = new Date()): Promise<AtlasFacts> {
  const scoped = (q: Sb) => (clientId ? q.eq("client_id", clientId) : q);
  const head = (table: string) => scoped(supabase.from(table).select("id", { count: "exact", head: true }));
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - DORMANT_MONTHS);
  const today = now.toISOString().slice(0, 10);
  const in30 = new Date(now.getTime() + 30 * 86_400_000).toISOString().slice(0, 10);

  const clientsQ = clientId ? supabase.from("nrr_clients").select("id, business_name").eq("id", clientId) : supabase.from("nrr_clients").select("id, business_name").neq("status", "archived");
  const { data: clients } = await clientsQ;

  const [total, emailEligible, dormant, unknownLast] = await Promise.all([
    count(head("nrr_contacts")),
    count(head("nrr_contacts").eq("eligibility_status", "verified_eligible")),
    count(head("nrr_contacts").lt("last_purchase_date", cutoff.toISOString().slice(0, 10))),
    count(head("nrr_contacts").is("last_purchase_date", null)),
  ]);
  const [smsEligible, withMobile, dueSoon, overdue] = await Promise.all([
    count(head("nrr_contacts").eq("sms_eligibility_status", "verified_eligible")),
    count(head("nrr_contacts").not("mobile_e164", "is", null)),
    count(head("nrr_contacts").gte("next_service_due", today).lte("next_service_due", in30)),
    count(head("nrr_contacts").lt("next_service_due", today)),
  ]);
  const customers = total === null ? null : {
    total, emailEligible, smsEligible, withMobile, dormant, unknownLastPurchase: unknownLast, serviceDueSoon: dueSoon, serviceOverdue: overdue,
  };

  let quotations: AtlasFacts["quotations"] = null;
  {
    const { data, error } = await scoped(supabase.from("nrr_quotations").select("amount_pence, expires_on").eq("status", "outstanding").limit(5000));
    if (!error) {
      const rows = (data ?? []) as { amount_pence: number | null; expires_on: string | null }[];
      const known = rows.filter((r) => r.amount_pence !== null);
      quotations = {
        outstanding: rows.length,
        withValue: known.length,
        valueMinor: known.length ? known.reduce((s, r) => s + Number(r.amount_pence), 0) : null,
        expiringSoon: rows.filter((r) => r.expires_on && r.expires_on >= today && r.expires_on <= in30).length,
      };
    } else if (!missingTable(error)) quotations = null;
  }

  let replies: AtlasFacts["replies"] = null;
  {
    const { data, error } = await supabase.rpc("nrr_inbox_counts", { p_client_id: clientId });
    if (!error && data) {
      const d = data as Record<string, number>;
      replies = { unread: d.unread ?? 0, urgent: d.urgent ?? 0, interested: d.interested ?? 0, callbacks: d.callbacks ?? 0, awaitingHandover: d.awaiting_handover ?? 0, followUpDue: d.follow_up_due ?? 0 };
    }
  }

  const emailDrafts = await count(head("nrr_campaigns").eq("status", "draft"));
  const smsCampaigns = await count(head("nrr_sms_campaigns").not("state", "in", "(completed,cancelled)"));

  let revenue: AtlasFacts["revenue"] = null;
  {
    const { data, error } = await scoped(supabase.from("nrr_revenue_entries").select("sale_amount_pence, commission_pence, payment_status").is("archived_at", null).limit(5000));
    const { data: hist } = await scoped(supabase.from("nrr_contacts").select("historical_value_pence").not("historical_value_pence", "is", null).limit(10000));
    if (!error) {
      const rows = (data ?? []) as { sale_amount_pence: number; commission_pence: number; payment_status: string }[];
      const confirmed = rows.filter((r) => ["verified", "invoiced", "paid"].includes(r.payment_status));
      const paid = rows.filter((r) => r.payment_status === "paid");
      const sum = (xs: typeof rows, k: "sale_amount_pence" | "commission_pence") => xs.reduce((s, r) => s + Number(r[k]), 0);
      const h = ((hist ?? []) as { historical_value_pence: number }[]);
      revenue = {
        entries: rows.length,
        confirmedMinor: confirmed.length ? sum(confirmed, "sale_amount_pence") : rows.length ? 0 : null,
        commissionEarnedMinor: confirmed.length ? sum(confirmed, "commission_pence") : rows.length ? 0 : null,
        commissionReceivedMinor: paid.length ? sum(paid, "commission_pence") : rows.length ? 0 : null,
        commissionOutstandingMinor: confirmed.length ? sum(confirmed, "commission_pence") - sum(paid, "commission_pence") : rows.length ? 0 : null,
        historicalMinor: h.length ? h.reduce((s, r) => s + Number(r.historical_value_pence), 0) : null,
        historicalKnownCustomers: h.length,
      };
    }
  }

  let sms: AtlasFacts["sms"] = null;
  {
    const { data: devices, error } = await supabase.from("nrr_sms_devices").select("id, paused").limit(10);
    if (!error && devices) {
      let last: string | null = null;
      let bad: boolean | null = devices.length ? false : null;
      for (const d of devices as { id: string; paused: boolean }[]) {
        const { data: chk } = await supabase.from("nrr_sms_device_checks").select("observed_at, online, sending_available").eq("device_id", d.id).order("observed_at", { ascending: false }).limit(1);
        const k = chk?.[0];
        if (k && (!last || k.observed_at > last)) last = k.observed_at;
        if (!k || d.paused || k.online === false || k.sending_available === false) bad = true;
      }
      sms = { devices: devices.length, criticalOrOffline: bad, lastHeartbeatAt: last };
    }
  }

  const topServices: AtlasFacts["topServices"] = [];
  {
    const { data } = await scoped(supabase.from("nrr_contacts").select("previous_service").not("previous_service", "is", null).limit(5000));
    const m = new Map<string, number>();
    for (const r of (data ?? []) as { previous_service: string }[]) m.set(r.previous_service, (m.get(r.previous_service) ?? 0) + 1);
    topServices.push(...[...m.entries()].map(([label, n]) => ({ label, count: n })).sort((a, b) => b.count - a.count).slice(0, 8));
  }

  return {
    scope: { clientId, clientName: clientId ? (clients?.[0]?.business_name ?? null) : null, clientCount: clients?.length ?? 0 },
    generatedAt: now.toISOString(),
    customers, quotations, replies,
    campaigns: { emailDrafts, smsCampaigns },
    revenue, sms, topServices,
  };
}
