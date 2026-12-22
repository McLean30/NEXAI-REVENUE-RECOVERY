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
  const paused = new Map<string, boolean>(((controls.data ?? []) as any[]).map((c) => [c.key, c.paused]));
  const allPaused = paused.get("all") === true;
  const chk = (keys: string[]) => {
    const rows = ((checks.data ?? []) as any[]).filter((c) => keys.includes(c.integration));
    const ok = rows.find((r) => r.ok); const bad = rows.find((r) => !r.ok);
    return { lastOk: ok ? { at: ok.checked_at, detail: ok.detail } : null, lastFail: bad ? { at: bad.checked_at, detail: bad.detail } : null };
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
      outstanding: emailMissing, pauseKey: "email_replies", test: "make_nrr13", scenario: cfg.email.scenarioId ? String(cfg.email.scenarioId) : "not created yet", checkKeys: ["make_nrr13"] }),
    card({ key: "brevo", title: "Brevo", status: brevoApiKey() ? (process.env.NRR_CAMPAIGN_SENDING_ENABLED === "true" ? "ready" : "off") : "not_configured",
      mode: process.env.NRR_CAMPAIGN_SENDING_ENABLED === "true" ? "Campaign sending on" : "Campaign sending off", detail: `Campaigns (sendNow) and approved follow-up emails (transactional${cfg.followups ? ", on" : ", off"}).`,
      outstanding: [...need(["BREVO_API_KEY"]), ...(process.env.NRR_CAMPAIGN_SENDING_ENABLED === "true" ? [] : ["NRR_CAMPAIGN_SENDING_ENABLED=true"])], pauseKey: "campaign_email", test: "brevo", scenario: null }),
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
      pauseKey: "atlas_make", test: "make_nrr10", scenario: "9299508", checkKeys: ["make_nrr10"] }),
    card({ key: "push", title: "Web push", status: vapid.ok ? (cfg.push ? "ready" : "off") : "not_configured", mode: cfg.push ? "Conversation alerts pushed" : "Alerts queued, not pushed",
      detail: "Generic lock-screen text only. Test alerts: Settings → Phone alerts.", outstanding: [...(vapid.ok ? [] : vapid.missing), ...(cfg.push ? [] : ["NRR_CONVERSATION_PUSH_ENABLED=true"]), ...need(["NRR_INTERNAL_API_SECRET"])],
      pauseKey: "web_push", test: "web_push", scenario: null }),
    card({ key: "jobs", title: "Scheduled jobs", status: ((jobs.data ?? []) as any[]).some((j) => j.enabled) ? "ready" : "off", mode: "No scheduler is created by NRR",
      detail: "Daily scan, prospect clean-up (database); follow-up worker and alert dispatch (POST /api/internal/*).", outstanding: [...need(["NRR_INTERNAL_API_SECRET"]), "Scheduler entries (not created)"],
      pauseKey: "scheduled_jobs", test: null, scenario: null }),
    card({ key: "email_capture", title: "Email reply capture (NRR 06)", status: s?.inbound_capture === "true" && process.env.NRR_INBOUND_REPLIES_ENABLED === "true" ? "ready" : "off", mode: "Existing Production capture",
      detail: "Captures campaign replies into Replies & Leads. Provider message ids are stored when NRR 06 sends them.", outstanding: [...need(["NRR_INBOUND_DB_SECRET", "NRR_RELAY_API_KEY"]), ...(process.env.NRR_INBOUND_REPLIES_ENABLED === "true" ? [] : ["NRR_INBOUND_REPLIES_ENABLED=true"])],
      pauseKey: "email_capture", test: null, scenario: null }),
    card({ key: "sms_capture", title: "SMS reply capture (NRR 08)", status: s?.sms_capture && sms.inboundEnabled ? "ready" : "off", mode: "Off until device filtering is verified",
      detail: "Shared numbers go to the review queue; an ambiguous STOP holds the number for every client.", outstanding: [...need(["NRR_SMS_DB_SECRET"]), ...(sms.inboundEnabled ? [] : ["NRR_SMS_INBOUND_ENABLED=true"])],
      pauseKey: "sms_capture", test: null, scenario: null }),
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
    scenarios: SCENARIOS.map((d) => scenarioState(d, {
      env: process.env, now: new Date(),
      paused: (k) => !!k && (paused.get(k) === true || (allPaused && !["email_capture", "sms_capture"].includes(k))),
      checks: (keys) => { const c = chk(keys); return { lastOk: c.lastOk?.at ?? null, lastFail: c.lastFail?.at ?? null }; },
    })),
    destinations: ((clients.data ?? []) as any[]).map((c) => ({ id: c.id, name: c.business_name, email: c.handover_email ?? null, verified: !!c.handover_email_verified_at })),
  };
}
