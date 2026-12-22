/**
 * Every Make scenario the dashboard knows about, and its state as far as THIS
 * server can tell. A scenario id on its own never makes anything healthy:
 * "live and healthy" needs the server switches on, nothing outstanding on the
 * Make side, and a successful recorded check or live operation in the last 24
 * hours. NRR cannot inspect Make's own configuration; "Make changes
 * outstanding" comes from docs/make-dashboard-alignment.md.
 */
export type ScenarioState =
  | "not_configured" | "configured_disabled" | "simulation_only" | "ready_for_testing"
  | "live_healthy" | "paused" | "failed" | "awaiting_provider_verification";

export const SCENARIO_STATE_LABELS: Record<ScenarioState, string> = {
  not_configured: "Not configured", configured_disabled: "Configured, disabled", simulation_only: "Simulation only", ready_for_testing: "Ready for controlled testing",
  live_healthy: "Live and healthy", paused: "Paused", failed: "Failed", awaiting_provider_verification: "Awaiting provider verification",
};

export type Trigger = "dashboard_webhook" | "dashboard_api_run" | "posts_to_dashboard" | "scheduled_in_make" | "called_by_nrr10" | "called_by_nrr11b";

export interface ScenarioDef {
  code: string; name: string; id: number; trigger: Trigger; purpose: string;
  /** Env names this server needs for it (names only). */
  requires: string[];
  /** Server switch that must be "true" for live use (null = no live switch: production flow or advisory). */
  liveSwitch: string | null;
  /** Never sends or writes live records from the dashboard's side. */
  advisory: boolean;
  /** Make-side changes still outstanding for full alignment (from the alignment document). */
  makeChanges: number;
  /** Which recorded checks/pauses belong to it. */
  checkKeys: string[]; pauseKey: string | null;
  /** Make shows it active (as reported by the Make owner, not verified here). */
  reportedActive: boolean;
}

const MAKE_API = ["MAKE_API_ZONE", "MAKE_API_TOKEN"];

export const SCENARIOS: ScenarioDef[] = [
  { code: "NRR 01", name: "AI Customer & Campaign Analyser", id: 8801073, trigger: "dashboard_webhook", purpose: "Analyses an uploaded customer database and suggests campaigns.", requires: ["MAKE_NRR01_WEBHOOK_URL", "MAKE_WEBHOOK_API_KEY"], liveSwitch: null, advisory: false, makeChanges: 0, checkKeys: ["nrr01"], pauseKey: null, reportedActive: true },
  { code: "NRR 02", name: "AI Campaign Creator", id: 8801383, trigger: "dashboard_webhook", purpose: "Writes campaign drafts for review.", requires: ["MAKE_NRR02_WEBHOOK_URL", "MAKE_WEBHOOK_API_KEY"], liveSwitch: null, advisory: false, makeChanges: 1, checkKeys: ["nrr02"], pauseKey: null, reportedActive: true },
  { code: "NRR 03", name: "Brevo Campaign Manager", id: 8801767, trigger: "dashboard_webhook", purpose: "Creates the Brevo draft for an approved campaign.", requires: ["MAKE_NRR03_WEBHOOK_URL", "MAKE_WEBHOOK_API_KEY"], liveSwitch: "NRR_CAMPAIGN_SENDING_ENABLED", advisory: false, makeChanges: 0, checkKeys: ["brevo"], pauseKey: "campaign_email", reportedActive: true },
  { code: "NRR 04", name: "AI Reply Analyser", id: 8801983, trigger: "dashboard_webhook", purpose: "Classifies captured replies (six categories + detailed tag).", requires: ["MAKE_NRR04_WEBHOOK_URL", "MAKE_WEBHOOK_API_KEY"], liveSwitch: null, advisory: false, makeChanges: 1, checkKeys: ["nrr04"], pauseKey: null, reportedActive: true },
  { code: "NRR 05", name: "Brevo Audience Sync", id: 9002466, trigger: "dashboard_webhook", purpose: "Syncs a campaign's reviewed audience to a Brevo list.", requires: ["MAKE_NRR05_WEBHOOK_URL", "MAKE_WEBHOOK_API_KEY"], liveSwitch: null, advisory: false, makeChanges: 0, checkKeys: ["nrr05"], pauseKey: "campaign_email", reportedActive: true },
  { code: "NRR 06", name: "Automatic Campaign Reply Capture", id: 9016610, trigger: "posts_to_dashboard", purpose: "Posts campaign replies from Microsoft 365 to /api/inbound/reply.", requires: ["NRR_INBOUND_DB_SECRET", "NRR_INBOUND_SIGNING_SECRET"], liveSwitch: "NRR_INBOUND_REPLIES_ENABLED", advisory: false, makeChanges: 0, checkKeys: ["email_capture"], pauseKey: "email_capture", reportedActive: true },
  { code: "NRR 07", name: "SMS Campaign Sender", id: 9285739, trigger: "dashboard_webhook", purpose: "Sends approved texts through Textbee, one result per recipient.", requires: ["NRR_MAKE_SMS_SEND_WEBHOOK_URL", "NRR_SMS_DEVICE_ID", "NRR_INTEGRATION_DB_SECRET"], liveSwitch: "NRR_SMS_SEND_ENABLED", advisory: false, makeChanges: 2, checkKeys: ["textbee"], pauseKey: "sms_campaigns", reportedActive: false },
  { code: "NRR 08", name: "Automatic SMS Reply Capture", id: 9285766, trigger: "posts_to_dashboard", purpose: "Posts incoming texts to /api/sms/inbound.", requires: ["NRR_SMS_DB_SECRET"], liveSwitch: "NRR_SMS_INBOUND_ENABLED", advisory: false, makeChanges: 1, checkKeys: ["sms_capture"], pauseKey: "sms_capture", reportedActive: false },
  { code: "NRR 09", name: "SMS Delivery & Device Monitoring", id: 9285792, trigger: "posts_to_dashboard", purpose: "Posts delivery receipts (campaigns and one-to-one replies).", requires: ["NRR_SMS_DB_SECRET", "NRR_INTERNAL_API_SECRET"], liveSwitch: "NRR_SMS_SEND_ENABLED", advisory: false, makeChanges: 1, checkKeys: ["textbee"], pauseKey: "sms_campaigns", reportedActive: false },
  { code: "NRR 09B", name: "SMS Device Health Monitoring", id: 9292507, trigger: "scheduled_in_make", purpose: "12-hour heartbeat. Never authorises a send.", requires: ["NRR_SMS_DB_SECRET"], liveSwitch: null, advisory: true, makeChanges: 0, checkKeys: ["device"], pauseKey: null, reportedActive: false },
  { code: "NRR 09C", name: "Pre-send Device Check", id: 9339212, trigger: "dashboard_api_run", purpose: "Fresh device check immediately before live SMS.", requires: [...MAKE_API, "NRR_INTEGRATION_DB_SECRET", "NRR_SMS_DEVICE_ID"], liveSwitch: "NRR_PRESEND_CHECK_ENABLED", advisory: false, makeChanges: 0, checkKeys: ["device"], pauseKey: "sms_replies", reportedActive: false },
  { code: "NRR 10", name: "Atlas AI Campaign Manager", id: 9299508, trigger: "dashboard_api_run", purpose: "Advisory answers, briefings and conversation_assist.", requires: [...MAKE_API], liveSwitch: "NRR_ATLAS_MAKE_ENABLED", advisory: true, makeChanges: 1, checkKeys: ["atlas"], pauseKey: "atlas_make", reportedActive: false },
  { code: "NRR 10A", name: "Customer & Opportunity Intelligence", id: 9299656, trigger: "called_by_nrr10", purpose: "Specialist: customers and opportunities (/api/atlas/customer-intelligence).", requires: ["NRR_ATLAS_TOOLS_DB_SECRET"], liveSwitch: "NRR_ATLAS_ENDPOINTS_ENABLED", advisory: true, makeChanges: 1, checkKeys: ["atlas"], pauseKey: "atlas_make", reportedActive: false },
  { code: "NRR 10B", name: "Campaign & Lead Intelligence", id: 9300234, trigger: "called_by_nrr10", purpose: "Specialist: campaigns, leads and conversation_assist context.", requires: ["NRR_ATLAS_TOOLS_DB_SECRET"], liveSwitch: "NRR_ATLAS_ENDPOINTS_ENABLED", advisory: true, makeChanges: 1, checkKeys: ["atlas"], pauseKey: "atlas_make", reportedActive: false },
  { code: "NRR 10C", name: "Revenue & Performance Analysis", id: 9300568, trigger: "called_by_nrr10", purpose: "Specialist: revenue evidence (integer pence, four kinds kept apart).", requires: ["NRR_ATLAS_TOOLS_DB_SECRET"], liveSwitch: "NRR_ATLAS_ENDPOINTS_ENABLED", advisory: true, makeChanges: 1, checkKeys: ["atlas"], pauseKey: "atlas_make", reportedActive: false },
  { code: "NRR 10D", name: "Operational Intelligence", id: 9300759, trigger: "called_by_nrr10", purpose: "Specialist: operations, capacity, device and queue health.", requires: ["NRR_ATLAS_TOOLS_DB_SECRET"], liveSwitch: "NRR_ATLAS_ENDPOINTS_ENABLED", advisory: true, makeChanges: 1, checkKeys: ["atlas"], pauseKey: "atlas_make", reportedActive: false },
  { code: "NRR 11", name: "Automated Follow-up Manager", id: 9302081, trigger: "called_by_nrr11b", purpose: "Eligibility reference for NRR 11B. Never sends; the dashboard schedules.", requires: [], liveSwitch: null, advisory: true, makeChanges: 0, checkKeys: ["followups"], pauseKey: "followups", reportedActive: false },
  { code: "NRR 11B", name: "Personalised Follow-up Review", id: 9340728, trigger: "dashboard_api_run", purpose: "Advisory follow-up drafts for review. Never dispatches.", requires: [...MAKE_API], liveSwitch: "NRR11B_REVIEW_ENABLED", advisory: true, makeChanges: 1, checkKeys: ["followups"], pauseKey: "followups", reportedActive: false },
  { code: "NRR 12", name: "Revenue Opportunity Scanner", id: 9302287, trigger: "dashboard_api_run", purpose: "Advisory scan to compare with the dashboard's scanner. Never writes records.", requires: [...MAKE_API], liveSwitch: null, advisory: true, makeChanges: 1, checkKeys: ["jobs"], pauseKey: "scheduled_jobs", reportedActive: false },
  { code: "NRR 13", name: "Microsoft 365 Customer Reply", id: 9340458, trigger: "dashboard_api_run", purpose: "Approved one-to-one email replies in the original thread; handovers.", requires: [...MAKE_API, "NRR_INTEGRATION_DB_SECRET", "NRR_M365_MAILBOX"], liveSwitch: "NRR_M365_REPLIES_ENABLED", advisory: false, makeChanges: 3, checkKeys: ["m365"], pauseKey: "email_replies", reportedActive: false },
  { code: "NRR 14", name: "Personalised Message Drafts", id: 9340655, trigger: "dashboard_api_run", purpose: "Review-only personalised drafts (optional; deterministic rendering is the default).", requires: [...MAKE_API], liveSwitch: "NRR14_DRAFTS_ENABLED", advisory: true, makeChanges: 1, checkKeys: ["nrr14"], pauseKey: null, reportedActive: false },
];

export interface ScenarioInputs {
  env: Record<string, string | undefined>;
  paused: (key: string | null) => boolean;
  checks: (keys: string[]) => { lastOk: string | null; lastFail: string | null };
  now: Date;
}
export interface ScenarioRow { def: ScenarioDef; state: ScenarioState; missing: string[]; why: string }

export function scenarioState(def: ScenarioDef, i: ScenarioInputs): ScenarioRow {
  const missing = def.requires.filter((k) => !i.env[k]?.trim());
  const on = def.liveSwitch ? i.env[def.liveSwitch] === "true" : false;
  const { lastOk, lastFail } = i.checks(def.checkKeys);
  const row = (state: ScenarioState, why: string): ScenarioRow => ({ def, state, missing, why });
  if (i.paused(def.pauseKey)) return row("paused", "Paused in this control centre.");
  if (missing.length) return row("not_configured", `Missing on this server: ${missing.join(", ")}.`);
  if (def.advisory && !on) return row("simulation_only", def.liveSwitch ? `Advisory; ${def.liveSwitch} is off, so the dashboard uses its own rules.` : "Advisory only: the dashboard stays the source of truth.");
  if (def.liveSwitch && !on) return row("configured_disabled", `${def.liveSwitch} isn't true.`);
  if (def.makeChanges > 0) return row("awaiting_provider_verification", `${def.makeChanges} Make change(s) outstanding (see the alignment document), then a controlled test.`);
  if (lastFail && (!lastOk || lastFail > lastOk)) return row("failed", `Last check failed (${lastFail.slice(0, 16).replace("T", " ")}).`);
  if (lastOk && i.now.getTime() - Date.parse(lastOk) < 24 * 3600_000) return row("live_healthy", `Last successful check ${lastOk.slice(0, 16).replace("T", " ")}.`);
  if (!def.liveSwitch && def.reportedActive) return row("ready_for_testing", "Active in Make (reported by the Make owner, not verified here). No successful check recorded by this server in the last 24 hours.");
  return row("ready_for_testing", "Configured. No successful check in the last 24 hours: run a controlled test.");
}
