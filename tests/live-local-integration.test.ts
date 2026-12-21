// @vitest-environment node
/**
 * LOCAL integration test: the real adapters → the local demo gateway → PostgREST → Postgres,
 * with fictional Make/Textbee responses. Runs only when NRR_LOCAL_INTEGRATION=1 and the local
 * demo is up (scripts/local-demo/run.sh). Never touches a shared database or a real provider.
 */
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { dispatchReply, runPresendCheck } from "@/lib/live/dispatch";
import type { SmsProvider } from "@/lib/sms/provider";

const RUN = process.env.NRR_LOCAL_INTEGRATION === "1";
const URL = "http://127.0.0.1:54321";
const SECRET = "local-fictional-integration-secret-0123456789";
const env = { MAKE_API_ZONE: "eu1.make.com", MAKE_API_TOKEN: "fictional-make-token-abcdefghijklmnop", NRR_INTEGRATION_DB_SECRET: SECRET, NRR_M365_REPLIES_ENABLED: "true",
  NRR13_SCENARIO_ID: "9400001", NRR_M365_MAILBOX: "replies@nexai.test", NRR_SMS_ENABLED: "true", NRR_SMS_MAKE_ENABLED: "true", NRR_SMS_SEND_ENABLED: "true",
  NRR_SMS_REPLIES_ENABLED: "true", NRR_MAKE_SMS_SEND_WEBHOOK_URL: "https://hook.eu1.make.com/fictional", NRR_SMS_DEVICE_ID: "demo-phone-01", NRR_PRESEND_CHECK_ENABLED: "true" };
const sql = (q: string) => execSync(`su postgres -c "psql -qAt -v ON_ERROR_STOP=1 -d nrr_local_demo"`, { input: q }).toString().trim();
const asOwner = (q: string) => sql(`begin; select set_config('request.jwt.claim.sub', (select user_id::text from nrr_staff where role = 'owner' limit 1), true); set local role authenticated; ${q}; commit;`);
const noSleep = async () => {};

describe.skipIf(!RUN)("live adapters against the local database", () => {
  const db = RUN ? createClient(URL, readFileSync("/tmp/nrr-local-demo/anon.key", "utf8").trim(), { auth: { persistSession: false } }) : null;
  const setup = () => { execSync(`su postgres -c "psql -q -v ON_ERROR_STOP=1 -d nrr_local_demo -f ${process.cwd()}/scripts/db/live-integration-grant-service-functions.sql"`); return sql(`
    update nrr_private.integration_config set secret_sha256 = encode(sha256(convert_to('${SECRET}', 'UTF8')), 'hex');
    update nrr_private.reply_send_config set enabled = true, email_enabled = true, sms_enabled = true;
    update nrr_provider_limits set daily_limit = 50, period_limit = 300, period_start_day = 1, source_note = 'fictional test' where provider = 'textbee';
    update nrr_sms_settings set quiet_start_hour = 2, quiet_end_hour = 3 where client_id = (select id from nrr_clients where business_name = 'Glasgow Heating Solutions');
    insert into nrr_sms_devices (device_ref, label, authorised) values ('demo-phone-01', 'Fictional demo phone', true) on conflict (device_ref) do nothing;`); };
  const draft = (email: string, channel: "email" | "sms", body: string) => {
    const conv = sql(`select c.id from nrr_conversations c join nrr_contacts k on k.id = c.contact_id where k.email = '${email}'`);
    sql(`update nrr_conversation_messages set provider_message_id = coalesce(provider_message_id, 'AAMk-local-' || left(id::text, 8)), email_message_id = coalesce(email_message_id, '<local-' || left(id::text, 8) || '@customer.test>')
         where conversation_id = '${conv}' and direction = 'inbound'; update nrr_conversations set needs_review = false where id = '${conv}';
         update nrr_reply_drafts set status = 'discarded', approved_at = null, approved_version = null, approval_fingerprint = null, approved_by = null where conversation_id = '${conv}' and status in ('draft','approved','awaiting_approval');`);
    const out = asOwner(`select (d).id || ' ' || (d).version from (select public.nrr_reply_draft_save('${conv}', 0, '${channel}', ${channel === "email" ? "'Re: your enquiry'" : "null"}, '${body}', 'operator', false) d) x`);
    const [id, version] = out.split("\n").filter(Boolean).at(-1)!.split(" ");
    asOwner(`select public.nrr_reply_approve('${id}', ${version})`);
    asOwner(`select public.nrr_reply_send('${id}', ${version}, 'local-key-${Date.now()}', false)`);
    return { conv, id };
  };
  const fakeMake = (answer: (req: string) => unknown, opts: { hang?: boolean } = {}) => {
    let req = ""; let runs = 0;
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/run")) { runs++; req = JSON.parse(String(init?.body)).data.request_id; if (opts.hang) throw Object.assign(new Error("t"), { name: "TimeoutError" }); return Response.json({ executionId: "exec-local-0001" }); }
      return Response.json({ status: "SUCCESS", outputs: answer(req) });
    }) as unknown as typeof fetch;
    return { f, runs: () => runs };
  };

  it("approved email reply: dispatched once through NRR 13 in the original thread, ids recorded", async () => {
    setup();
    const { id } = draft("stuart.boyle@customer.test", "email", "Hi Stuart, a service usually sorts pressure loss. We will call you to book.");
    const m = fakeMake((req) => ({ nrr13_response: { request_id: req, status: "sent", provider_message_id: "AAMk-reply-local-1", internet_message_id: "<reply-local-1@nexai.test>" } }));
    const [a, b] = await Promise.all([dispatchReply(id, { db, env, fetchImpl: m.f, sleep: noSleep }), dispatchReply(id, { db, env, fetchImpl: m.f, sleep: noSleep })]);
    expect([a.status, b.status].filter((s) => s === "accepted")).toHaveLength(1);
    expect(m.runs()).toBe(1);
    expect(sql(`select status || '|' || provider_message_id || '|' || internet_message_id from nrr_reply_drafts where id = '${id}'`)).toBe("accepted|AAMk-reply-local-1|<reply-local-1@nexai.test>");
    expect(sql(`select status from nrr_conversation_messages where source_id = '${id}'`)).toBe("accepted");
  });

  it("timeout: uncertain, recorded, never resent", async () => {
    setup();
    const { id } = draft("eilidh.macrae@customer.test", "email", "Hi Eilidh, we will call you on Thursday morning.");
    const m = fakeMake(() => ({}), { hang: true });
    expect((await dispatchReply(id, { db, env, fetchImpl: m.f, sleep: noSleep })).status).toBe("uncertain");
    expect(sql(`select status from nrr_reply_drafts where id = '${id}'`)).toBe("uncertain");
    expect(() => asOwner(`select public.nrr_reply_send('${id}', 1, 'local-key-again-1', false)`)).toThrow();
  });

  it("SMS: blocked without a fresh pre-send check; NRR 09C clears it; one recipient sent", async () => {
    setup();
    const { id } = draft("agnes.lennox@customer.test", "sms", "Hi Agnes, an engineer will call you shortly. Reply STOP to opt out.");
    const prov: SmsProvider = { name: "make_textbee", submit: vi.fn(async (r: Parameters<SmsProvider["submit"]>[0]) => ({ outcome: "accepted" as const, simulation: false, acceptedCount: 1,
      perMessage: [{ customer_id: r.messages[0].customer_id, phone_number: r.messages[0].phone_number, status: "accepted", provider_message_id: "tb-local-1" }] })) };
    const blocked = await dispatchReply(id, { db, env, sms: prov, sleep: noSleep });
    expect(blocked.status).toBe("blocked");
    expect(prov.submit).not.toHaveBeenCalled();
    const now = new Date().toISOString();
    const m = fakeMake(() => ({ device_id: "demo-phone-01", check_kind: "pre_send", health_status: "healthy", checked_at: now, last_seen: now, online: true, sending_available: true, simulation_mode: false }));
    expect((await runPresendCheck({ db, env, fetchImpl: m.f, sleep: noSleep })).ok).toBe(true);
    asOwner(`select public.nrr_reply_send('${id}', (select version from nrr_reply_drafts where id = '${id}'), 'local-key-sms-2', false)`);
    expect((await dispatchReply(id, { db, env, sms: prov, sleep: noSleep })).status).toBe("accepted");
    expect(prov.submit).toHaveBeenCalledTimes(1);
    expect(sql(`select provider || '|' || status from nrr_reply_dispatches where draft_id = '${id}' and status = 'accepted'`)).toBe("textbee|accepted");
  });
});
