/**
 * Atlas intelligence against the isolated local demo database (fictional
 * Glasgow businesses), read through PostgREST and Row Level Security exactly
 * as in production. Skipped unless the local demo is running:
 *
 *   NRR_LOCAL_DEMO_PASSWORD=$(sed -n 's/^Owner password[^:]*: //p' /tmp/nrr-local-demo/credentials.txt) \
 *     npx vitest run tests/atlas-intelligence.local-db.test.ts
 *
 * Never points at a hosted database: the URL is fixed to the local gateway.
 */

import { createClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { pickBoundary } from "@/lib/atlas/boundaries";
import { fitSnapshot, gatherAtlasFacts, SNAPSHOT_MAX_CHARS, type AtlasFacts } from "@/lib/atlas/facts";
import { mockAtlas } from "@/lib/atlas/mock-provider";
import { tidyResponse } from "@/lib/atlas/provider";
import type { AtlasRequest } from "@/lib/atlas/contract";

const GATEWAY = "http://127.0.0.1:54321";
const PASSWORD = process.env.NRR_LOCAL_DEMO_PASSWORD;
const run = PASSWORD ? describe : describe.skip;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let sb: any;
let A: { id: string; business_name: string };
let B: { id: string; business_name: string };
let facts: AtlasFacts;
let ms = 0;

const req = (t: AtlasRequest["request_type"], clientId: string | null): AtlasRequest => ({
  request_id: "00000000-0000-4000-8000-000000000001", conversation_id: "00000000-0000-4000-8000-000000000002", operator_id: "00000000-0000-4000-8000-000000000003",
  client_id: clientId, campaign_id: null, customer_id: null, request_type: t, message: "test", simulation_mode: true,
});

run("Atlas intelligence on the fictional local dataset", () => {
  beforeAll(async () => {
    const tok = await fetch(`${GATEWAY}/auth/v1/token?grant_type=password`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "owner@glasgow-demo.test", password: PASSWORD }) });
    const { access_token } = await tok.json();
    sb = createClient(GATEWAY, "local-demo", { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${access_token}` } } });
    const { data: clients } = await sb.from("nrr_clients").select("id, business_name").order("business_name");
    A = clients.find((c: { business_name: string }) => c.business_name === "Glasgow Heating Solutions");
    B = clients.find((c: { business_name: string }) => c.business_name === "Glasgow Electrical Services");
    const t0 = Date.now();
    facts = await gatherAtlasFacts(sb, A.id);
    ms = Date.now() - t0;
  }, 60_000);

  it("gathers everything in reasonable time", () => {
    console.log(`gatherAtlasFacts (one client): ${ms} ms`);
    expect(ms).toBeLessThan(15_000);
  });

  it("outstanding quotations: one authoritative figure, revised prices replacing originals", async () => {
    const { data } = await sb.from("nrr_quotations").select("amount_pence, revised_amount_pence").eq("client_id", A.id).eq("status", "outstanding");
    const rows = data as { amount_pence: number | null; revised_amount_pence: number | null }[];
    const sum = rows.reduce((n, r) => n + Number(r.revised_amount_pence ?? r.amount_pence ?? 0), 0);
    expect(facts.metrics!.outstanding_quotations.count).toBe(rows.length);
    expect(facts.metrics!.outstanding_quotations.value_minor).toBe(sum);
    expect(facts.quotations!.valueMinor).toBe(sum);
    expect(facts.metrics!.outstanding_quotations.basis).toBe("potential");
    // The scanner's subset is a separate, differently named figure.
    expect(facts.metrics!.quotation_follow_up_opportunities.definition).toMatch(/NOT the outstanding quotation total/);
  });

  it("dormant customers: the audit's definition everywhere", async () => {
    const { data } = await sb.rpc("nrr_database_audit", { p_client_id: A.id });
    expect(facts.metrics!.dormant_customers.value).toBe(Number(data.measures.dormant));
    expect(facts.customers!.dormant).toBe(Number(data.measures.dormant));
    expect(facts.metrics!.dormant_customers.threshold_months).toBe(Number(data.settings.emerging_dormant_months));
    expect(facts.customerIntelligence!.customers!.dormant).toBe(Number(data.measures.dormant));
  });

  it("service reminders match the opportunity counts", async () => {
    const { count } = await sb.from("nrr_opportunities").select("id", { count: "exact", head: true }).eq("client_id", A.id).eq("type", "service_overdue").in("stage", ["new", "under_review", "approved", "scheduled", "draft_created"]);
    expect(facts.metrics!.service_reminders_overdue.value).toBe(count);
    expect(facts.customers!.serviceOverdue).toBe(count);
  });

  it("SMS figures add up to the customer total", () => {
    const s = facts.metrics!.sms;
    expect((s.approved_for_sms ?? 0) + (s.awaiting_review ?? 0) + (s.ineligible ?? 0) + (s.not_assessed ?? 0)).toBeLessThanOrEqual(facts.customers!.total);
    expect(["no_phone", "not_checked", "healthy", "needs_attention", "unknown"]).toContain(facts.metrics!.sms_phones.status);
  });

  it("names the leads needing attention, ranked, with reasons, a next step and a link", () => {
    const leads = facts.worklists!.leads!;
    expect(leads.length).toBeGreaterThan(0);
    expect(leads.length).toBeLessThanOrEqual(8);
    for (let i = 1; i < leads.length; i++) expect(leads[i - 1].attention_score).toBeGreaterThanOrEqual(leads[i].attention_score);
    for (const l of leads) {
      expect(l.link).toMatch(/^\/replies-leads\/conversations\/[0-9a-f-]{36}$/);
      expect(l.reasons.length).toBeGreaterThan(0);
      expect(l.next_action.length).toBeGreaterThan(5);
    }
    expect(leads.some((l) => l.customer)).toBe(true);
    console.log("Top leads:", leads.slice(0, 3).map((l) => `${l.customer} [${l.attention_score}] ${l.reasons.join("; ")} → ${l.next_action}`));
  });

  it("names specific quotations, opportunities, diary slots and unpaid jobs", () => {
    const w = facts.worklists!;
    expect(w.quotations!.length).toBeGreaterThan(0);
    expect(w.quotations!.every((q) => q.link.startsWith("/revenue-intelligence/quotations/") && q.value.basis === "potential")).toBe(true);
    expect(w.diary!.length).toBeGreaterThan(0);
    expect(w.unpaid_jobs!.length).toBeGreaterThan(0);
    const opps = [...(w.dormant ?? []), ...(w.service_reminders ?? []), ...(w.cross_sell ?? []), ...(w.high_value ?? [])];
    expect(opps.length).toBeGreaterThan(0);
    for (const o of opps) expect(o.link).toMatch(/^\/customer-intelligence\/opportunities\/[0-9a-f-]{36}$/);
    for (const k of Object.keys(w)) { const v = (w as unknown as Record<string, unknown>)[k]; if (Array.isArray(v)) expect(v.length).toBeLessThanOrEqual(8); }
  });

  it("never includes email addresses or phone numbers", () => {
    const text = JSON.stringify(facts.worklists);
    expect(text).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/);
    expect(text).not.toMatch(/(\+44|07\d{3}) ?\d{3} ?\d{3,4}/);
  });

  it("only ever refers to the requested client's records (cross-client isolation)", async () => {
    const w = facts.worklists!;
    const ids = (re: RegExp) => [...JSON.stringify(w).matchAll(re)].map((m) => m[1]);
    const checks: [string, RegExp][] = [
      ["nrr_conversations", /conversations\/([0-9a-f-]{36})/g], ["nrr_quotations", /quotations\/([0-9a-f-]{36})/g],
      ["nrr_opportunities", /opportunities\/([0-9a-f-]{36})/g], ["nrr_capacity_slots", /diary\/([0-9a-f-]{36})/g], ["nrr_jobs", /jobs\/([0-9a-f-]{36})/g],
    ];
    for (const [table, re] of checks) {
      const list = [...new Set(ids(re))];
      if (!list.length) continue;
      const { data } = await sb.from(table).select("id, client_id").in("id", list);
      expect((data as { client_id: string }[]).every((r) => r.client_id === A.id), table).toBe(true);
      expect(data.length).toBe(list.length);
    }
    const other = await gatherAtlasFacts(sb, B.id);
    const aLinks = new Set(JSON.stringify(w).match(/\/[a-z-]+\/[a-z-]+\/[0-9a-f-]{36}/g));
    for (const l of JSON.stringify(other.worklists).match(/\/[a-z-]+\/[a-z-]+\/[0-9a-f-]{36}/g) ?? []) expect(aLinks.has(l)).toBe(false);
  }, 60_000);

  it("every specialist reports the same authoritative metrics", () => {
    const m = (b: Parameters<typeof pickBoundary>[0]) => JSON.stringify(pickBoundary(b, facts).metrics);
    expect(m("customer")).toBe(m("revenue"));
    expect(m("campaign")).toBe(m("operational"));
    expect(m("briefing")).toBe(m("customer"));
    // The customer specialist no longer carries the scanner's quotation subset under an ambiguous name.
    const ci = pickBoundary("customer", facts).customer_intelligence as Record<string, unknown>;
    expect(ci.quotationValueMinor).toBeUndefined();
  });

  it("fits the stored snapshot limit", () => {
    expect(JSON.stringify(fitSnapshot(facts)).length).toBeLessThanOrEqual(SNAPSHOT_MAX_CHARS);
    console.log(`snapshot: ${JSON.stringify(facts).length} chars`);
  });

  it("built-in answers name people, keep links verified and show money only where relevant", () => {
    const leads = tidyResponse(mockAtlas(req("priority_leads", A.id), facts), facts);
    expect(leads.recommendations[0].title).toContain(facts.worklists!.leads![0].customer ?? "");
    expect(leads.recommendations[0].link).toBe(facts.worklists!.leads![0].link);
    expect(leads.financials).toEqual([]);
    const brief = tidyResponse(mockAtlas(req("morning_briefing", A.id), facts), facts);
    expect(brief.summary).toMatch(/^Good morning\./);
    expect(brief.summary).toContain(facts.worklists!.leads![0].customer ?? "");
    expect(brief.financials.length).toBeGreaterThan(0);
    expect(new Set(brief.warnings).size).toBe(brief.warnings.length);
    console.log("Briefing:", brief.summary);
    const q = tidyResponse(mockAtlas(req("outstanding_quotations", A.id), facts), facts);
    expect(q.financials.find((f) => f.kind === "outstanding_quotation_value")!.amount_minor).toBe(facts.metrics!.outstanding_quotations.value_minor);
  });

  it("all-clients scope sums each client's audit", async () => {
    const all = await gatherAtlasFacts(sb, null);
    const audits = await Promise.all([A.id, B.id].map((id) => sb.rpc("nrr_database_audit", { p_client_id: id })));
    const { data: clients } = await sb.from("nrr_clients").select("id").neq("status", "archived");
    if (clients.length === 2) expect(all.metrics!.dormant_customers.value).toBe(audits.reduce((n, r) => n + Number(r.data.measures.dormant), 0));
    expect(all.metrics!.dormant_customers.value).not.toBeNull();
    // Each listed item says which client it belongs to.
    for (const l of all.worklists!.leads ?? []) expect(l.client).toBeTruthy();
  }, 60_000);
});
