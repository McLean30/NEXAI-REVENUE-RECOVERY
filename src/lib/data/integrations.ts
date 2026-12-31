import "server-only";
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Integration Control Centre data (owner/admin). Reports what is CONFIGURED
 * (by variable NAME only; values are never read out), what the database says
 * is switched on, emergency pauses, and the last successful and failed check.
 * Nothing here claims a service is connected because a variable exists: only a
 * recorded successful check (or a successful live operation) counts.
 */
import { requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { liveConfig } from "@/lib/live/config";
import { getVapidConfig } from "@/lib/push/config";
import { brevoApiKey } from "@/lib/brevo/api";
import { readSmsConfig } from "@/lib/sms/config";

import { connection } from "next/server";
import { SCENARIOS, scenarioState, type ScenarioRow } from "@/lib/live/scenario-registry";

export type CardStatus = "ready" | "simulation" | "off" | "not_configured" | "paused" | "not_ready";
export interface IntegrationCard {
  key: string; title: string; status: CardStatus; mode: string; detail: string; outstanding: string[]; pauseKey: string | null; paused: boolean;
  lastOk: { at: string; detail: string | null } | null; lastFail: { at: string; detail: string | null } | null; test: string | null; scenario: string | null;
}
export interface IntegrationCentre {
  migrationApplied: boolean; allPaused: boolean; cards: IntegrationCard[];
  limits: { daily_limit: number | null; period_limit: number | null; period_start_day: number | null; counts_incoming: boolean; source_note: string | null } | null;
  usage: Record<string, any> | null; presend: Record<string, any> | null; deviceRef: string | null;
  workers: { worker: string; status: string; startedAt: string; result: Record<string, unknown> }[];
  jobs: { job: string; enabled: boolean }[];
  atlasRuns: { status: string; createdAt: string; kind: string }[];
  dispatches: Record<string, number>;
  destinations: { id: string; name: string; email: string | null; verified: boolean }[];
  scenarios: ScenarioRow[];
  generatedAt: string;
}

const has = (k: string) => !!process.env[k]?.trim();
const need = (names: string[]) => names.filter((n) => !has(n));

export async function getIntegrationCentre(): Promise<IntegrationCentre | "forbidden"> {
  const staff = await requireStaff();
  if (staff.role !== "owner" && staff.role !== "admin") return "forbidden";
  await connection(); // request time: the figures below depend on "now"
  const supabase = (await createSupabaseServerClient()) as any;
  const cfg = liveConfig();
  const sms = readSmsConfig();
  const [controls, checks, sw, limits, usage, presend, workers, jobs, aRuns, aConv, disp, clients] = await Promise.all([
    supabase.from("nrr_integration_controls").select("key, paused, reason"),
    supabase.from("nrr_integration_checks").select("integration, ok, detail, checked_at").order("checked_at", { ascending: false }).limit(200),
    supabase.rpc("nrr_live_switches"),
    supabase.from("nrr_provider_limits").select("*").eq("provider", "textbee").maybeSingle(),
    supabase.rpc("nrr_provider_usage", { p_provider: "textbee" }),
    cfg.sms.deviceRef ? supabase.rpc("nrr_sms_presend_state", { p_device_ref: cfg.sms.deviceRef }) : Promise.resolve({ data: null }),
    supabase.from("nrr_worker_runs").select("worker, status, started_at, result").order("started_at", { ascending: false }).limit(10),
    supabase.from("nrr_job_schedules").select("job, enabled"),
    supabase.from("nrr_atlas_assist_runs").select("status, created_at").order("created_at", { ascending: false }).limit(10),
    supabase.from("nrr_atlas_runs").select("status, created_at").order("created_at", { ascending: false }).limit(10),
    supabase.from("nrr_reply_dispatches").select("status").gte("created_at", new Date(Date.now() - 7 * 86400_000).toISOString()).limit(1000),
    supabase.from("nrr_clients").select("id, business_name, handover_email, handover_email_verified_at").neq("status", "archived").order("business_name"),
  ]);
  const migrationApplied = !controls.error;
  // Real outcomes, not settings: a successful end-to-end operation is the only evidence that an integration works.
  const ev = await operationalEvidence(supabase, (workers.data ?? []) as any[], (aConv.data ?? []) as any[]);
  const pz = await supabase.from("nrr_campaigns").select("personalisation_basis").limit(1);
  const paused = new Map<string, boolean>(((controls.data ?? []) as any[]).map((c) => [c.key, c.paused]));
  const allPaused = paused.get("all") === true;
  const chk = (keys: string[]) => {
    const rows = ((checks.data ?? []) as any[]).filter((c) => keys.includes(c.integration));
    const ok = rows.find((r) => r.ok); const bad = rows.find((r) => !r.ok);
    let lastOk = ok ? { at: ok.checked_at as string, detail: ok.detail as string | null } : null;
    let lastFail = bad ? { at: bad.checked_at as string, detail: bad.detail as string | null } : null;
    // Merge the latest real operation (whichever is newer) with the manual test checks.
    for (const k of keys) {
      const e = ev[k];
      if (e?.ok && (!lastOk || e.ok.at > lastOk.at)) lastOk = e.ok;
      if (e?.fail && (!lastFail || e.fail.at > lastFail.at)) lastFail = e.fail;
    }
    return { lastOk, lastFail };
  };
  const s = sw.data ?? null;
  const card = (c: Omit<IntegrationCard, "paused" | "lastOk" | "lastFail"> & { checkKeys?: string[] }): IntegrationCard => {
    const p = c.pauseKey ? paused.get(c.pauseKey) === true || (allPaused && !["email_capture", "sms_capture"].includes(c.pauseKey)) : false;
    return { ...c, paused: p, status: !migrationApplied && c.key !== "supabase" ? "not_ready" : p ? "paused" : c.status, ...chk(c.checkKeys ?? [c.key]) };
  };
  const makeMissing = need(["MAKE_API_ZONE", "MAKE_API_TOKEN"]);
  const emailMissing = [...makeMissing, ...need(["NRR_INTEGRATION_DB_SECRET", "NRR_M365_MAILBOX"]), ...(cfg.email.enabled ? [] : ["NRR_M365_REPLIES_ENABLED=true"]),
    ...(s?.replies?.enabled && s?.replies?.email ? [] : ["Database: reply_send_config.enabled and email_enabled"])];
  const smsMissing = [...need(["NRR_INTEGRATION_DB_SECRET", "NRR_MAKE_SMS_SEND_WEBHOOK_URL", "NRR_SMS_DEVICE_ID"]), ...(sms.sendEnabled ? [] : ["NRR_SMS_ENABLED, NRR_SMS_MAKE_ENABLED, NRR_SMS_SEND_ENABLED = true"]),
    ...(cfg.sms.enabled ? [] : ["NRR_SMS_REPLIES_ENABLED=true"]), ...(limits.data?.daily_limit ? [] : ["Textbee plan limits (below)"]), ...(s?.replies?.sms ? [] : ["Database: reply_send_config.sms_enabled"])];
  const vapid = getVapidConfig();
  const cards: IntegrationCard[] = [
    card({ key: "supabase", title: "Supabase", status: migrationApplied ? "ready" : "not_ready", mode: migrationApplied ? "Live-integration tables present" : "Build 3/live migrations not applied",
      detail: s?.integration_secret_set ? "Service identity configured in the database." : "Service identity (integration secret hash) not set in the database.",
      outstanding: [...(s?.integration_secret_set ? [] : ["Database: nrr_private.integration_config.secret_sha256"]), ...need(["NRR_INTEGRATION_DB_SECRET"])], pauseKey: null, test: "supabase", scenario: null }),
    card({ key: "make", title: "Make.com", status: makeMissing.length ? "not_configured" : "ready", mode: "Scenario-run API (server only)", detail: "Used for NRR 09C, NRR 10 and NRR 13. Webhooks are used for NRR 03/07.",
      outstanding: makeMissing, pauseKey: null, test: "make_nrr10", scenario: null, checkKeys: ["make_nrr10", "make_nrr09c", "make_nrr13"] }),
    card({ key: "m365", title: "Microsoft 365 replies (NRR 13)", status: emailMissing.length ? (cfg.email.scenarioId ? "off" : "not_configured") : "ready",
      mode: emailMissing.length ? "Simulation only" : "Live, human-approved replies", detail: cfg.email.mailbox ? `Sends as ${cfg.email.mailbox} in the customer's original thread.` : "Mailbox not set.",
      outstanding: emailMissing, pauseKey: "email_replies", test: "make_nrr13", scenario: cfg.email.scenarioId ? String(cfg.email.scenarioId) : "not created yet", checkKeys: ["make_nrr13", "m365"] }),
    card({ key: "brevo", title: "Brevo", status: brevoApiKey() ? (process.env.NRR_CAMPAIGN_SENDING_ENABLED === "true" ? "ready" : "off") : "not_configured",
      mode: process.env.NRR_CAMPAIGN_SENDING_ENABLED === "true" ? "Campaign sending on" : "Campaign sending off", detail: `Campaigns (sendNow) and approved follow-up emails (transactional${cfg.followups ? ", on" : ", off"}).`,
      outstanding: [...need(["BREVO_API_KEY"]), ...(process.env.NRR_CAMPAIGN_SENDING_ENABLED === "true" ? [] : ["NRR_CAMPAIGN_SENDING_ENABLED=true"])], pauseKey: "campaign_email", test: "brevo", scenario: null, checkKeys: ["brevo"] }),
    card({ key: "textbee", title: "Textbee SMS (NRR 07)", status: smsMissing.length ? (sms.enabled ? "simulation" : "off") : "ready", mode: sms.sendEnabled ? "Live sending switches on" : "Simulation",
      detail: limits.data?.daily_limit ? `Plan limits set: ${limits.data.daily_limit}/day, ${limits.data.period_limit}/period.` : "Plan limits unknown: live SMS is blocked until they are entered.",
      outstanding: smsMissing, pauseKey: "sms_replies", test: null, scenario: "webhook (NRR_MAKE_SMS_SEND_WEBHOOK_URL)" }),
    card({ key: "device", title: "SMS device health (NRR 09C)", status: !cfg.presend.enabled ? "off" : presend.data?.ok ? "ready" : "simulation",
      mode: cfg.presend.enabled ? "On-demand pre-send checks" : "Pre-send checks disabled", detail: presend.data ? (presend.data.ok ? "Cleared for live sending (10 minutes)." : String(presend.data.reason ?? "")) : "No device configured.",
      outstanding: [...makeMissing, ...need(["NRR_SMS_DEVICE_ID"]), ...(cfg.presend.enabled ? [] : ["NRR_PRESEND_CHECK_ENABLED=true"])], pauseKey: "sms_campaigns", test: "make_nrr09c",
      scenario: String(cfg.presend.scenarioId), checkKeys: ["make_nrr09c"] }),
    card({ key: "atlas", title: "Atlas (NRR 10)", status: cfg.atlasAssist ? "ready" : process.env.NRR_ATLAS_MAKE_ENABLED === "true" ? "simulation" : "off",
      mode: cfg.atlasAssist ? "AI answers with rules fallback" : "Local rules only", detail: "Advisory only: never sends, approves, books, changes suppressions, money or permissions.",
      outstanding: [...makeMissing, ...(process.env.NRR_ATLAS_MAKE_ENABLED === "true" ? [] : ["NRR_ATLAS_MAKE_ENABLED=true"]), ...(cfg.atlasAssist ? [] : ["NRR_ATLAS_ASSIST_MAKE_ENABLED=true"]),
        ...need(["NRR_ATLAS_TOOLS_DB_SECRET"]), ...(process.env.NRR_ATLAS_ENDPOINTS_ENABLED === "true" ? [] : ["NRR_ATLAS_ENDPOINTS_ENABLED=true"]), ...(s?.atlas_tools ? [] : ["Database: atlas_tool_config.enabled"])],
      pauseKey: "atlas_make", test: "make_nrr10", scenario: "9299508", checkKeys: ["make_nrr10", "atlas"] }),
    card({ key: "push", title: "Web push", status: vapid.ok ? (cfg.push ? "ready" : "off") : "not_configured", mode: cfg.push ? "Conversation alerts pushed" : "Alerts queued, not pushed",
      detail: "Generic lock-screen text only. Test alerts: Settings → Phone alerts.", outstanding: [...(vapid.ok ? [] : vapid.missing), ...(cfg.push ? [] : ["NRR_CONVERSATION_PUSH_ENABLED=true"]), ...need(["NRR_INTERNAL_API_SECRET"])],
      pauseKey: "web_push", test: "web_push", scenario: null }),
    card({ key: "jobs", title: "Scheduled jobs", status: ((jobs.data ?? []) as any[]).some((j) => j.enabled) ? "ready" : "off", mode: "No scheduler is created by NRR",
      detail: "Daily scan, prospect clean-up (database); follow-up worker and alert dispatch (POST /api/internal/*).", outstanding: [...need(["NRR_INTERNAL_API_SECRET"]), "Scheduler entries (not created)"],
      pauseKey: "scheduled_jobs", test: null, scenario: null }),
    card({ key: "email_capture", title: "Email reply capture (NRR 06)", status: s?.inbound_capture === "true" && process.env.NRR_INBOUND_REPLIES_ENABLED === "true" ? "ready" : "off", mode: "Existing Production capture",
      detail: "Captures campaign replies into Replies & Leads. Verified only by a captured email that has its text; an email captured without its text counts as a failure.", outstanding: [...need(["NRR_INBOUND_DB_SECRET", "NRR_RELAY_API_KEY"]), ...(process.env.NRR_INBOUND_REPLIES_ENABLED === "true" ? [] : ["NRR_INBOUND_REPLIES_ENABLED=true"])],
      pauseKey: "email_capture", test: null, scenario: null }),
    card({ key: "sms_capture", title: "SMS reply capture (NRR 08)", status: s?.sms_capture && sms.inboundEnabled ? "ready" : "off", mode: "Off until device filtering is verified",
      detail: "Shared numbers go to the review queue; an ambiguous STOP holds the number for every client.", outstanding: [...need(["NRR_SMS_DB_SECRET"]), ...(sms.inboundEnabled ? [] : ["NRR_SMS_INBOUND_ENABLED=true"])],
      pauseKey: "sms_capture", test: null, scenario: null }),
    card({ key: "personal_email", title: "Brevo personalised campaign emails", status: process.env.NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED === "true" && brevoApiKey() ? "simulation" : "off",
      mode: "One server-rendered email per recipient (verified history)", detail: "Brevo transactional; no contact attributes are written, so clients can't overwrite each other's history. Each email has its own signed unsubscribe link and one-click header.",
      outstanding: [...(brevoApiKey() ? [] : ["BREVO_API_KEY"]), ...need(["NRR_PUBLIC_BASE_URL", "NRR_UNSUBSCRIBE_SECRET"]),
        ...(process.env.NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED === "true" ? [] : ["NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED=true"]),
        "Database: personal_email_config.enabled", "Controlled test to an internal address, then check Brevo's transactional log"], pauseKey: "campaign_email", test: null, scenario: null, checkKeys: ["personal_email"] }),
    card({ key: "sms_callbacks", title: "SMS delivery callbacks (NRR 09)", status: has("NRR_INTERNAL_API_SECRET") && has("NRR_SMS_DB_SECRET") ? "simulation" : "not_configured",
      mode: "Campaign receipts and one-to-one reply receipts", detail: "Receipts only move a message forward; unknown ids are recorded, never applied.",
      outstanding: [...need(["NRR_INTERNAL_API_SECRET", "NRR_SMS_DB_SECRET"]), "Make: NRR 09 bearer header for /api/internal/reply-delivery (outstanding in Make)", "Enable the NRR 09 callback modules after a fictional test"],
      pauseKey: "sms_campaigns", test: null, scenario: "9285792", checkKeys: ["sms_callbacks"] }),
    card({ key: "sms_privacy", title: "Inbound SMS privacy verification", status: "off", mode: "Not verified", detail: "Personal messages, one-time codes and short codes must be dropped on the phone or in Make before NRR 08 posts anything.",
      outstanding: ["Confirm the phone/Make filter (NRR 08) with fictional messages", "Then NRR_SMS_INBOUND_ENABLED=true"], pauseKey: "sms_capture", test: null, scenario: "9285766", checkKeys: ["sms_privacy"] }),
    card({ key: "followup_workers", title: "Follow-up workers", status: cfg.followups ? "simulation" : "off", mode: "Dashboard is the only scheduler", detail: "One worker at a time (lease); every step rechecked and rendered at dispatch; NRR 11/11B advisory only.",
      outstanding: [...(cfg.followups ? [] : ["NRR_FOLLOWUP_DISPATCH_ENABLED=true"]), "Database: followup_config.dispatch_enabled", "A scheduler calling POST /api/internal/followups/dispatch (none is created)",
        "POST /api/internal/replies/recheck for late email confirmation (optional schedule)"], pauseKey: "followups", test: null, scenario: null, checkKeys: ["followup_workers"] }),
    card({ key: "scanner", title: "Opportunity scanning", status: "simulation", mode: "Dashboard scanner authoritative; NRR 12 advisory", detail: "NRR 12 still uses fictional fixtures. Its reports are parsed for comparison only and never written to records.",
      outstanding: ["NRR 12 on real data only after a reviewed change; keep the dashboard scanner as the source"], pauseKey: "scheduled_jobs", test: null, scenario: "9302287", checkKeys: ["scanner"] }),
    card({ key: "handovers", title: "Client handovers", status: cfg.handover ? "simulation" : "off", mode: "Through NRR 13 to verified addresses",
      detail: `${((clients.data ?? []) as any[]).filter((c) => c.handover_email_verified_at).length} verified destination(s). Whitelisted summary only; no internal notes, costs or commission.`,
      outstanding: [...(cfg.handover ? [] : ["NRR_HANDOVER_DELIVERY_ENABLED=true"]), "Verify each client's handover address (below)"], pauseKey: "handover_delivery", test: null, scenario: "9340458", checkKeys: ["handovers"] }),
    card({ key: "personalisation", title: "Personalisation", status: pz.error ? "not_ready" : "ready", mode: pz.error ? "Migration 20261224120000 not applied" : "Verified facts from the database",
      detail: "First name, business name and one verified completed service or quotation. Customers without them are excluded with a reason; nobody gets a generic message.",
      outstanding: pz.error ? ["Apply migration 20261224120000_nrr_personalisation_alignment"] : [], pauseKey: null, test: null, scenario: "9340655", checkKeys: ["personalisation"] }),
  ];
  const counts: Record<string, number> = {};
  for (const d of (disp.data ?? []) as any[]) counts[d.status] = (counts[d.status] ?? 0) + 1;
  return {
    migrationApplied, allPaused, cards,
    limits: limits.data ?? null, usage: usage.data ?? null, presend: presend.data ?? null, deviceRef: cfg.sms.deviceRef,
    workers: ((workers.data ?? []) as any[]).map((w) => ({ worker: w.worker, status: w.status, startedAt: w.started_at, result: w.result ?? {} })),
    jobs: ((jobs.data ?? []) as any[]).map((j) => ({ job: j.job, enabled: j.enabled })),
    atlasRuns: [...((aRuns.data ?? []) as any[]).map((r) => ({ status: r.status, createdAt: r.created_at, kind: "conversation_assist" })),
      ...((aConv.data ?? []) as any[]).map((r) => ({ status: r.status, createdAt: r.created_at, kind: "chat" }))].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 12),
    dispatches: counts,
    generatedAt: new Date().toISOString(),
    scenarios: SCENARIOS.map((d) => scenarioState(d, {
      env: process.env, now: new Date(),
      paused: (k) => !!k && (paused.get(k) === true || (allPaused && !["email_capture", "sms_capture"].includes(k))),
      checks: (keys) => { const c = chk(keys); return { lastOk: c.lastOk?.at ?? null, lastFail: c.lastFail?.at ?? null }; },
    })),
    destinations: ((clients.data ?? []) as any[]).map((c) => ({ id: c.id, name: c.business_name, email: c.handover_email ?? null, verified: !!c.handover_email_verified_at })),
  };
}

type Evidence = Record<string, { ok: { at: string; detail: string | null } | null; fail: { at: string; detail: string | null } | null }>;

/**
 * The latest real outcome of each integration, read from the records it produces. A configured variable
 * or an active Make scenario is never evidence on its own. Missing tables or columns (an older
 * database) simply give no evidence.
 */
async function operationalEvidence(supabase: any, workerRows: any[], atlasRows: any[]): Promise<Evidence> {
  const ev: Evidence = {};
  const put = (key: string, ok: { at: string; detail: string | null } | null, fail: { at: string; detail: string | null } | null) => { ev[key] = { ok, fail }; };
  const first = async (q: PromiseLike<{ data: any[] | null; error: unknown }>) => { try { const r = await q; return r.error ? null : (r.data?.[0] ?? null); } catch { return null; } };
  const [capOk, capFail, m365Ok, m365Fail, campOk, campFail, smsOk, smsFail] = await Promise.all([
    first(supabase.from("nrr_inbound_messages").select("captured_at").not("excerpt", "is", null).or("capture_warning.is.null,capture_warning.eq.body_repaired").order("captured_at", { ascending: false }).limit(1)),
    first(supabase.from("nrr_inbound_messages").select("captured_at").eq("capture_warning", "body_unavailable").order("captured_at", { ascending: false }).limit(1)),
    first(supabase.from("nrr_reply_dispatches").select("finished_at, created_at").eq("provider", "m365").in("status", ["accepted", "sent", "delivered", "reconciled_sent"]).order("created_at", { ascending: false }).limit(1)),
    first(supabase.from("nrr_reply_dispatches").select("finished_at, created_at, status").eq("provider", "m365").in("status", ["failed", "uncertain"]).order("created_at", { ascending: false }).limit(1)),
    first(supabase.from("nrr_campaigns").select("sent_at").eq("send_status", "sent").order("sent_at", { ascending: false }).limit(1)),
    first(supabase.from("nrr_campaigns").select("updated_at").in("send_status", ["failed", "uncertain"]).order("updated_at", { ascending: false }).limit(1)),
    first(supabase.from("nrr_sms_messages").select("status_at").in("status", ["sent", "delivered"]).order("status_at", { ascending: false }).limit(1)),
    first(supabase.from("nrr_sms_messages").select("status_at").in("status", ["failed", "uncertain"]).order("status_at", { ascending: false }).limit(1)),
  ]);
  put("email_capture", capOk ? { at: capOk.captured_at, detail: "A campaign reply was captured with its text." } : null,
    capFail ? { at: capFail.captured_at, detail: "An email was captured WITHOUT its text (NRR 06 sent no usable body)." } : null);
  put("m365", m365Ok ? { at: m365Ok.finished_at ?? m365Ok.created_at, detail: "Microsoft 365 accepted a live reply." } : null,
    m365Fail ? { at: m365Fail.finished_at ?? m365Fail.created_at, detail: `A live reply ended ${m365Fail.status}.` } : null);
  put("brevo", campOk ? { at: campOk.sent_at, detail: "A campaign was sent through Brevo." } : null, campFail ? { at: campFail.updated_at, detail: "A campaign send failed or is uncertain." } : null);
  put("textbee", smsOk ? { at: smsOk.status_at, detail: "A text was sent or delivered." } : null, smsFail ? { at: smsFail.status_at, detail: "A text failed or is uncertain." } : null);
  const atlasOk = atlasRows.find((r) => r.status === "completed"), atlasFail = atlasRows.find((r) => r.status === "uncertain" || r.status === "failed");
  put("atlas", atlasOk ? { at: atlasOk.created_at, detail: "NRR 10 answered an Atlas request." } : null, atlasFail ? { at: atlasFail.created_at, detail: `An Atlas request ended ${atlasFail.status}.` } : null);
  const fw = workerRows.filter((w) => String(w.worker).startsWith("followup"));
  const fwOk = fw.find((w) => w.status === "succeeded"), fwFail = fw.find((w) => w.status === "failed");
  put("followup_workers", fwOk ? { at: fwOk.started_at, detail: "The follow-up worker completed a run." } : null, fwFail ? { at: fwFail.started_at, detail: "A follow-up worker run failed." } : null);
  return ev;
}
