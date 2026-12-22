// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { approvalFingerprint, audienceFingerprint, brevoDraftProblems, replyToFor, type DeliveryView } from "@/lib/campaigns/delivery";
import { approveSend, buildDeliveryView, createLiveDraft, loadDeliveryContext, refreshStatus, sendApproved } from "@/lib/campaigns/delivery-server";
import { buildNrr03LiveDraftBody, classifyLiveDraftBody } from "@/lib/integrations/nrr03-live";
import { parseBrevoCampaign } from "@/lib/brevo/api";
import { handleLiveDraftRequest, handleSendRequest } from "@/lib/campaigns/delivery-routes";

/*
 * Live campaign delivery: Draft -> Review -> Sync -> Brevo draft -> Approval -> Send -> Results.
 * An in-memory database that applies the same transitions as the migration,
 * and fake Make.com / Brevo endpoints. Fictional data; nothing real is called
 * and no email is ever sent.
 */

const CLIENT = "11111111-1111-4111-8111-111111111111";
const CAMPAIGN = "22222222-2222-4222-8222-222222222222";
const SEGMENT = "33333333-3333-4333-8333-333333333333";
const TOKEN = "0123456789abcdef0123456789abcdef";
const REF = "a1b2c3d4e5f6";
const LIST = 41;
const MAKE_URL = "https://hook.eu1.make.com/nrr03-test";
const ENV = {
  MAKE_NRR03_WEBHOOK_URL: MAKE_URL, BREVO_API_KEY: "test-brevo-key-0000000000000000000000",
  NRR_CAMPAIGN_SENDING_ENABLED: "true", NRR_REPLY_CAPTURE_ADDRESS: "info@nexai-digital.test",
};
const RECIPIENTS = [
  { email: "ann@customer.test", first_name: "Ann", last_name: "A" },
  { email: "bob@customer.test", first_name: "Bob", last_name: "B" },
  { email: "cat@customer.test", first_name: "Cat", last_name: "C" },
];
const REPLY_TO = `replies+nrr-${REF}@exampleplumbing.test`;

// ---------------------------------------------------------------- fake database
type Row = Record<string, unknown>;
function fakeDb(over: { row?: Row; client?: Row; mailboxes?: Row[]; exportRows?: Row[] } = {}) {
  const state = {
    row: {
      id: CAMPAIGN, client_id: CLIENT, analysis_id: null, name: "Winter service", target_segment: "Past boiler customers", campaign_goal: "", brand_tone: "",
      subject_lines: [], subject: "Time for your boiler service", email_body: "Hello {{ contact.FIRSTNAME }}, book your winter service.", follow_up_email: "",
      call_to_action: "Book now", warnings: [], status: "draft", preparation: null, brevo_campaign_id: null, brevo_campaign_status: null, brevo_created_at: null,
      brevo_content_fingerprint: null, brevo_attempt: null, created_at: "2026-12-10T10:00:00Z", updated_at: "2026-12-10T10:00:00Z", segment_id: SEGMENT, reply_ref: REF,
      audience: { brevo_sync: { list_id: LIST, list_name: "NRR | Example Plumbing | Winter", recipients: 3, recipients_sha256: audienceFingerprint(RECIPIENTS),
        sync_id: "s", synced_at: "2026-12-10T11:00:00Z", segment_id: SEGMENT, segment_name: "Boiler", folder_name: "NRR | Example Plumbing", segment_total: 5,
        eligible_now: 3, left_out_overlap: 0, skipped_campaigns: 0, contacts_received: 3, skip_campaign_ids: [] } },
      live_draft: false, brevo_list_id: null, sender_email: null, sender_name: null, reply_to: null, recipient_count: null, audience_sha256: null,
      brevo_verified_at: null, approved_at: null, approval_fingerprint: null, send_status: null, send_requested_at: null, sent_at: null,
      brevo_error: null, brevo_stats: null, brevo_checked_at: null, ...over.row,
    } as Row,
    client: { business_name: "Example Plumbing", sender_name: "Example Plumbing", sender_email: "hello@exampleplumbing.test", ...over.client } as Row,
    mailboxes: over.mailboxes ?? [{ reply_address: "replies@exampleplumbing.test", route_token: TOKEN, status: "active" }],
    exportRows: over.exportRows ?? RECIPIENTS,
    rpcCalls: [] as string[],
  };
  const r = state.row;
  const err = (message: string, code = "P0001") => ({ data: null, error: { code, message } });
  const rpc = vi.fn(async (fn: string, a: Record<string, unknown>) => {
    state.rpcCalls.push(fn);
    switch (fn) {
      case "nrr_campaign_audience_export": return { data: state.exportRows, error: null };
      case "nrr_campaign_audience": return { data: { total: 5, eligible: 3, unverified: 1, ineligible: 0, suppressed: 1, excluded: 0, test_inboxes: 0, overlaps: [] }, error: null };
      case "nrr_record_live_brevo_draft": {
        const sync = (r.audience as { brevo_sync: Row }).brevo_sync;
        if (a.p_list_id !== sync.list_id) return err("The Brevo list isn't this campaign's own synced list");
        if (a.p_audience_sha256 !== sync.recipients_sha256) return err("The audience doesn't match the last reviewed sync");
        if (a.p_sender_email !== state.client.sender_email) return err("The sender isn't this client's registered sender");
        Object.assign(r, { brevo_campaign_id: a.p_brevo_campaign_id, brevo_campaign_status: "draft", brevo_created_at: "2026-12-10T12:00:00Z", brevo_content_fingerprint: a.p_content_fingerprint,
          brevo_attempt: null, live_draft: true, brevo_list_id: a.p_list_id, sender_email: a.p_sender_email, sender_name: a.p_sender_name, reply_to: a.p_reply_to,
          recipient_count: a.p_recipient_count, audience_sha256: a.p_audience_sha256, brevo_verified_at: a.p_verified ? "2026-12-10T12:00:01Z" : null,
          approved_at: null, approval_fingerprint: null, send_status: null, sent_at: null, brevo_error: null });
        return { data: { status: "recorded" }, error: null };
      }
      case "nrr_approve_campaign_send":
        if (!r.live_draft || !r.brevo_verified_at) return err("Create and verify the live Brevo draft first");
        Object.assign(r, { approved_at: "2026-12-10T12:05:00Z", approval_fingerprint: a.p_approval_fingerprint });
        return { data: { status: "approved" }, error: null };
      case "nrr_begin_campaign_send":
        if (["sending", "sent", "uncertain"].includes(String(r.send_status))) return err("This campaign has already been sent or is being sent");
        if (!r.approved_at || r.approval_fingerprint !== a.p_approval_fingerprint) return err("The campaign hasn't been approved as it is now");
        if ((state as { blockBegin?: boolean }).blockBegin) {
          Object.assign(r, { approved_at: null, approval_fingerprint: null });
          return { data: { status: "blocked", reason: "audience_changed", eligible_now: 2, approved: 3, blocked_by_protections: 1 }, error: null };
        }
        Object.assign(r, { send_status: "sending", send_requested_at: "2026-12-10T12:10:00Z" });
        return { data: { status: "sending" }, error: null };
      case "nrr_finish_campaign_send":
        if (r.send_status !== "sending") return err("No send in progress for this campaign");
        Object.assign(r, { send_status: a.p_outcome, sent_at: a.p_outcome === "sent" ? "2026-12-10T12:10:02Z" : null, brevo_campaign_status: a.p_outcome === "sent" ? "in_process" : r.brevo_campaign_status,
          brevo_error: a.p_outcome === "sent" ? null : a.p_error, ...(a.p_outcome === "failed" ? { approved_at: null, approval_fingerprint: null } : {}) });
        return { data: { status: a.p_outcome }, error: null };
      case "nrr_record_campaign_brevo_check": {
        let send = r.send_status;
        if (send === "uncertain") send = ["queued", "in_process", "sent"].includes(String(a.p_brevo_status)) ? "sent" : a.p_brevo_status === "draft" ? "failed" : send;
        Object.assign(r, { brevo_campaign_status: a.p_brevo_status, brevo_stats: a.p_stats ?? r.brevo_stats, brevo_error: a.p_error, send_status: send,
          sent_at: send === "sent" ? (r.sent_at ?? a.p_sent_at ?? "2026-12-10T12:10:02Z") : null,
          brevo_verified_at: a.p_verified ? (r.brevo_verified_at ?? "x") : null, ...(a.p_verified ? {} : { approved_at: null, approval_fingerprint: null }) });
        return { data: { send_status: send }, error: null };
      }
    }
    return err(`unknown rpc ${fn}`, "42883");
  });
  const db = {
    rpc,
    from(table: string) {
      const q: { eqs: [string, unknown][]; patch: Row | null } = { eqs: [], patch: null };
      const result = () => {
        if (table === "nrr_reply_mailboxes") return { data: state.mailboxes, error: null };
        if (q.patch) { Object.assign(r, q.patch); return { data: [{ id: r.id }], error: null }; }
        const found = q.eqs.every(([k, v]) => r[k] === v);
        return { data: found ? { ...r, nrr_clients: state.client } : null, error: null };
      };
      const b = {
        select: () => b, update: (p: Row) => { q.patch = p; return b; }, eq: (k: string, v: unknown) => { q.eqs.push([k, v]); return b; },
        maybeSingle: async () => result(), then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej),
      };
      return b;
    },
  };
  return { db, state };
}

// ---------------------------------------------------------------- fake Make + Brevo
function fakeServices(opts: { listEmails?: string[]; make?: unknown; makeStatus?: number; senders?: Row[]; campaignOverride?: Row; listSubscribers?: number; sendStatus?: number; sendThrows?: boolean } = {}) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  let brevoCampaign: Row | null = null;
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method: init?.method ?? "GET", body });
    if (url.startsWith(MAKE_URL)) {
      const make = opts.make ?? { ok: true, campaign_id: 5, campaign_status: "draft", brevo_list_id: body.brevo_list_id, test_mode: false, sent: false, scheduled: false };
      brevoCampaign = { id: 5, name: body.campaign_name, subject: body.subject_line, status: "draft", htmlContent: '<p>Hi</p><a href="{{ unsubscribe }}">Unsubscribe</a>', sender: { name: "Example Plumbing", email: body.sender_email },
        replyTo: body.reply_to, recipients: { lists: [body.brevo_list_id], exclusionLists: [] }, ...opts.campaignOverride };
      return new Response(JSON.stringify(make), { status: opts.makeStatus ?? 200 });
    }
    if (url.endsWith("/senders")) return Response.json({ senders: opts.senders ?? [{ id: 1, name: "Example Plumbing", email: "hello@exampleplumbing.test", active: true }] });
    if (url.includes("/emailCampaigns/") && url.endsWith("/sendNow")) {
      if (opts.sendThrows) throw new TypeError("network down");
      const s = opts.sendStatus ?? 204;
      if (s === 204 && brevoCampaign) brevoCampaign.status = "in_process";
      return new Response(s === 204 ? null : JSON.stringify({ message: "Campaign is not ready to be sent" }), { status: s });
    }
    if (url.includes("/emailCampaigns/")) return brevoCampaign ? Response.json({ ...brevoCampaign, statistics: { globalStats: { sent: 3, delivered: 3, uniqueViews: 1 } } }) : new Response("{}", { status: 404 });
    if (/\/contacts\/lists\/\d+\/contacts/.test(url)) {
      const emails = opts.listEmails ?? ["ann@customer.test", "bob@customer.test", "cat@customer.test"];
      return Response.json({ count: emails.length, contacts: emails.map((email) => ({ email, emailBlacklisted: false })) });
    }
    if (url.includes("/contacts/lists/")) return Response.json({ id: LIST, name: "NRR list", totalSubscribers: opts.listSubscribers ?? 3, totalBlacklisted: 0 });
    return new Response("not found", { status: 404 });
  });
  return { fetchImpl, calls, setBrevo: (p: Row) => { brevoCampaign = { ...(brevoCampaign ?? {}), ...p }; } };
}

const deps = (svc: ReturnType<typeof fakeServices>, env: Record<string, string> = ENV) => ({ env, fetchImpl: svc.fetchImpl as unknown as typeof fetch, timeoutMs: 1000 });
async function view(db: unknown, env = ENV): Promise<DeliveryView> {
  const ctx = await loadDeliveryContext(db, CAMPAIGN, env);
  return buildDeliveryView(ctx!, { canManage: true });
}
const sends = (svc: ReturnType<typeof fakeServices>) => svc.calls.filter((c) => c.url.endsWith("/sendNow"));

beforeEach(() => vi.spyOn(console, "info").mockImplementation(() => undefined));

// ---------------------------------------------------------------- pure rules
describe("reply routing, fingerprints and contracts", () => {
  it("builds the tagged Reply-To from the client's registered mailbox and the campaign reference only", () => {
    expect(replyToFor([{ reply_address: "replies@exampleplumbing.test", route_token: TOKEN, status: "active" }], REF, ENV.NRR_REPLY_CAPTURE_ADDRESS))
      .toEqual({ ok: true, replyTo: REPLY_TO, direct: false });
    // The client's mailbox is the watched capture inbox itself (e.g. Nexai Digital's own info@): carry the route token too.
    expect(replyToFor([{ reply_address: "info@nexai-digital.test", route_token: TOKEN, status: "active" }], REF, ENV.NRR_REPLY_CAPTURE_ADDRESS))
      .toEqual({ ok: true, replyTo: `info+${TOKEN}-nrr-${REF}@nexai-digital.test`, direct: true });
    expect(replyToFor([], REF, ENV.NRR_REPLY_CAPTURE_ADDRESS)).toMatchObject({ ok: false });
    expect(replyToFor([{ reply_address: "a@x.test", route_token: TOKEN, status: "paused" }], REF, undefined)).toMatchObject({ ok: false });
    expect(replyToFor([{ reply_address: "a@x.test", route_token: TOKEN, status: "active" }, { reply_address: "b@x.test", route_token: TOKEN, status: "active" }], REF, undefined)).toMatchObject({ ok: false });
    expect(replyToFor([{ reply_address: "a@x.test", route_token: TOKEN, status: "active" }], null, undefined)).toMatchObject({ ok: false });
  });
  it("audience fingerprint: order and case don't matter; any change of person does", () => {
    const a = audienceFingerprint(RECIPIENTS);
    expect(audienceFingerprint([...RECIPIENTS].reverse().map((r) => ({ ...r, email: r.email.toUpperCase() })))).toBe(a);
    expect(audienceFingerprint(RECIPIENTS.slice(0, 2))).not.toBe(a);
    expect(audienceFingerprint([...RECIPIENTS.slice(0, 2), { email: "dan@customer.test" }])).not.toBe(a);
  });
  it("the live NRR 03 body has exactly the live route's fields and flags", () => {
    const body = buildNrr03LiveDraftBody({ businessName: "Example Plumbing", campaignName: "Winter", subject: "S", emailBody: "B", targetSegment: "T", senderEmail: "hello@x.test", replyTo: REPLY_TO, brevoListId: 41 });
    expect(Object.keys(body).sort()).toEqual(["brevo_list_id", "business_name", "campaign_name", "contacts_reviewed", "draft_only", "email_body", "human_approved", "human_draft_approved",
      "marketing_eligibility_verified", "reply_to", "sender_email", "subject_line", "suppression_verified", "target_segment", "test_mode"]);
    expect(body).toMatchObject({ test_mode: false, draft_only: true, human_approved: true, human_draft_approved: true, contacts_reviewed: true, suppression_verified: true, marketing_eligibility_verified: true, brevo_list_id: 41 });
  });
  it("trusts a live draft answer only when it is a draft on the right list, not sent, not test mode", () => {
    expect(classifyLiveDraftBody(JSON.stringify({ campaign_id: 5, campaign_status: "draft" }), { brevoListId: 41 })).toMatchObject({ ok: true, value: { kind: "created", draft: { campaign_id: "5" } } });
    expect(classifyLiveDraftBody(JSON.stringify({ campaign_id: "5", status: "Draft", brevo_list_id: 41 }), { brevoListId: 41 })).toMatchObject({ value: { kind: "created" } });
    expect(classifyLiveDraftBody(JSON.stringify({ campaign_id: 5, campaign_status: "draft", brevo_list_id: 9 }), { brevoListId: 41 })).toMatchObject({ value: { kind: "uncertain", critical: true } });
    expect(classifyLiveDraftBody(JSON.stringify({ campaign_id: 5, campaign_status: "draft", sent: true }), { brevoListId: 41 })).toMatchObject({ value: { kind: "uncertain", critical: true } });
    expect(classifyLiveDraftBody(JSON.stringify({ campaign_id: 5, campaign_status: "draft", test_mode: true }), { brevoListId: 41 })).toMatchObject({ value: { kind: "uncertain" } });
    expect(classifyLiveDraftBody(JSON.stringify({ ok: false, error: "Sender not verified" }), { brevoListId: 41 })).toMatchObject({ value: { kind: "not_created" } });
    expect(classifyLiveDraftBody("", { brevoListId: 41 })).toMatchObject({ ok: false });
  });
  it("compares Brevo's draft with what was reviewed", () => {
    const b = parseBrevoCampaign({ id: 5, name: "n", subject: "S", status: "draft", htmlContent: '<a href="{{unsubscribe}}">Unsubscribe</a>', sender: { email: "hello@x.test" }, replyTo: REPLY_TO, recipients: { lists: [41] } })!;
    expect(brevoDraftProblems(b, { listId: 41, senderEmail: "hello@x.test", replyTo: REPLY_TO, subject: "S" })).toEqual([]);
    const noLink = parseBrevoCampaign({ id: 5, name: "n", subject: "S", status: "draft", htmlContent: "<p>No link</p>", sender: { email: "hello@x.test" }, replyTo: REPLY_TO, recipients: { lists: [41] } })!;
    expect(brevoDraftProblems(noLink, { listId: 41, senderEmail: "hello@x.test", replyTo: REPLY_TO, subject: "S" })).toEqual([expect.stringMatching(/no unsubscribe link/)]);
    const noHtml = parseBrevoCampaign({ id: 5, name: "n", subject: "S", status: "draft", sender: { email: "hello@x.test" }, replyTo: REPLY_TO, recipients: { lists: [41] } })!;
    expect(brevoDraftProblems(noHtml, { listId: 41, senderEmail: "hello@x.test", replyTo: REPLY_TO, subject: "S" })).toEqual([expect.stringMatching(/couldn't be confirmed/)]);
    expect(brevoDraftProblems({ ...b, listIds: [41, 9] }, { listId: 41, senderEmail: "hello@x.test", replyTo: REPLY_TO, subject: "S" })[0]).toMatch(/not only list 41/);
    expect(brevoDraftProblems({ ...b, status: "sent" }, { listId: 41, senderEmail: "hello@x.test", replyTo: REPLY_TO, subject: "S" })[0]).toMatch(/not draft/);
  });
});

// ---------------------------------------------------------------- live draft
describe("create the live Brevo draft", () => {
  it("valid campaign: one NRR 03 call with the right list, sender and Reply-To; verified in Brevo; recorded; nothing sent", async () => {
    const { db, state } = fakeDb();
    const svc = fakeServices();
    const r = await createLiveDraft(db, CAMPAIGN, { acknowledgeExisting: false }, deps(svc));
    expect(r).toMatchObject({ ok: true, outcome: "created", brevoCampaignId: "5", verified: true });
    const make = svc.calls.filter((c) => c.url.startsWith(MAKE_URL));
    expect(make).toHaveLength(1);
    expect(make[0].body).toMatchObject({ business_name: "Example Plumbing", brevo_list_id: LIST, sender_email: "hello@exampleplumbing.test", reply_to: REPLY_TO, test_mode: false, draft_only: true });
    expect(sends(svc)).toHaveLength(0);
    expect(state.row).toMatchObject({ live_draft: true, brevo_campaign_id: "5", brevo_list_id: LIST, recipient_count: 3, reply_to: REPLY_TO, send_status: null });
    const v = await view(db);
    expect(v.steps.find((s) => s.key === "approval")?.state).toBe("current");
    expect(v.approvalFingerprint).toMatch(/^[0-9a-f]{64}$/);
  });
  it("ineligible or suppressed recipients: today's eligible audience differs from the synced list -> refused before NRR 03", async () => {
    const { db } = fakeDb({ exportRows: RECIPIENTS.slice(0, 2) }); // one became suppressed/ineligible since the sync
    const svc = fakeServices();
    const r = await createLiveDraft(db, CAMPAIGN, { acknowledgeExisting: false }, deps(svc));
    expect(r).toMatchObject({ ok: false, code: "audience_changed" });
    expect(svc.calls).toHaveLength(0);
  });
  it("older syncs without a fingerprint must be synced again", async () => {
    const old = fakeDb({ row: { audience: { brevo_sync: { list_id: LIST, list_name: "x", recipients: 3, synced_at: "2026-12-01T00:00:00Z" } } } });
    const svc = fakeServices();
    expect(await createLiveDraft(old.db, CAMPAIGN, { acknowledgeExisting: false }, deps(svc))).toMatchObject({ ok: false, code: "audience_changed" });
    expect(svc.calls).toHaveLength(0);
  });
  it("unverified sender: refused before anything is created", async () => {
    const svc = fakeServices({ senders: [{ id: 1, name: "Example Plumbing", email: "hello@exampleplumbing.test", active: false }] });
    expect(await createLiveDraft(fakeDb().db, CAMPAIGN, { acknowledgeExisting: false }, deps(svc))).toMatchObject({ ok: false, code: "sender_unverified" });
    expect(svc.calls.some((c) => c.url.startsWith(MAKE_URL))).toBe(false);
    const none = fakeServices({ senders: [] });
    expect(await createLiveDraft(fakeDb().db, CAMPAIGN, { acknowledgeExisting: false }, deps(none))).toMatchObject({ ok: false, code: "sender_unverified" });
    expect(await createLiveDraft(fakeDb({ client: { sender_email: null, sender_name: null } }).db, CAMPAIGN, { acknowledgeExisting: false }, deps(fakeServices()))).toMatchObject({ ok: false, code: "no_sender" });
  });
  it("missing reply routing: no registered mailbox (or two) -> refused", async () => {
    for (const mailboxes of [[], [{ reply_address: "a@x.test", route_token: TOKEN, status: "active" }, { reply_address: "b@x.test", route_token: TOKEN, status: "active" }]]) {
      const svc = fakeServices();
      expect(await createLiveDraft(fakeDb({ mailboxes }).db, CAMPAIGN, { acknowledgeExisting: false }, deps(svc))).toMatchObject({ ok: false, code: "reply_routing" });
      expect(svc.calls).toHaveLength(0);
    }
  });
  it("wrong-client / wrong Brevo list in NRR 03's answer: not recorded, flagged as critical", async () => {
    const { db, state } = fakeDb();
    const svc = fakeServices({ make: { campaign_id: 6, campaign_status: "draft", brevo_list_id: 999 } });
    const r = await createLiveDraft(db, CAMPAIGN, { acknowledgeExisting: false }, deps(svc));
    expect(r).toMatchObject({ ok: false, code: "critical", draftMayExist: true });
    expect(state.row.live_draft).toBe(false);
    expect(state.rpcCalls).not.toContain("nrr_record_live_brevo_draft");
  });
  it("Brevo draft that doesn't match (e.g. another list attached) is recorded unverified and can't be approved", async () => {
    const { db } = fakeDb();
    const svc = fakeServices({ campaignOverride: { recipients: { lists: [LIST, 99] } } });
    const r = await createLiveDraft(db, CAMPAIGN, { acknowledgeExisting: false }, deps(svc));
    expect(r).toMatchObject({ ok: true, verified: false });
    expect((r as { problems: string[] }).problems.join()).toMatch(/not only list 41/);
    const v = await view(db);
    expect(v.approvalFingerprint).toBeNull();
    expect(await approveSend(db, CAMPAIGN, "a".repeat(64), ENV)).toMatchObject({ ok: false, code: "not_ready" });
  });
  it("needs a segment, valid content, and confirmation before replacing an existing draft", async () => {
    expect(await createLiveDraft(fakeDb({ row: { segment_id: null } }).db, CAMPAIGN, { acknowledgeExisting: false }, deps(fakeServices()))).toMatchObject({ code: "no_segment" });
    expect(await createLiveDraft(fakeDb({ row: { email_body: "Call 07700 900123" } }).db, CAMPAIGN, { acknowledgeExisting: false }, deps(fakeServices()))).toMatchObject({ code: "content" });
    expect(await createLiveDraft(fakeDb({ row: { brevo_campaign_id: "4", brevo_campaign_status: "draft", brevo_created_at: "x" } }).db, CAMPAIGN, { acknowledgeExisting: false }, deps(fakeServices()))).toMatchObject({ code: "already_created" });
  });
  it("NRR 03 timeout: outcome uncertain, recorded as an attempt, never retried", async () => {
    const { db, state } = fakeDb();
    const svc = fakeServices({ makeStatus: 500 });
    const r = await createLiveDraft(db, CAMPAIGN, { acknowledgeExisting: false }, deps(svc));
    expect(r).toMatchObject({ ok: false, draftMayExist: true });
    expect(svc.calls.filter((c) => c.url.startsWith(MAKE_URL))).toHaveLength(1);
    expect(state.row.brevo_attempt).toMatchObject({ state: "uncertain", live: true });
  });
});

// ---------------------------------------------------------------- approval + send
async function readyToSend(over: Parameters<typeof fakeServices>[0] = {}) {
  const f = fakeDb();
  const svc = fakeServices(over);
  await createLiveDraft(f.db, CAMPAIGN, { acknowledgeExisting: false }, deps(svc));
  const fp = (await view(f.db)).approvalFingerprint!;
  return { ...f, svc, fp };
}

describe("final approval and sending", () => {
  it("missing approval: sending is refused and Brevo is never asked to send", async () => {
    const { db, svc, fp } = await readyToSend();
    expect(await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc))).toMatchObject({ ok: false, code: "not_approved" });
    expect(sends(svc)).toHaveLength(0);
  });
  it("sending is off unless NRR_CAMPAIGN_SENDING_ENABLED=true (nothing read, nothing called)", async () => {
    const { db, svc, fp, state } = await readyToSend();
    await approveSend(db, CAMPAIGN, fp, ENV);
    const before = svc.calls.length;
    for (const env of [{ ...ENV, NRR_CAMPAIGN_SENDING_ENABLED: "" }, { ...ENV, NRR_CAMPAIGN_SENDING_ENABLED: "TRUE" }]) {
      expect(await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc, env))).toMatchObject({ ok: false, code: "sending_disabled" });
    }
    expect(svc.calls.length).toBe(before);
    expect(state.row.send_status).toBeNull();
  });
  it("end to end: draft -> approve -> send -> sent, with recipient count, timestamps and Brevo results", async () => {
    const { db, svc, fp, state } = await readyToSend();
    expect(await approveSend(db, CAMPAIGN, fp, ENV)).toEqual({ ok: true });
    expect((await view(db)).steps.find((s) => s.key === "send")?.state).toBe("current");
    expect(await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 2 }, deps(svc))).toMatchObject({ ok: false, code: "not_confirmed" });
    const r = await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc));
    expect(r).toEqual({ ok: true, outcome: "sent", brevoCampaignId: "5", recipients: 3 });
    expect(sends(svc)).toHaveLength(1);
    expect(state.row).toMatchObject({ send_status: "sent", brevo_campaign_status: "in_process" });
    expect(state.row.sent_at).toBeTruthy();
    expect(state.rpcCalls.filter((f) => f.startsWith("nrr_") && /send|approve|draft/.test(f))).toEqual(["nrr_record_live_brevo_draft", "nrr_approve_campaign_send", "nrr_begin_campaign_send", "nrr_finish_campaign_send"]);
    svc.setBrevo({ status: "sent", sentDate: "2026-12-10T12:11:00Z" });
    expect(await refreshStatus(db, CAMPAIGN, deps(svc))).toMatchObject({ ok: true, brevoStatus: "sent", sendStatus: "sent" });
    const v = await view(db);
    expect(v.send).toMatchObject({ status: "sent" });
    expect(v.stats).toMatchObject({ sent: 3, delivered: 3 });
    expect(v.steps.find((s) => s.key === "results")?.state).toBe("current");
  });
  it("duplicate send attempts: the second is refused, Brevo sendNow is called once", async () => {
    const { db, svc, fp } = await readyToSend();
    await approveSend(db, CAMPAIGN, fp, ENV);
    const [a, b] = await Promise.all([
      sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc)),
      sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc)),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect([a, b].find((x) => !x.ok)).toMatchObject({ code: "duplicate" });
    expect(await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc))).toMatchObject({ ok: false, code: "duplicate" });
    expect(sends(svc)).toHaveLength(1);
  });
  it("the Brevo list must hold exactly the checked recipients: an extra or missing contact blocks the send", async () => {
    for (const listEmails of [["ann@customer.test", "bob@customer.test", "cat@customer.test", "stranger@customer.test"], ["ann@customer.test", "bob@customer.test"],
      ["ann@customer.test", "bob@customer.test", "dan@customer.test"]]) {
      const { db, svc, fp, state } = await readyToSend({ listEmails });
      await approveSend(db, CAMPAIGN, fp, ENV);
      const r = await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc));
      expect(r).toMatchObject({ ok: false, code: "provider_list_mismatch" });
      expect(sends(svc)).toHaveLength(0);
      expect(state.rpcCalls).not.toContain("nrr_begin_campaign_send");
      expect(state.row.approved_at).toBeNull();
    }
  });
  it("Brevo list addresses are compared case-insensitively", async () => {
    const { db, svc, fp } = await readyToSend({ listEmails: ["ANN@customer.test", "Bob@Customer.test", "cat@customer.test"] });
    await approveSend(db, CAMPAIGN, fp, ENV);
    expect(await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc))).toMatchObject({ ok: true });
  });
  it("a contact protection changed since approval: the database claim blocks, nothing is sent, the list is never shrunk", async () => {
    const { db, svc, fp, state } = await readyToSend();
    await approveSend(db, CAMPAIGN, fp, ENV);
    (state as { blockBegin?: boolean }).blockBegin = true;
    const r = await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc));
    expect(r).toMatchObject({ ok: false, code: "audience_changed" });
    expect(sends(svc)).toHaveLength(0);
    expect(state.rpcCalls).not.toContain("nrr_finish_campaign_send");
    expect(state.row.approved_at).toBeNull();
  });
  it("Brevo refuses the send (4xx): recorded as failed, nothing sent, approval withdrawn", async () => {
    const { db, svc, fp, state } = await readyToSend({ sendStatus: 400 });
    await approveSend(db, CAMPAIGN, fp, ENV);
    expect(await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc))).toMatchObject({ ok: false, code: "brevo_refused", outcome: "failed" });
    expect(state.row).toMatchObject({ send_status: "failed", approved_at: null, sent_at: null });
    expect(state.row.brevo_error).toMatchObject({ code: "rejected", status: 400 });
    expect(await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc))).toMatchObject({ code: "not_approved" });
  });
  it("Brevo unreachable during send: uncertain, blocked until Brevo is checked, then resolved from Brevo's status", async () => {
    const { db, svc, fp, state } = await readyToSend({ sendThrows: true });
    await approveSend(db, CAMPAIGN, fp, ENV);
    expect(await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc))).toMatchObject({ ok: false, outcome: "uncertain" });
    expect(state.row.send_status).toBe("uncertain");
    expect(await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc))).toMatchObject({ code: "duplicate" });
    expect(await refreshStatus(db, CAMPAIGN, deps(svc))).toMatchObject({ ok: true, brevoStatus: "draft", sendStatus: "failed" });
  });
  it("a draft changed in Brevo after approval is not sent; the approval is withdrawn", async () => {
    const { db, svc, fp, state } = await readyToSend();
    await approveSend(db, CAMPAIGN, fp, ENV);
    svc.setBrevo({ recipients: { lists: [LIST, 77] } });
    expect(await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc))).toMatchObject({ ok: false, code: "brevo_mismatch" });
    expect(sends(svc)).toHaveLength(0);
    expect(state.row.approved_at).toBeNull();
  });
  it("content edited after approval: the approval no longer matches and nothing is sent", async () => {
    const { db, svc, fp, state } = await readyToSend();
    await approveSend(db, CAMPAIGN, fp, ENV);
    state.row.email_body = "Changed body";
    expect(await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc))).toMatchObject({ ok: false, code: "not_ready" });
    expect(sends(svc)).toHaveLength(0);
  });
  it("audience changed after approval (someone suppressed): refused", async () => {
    const g = await readyToSend();
    await approveSend(g.db, CAMPAIGN, g.fp, ENV);
    g.state.exportRows = RECIPIENTS.slice(1);
    expect(await sendApproved(g.db, CAMPAIGN, { fingerprint: g.fp, confirmRecipients: 3 }, deps(g.svc))).toMatchObject({ ok: false, code: "not_ready" });
    expect(sends(g.svc)).toHaveLength(0);
  });
  it("Brevo list holding more people than were reviewed: refused", async () => {
    const { db, svc, fp } = await readyToSend({ listSubscribers: 4 });
    await approveSend(db, CAMPAIGN, fp, ENV).catch(() => undefined);
    const r = await sendApproved(db, CAMPAIGN, { fingerprint: fp, confirmRecipients: 3 }, deps(svc));
    expect(r.ok).toBe(false);
    expect(sends(svc)).toHaveLength(0);
  });
  it("without BREVO_API_KEY nothing is sent and a draft can't be verified", async () => {
    const { BREVO_API_KEY: _k, ...noKey } = ENV;
    void _k;
    const f = fakeDb();
    const svc = fakeServices();
    const r = await createLiveDraft(f.db, CAMPAIGN, { acknowledgeExisting: false }, deps(svc, noKey));
    expect(r).toMatchObject({ ok: true, verified: false });
    expect(svc.calls.every((c) => c.url.startsWith(MAKE_URL))).toBe(true);
    expect(await sendApproved(f.db, CAMPAIGN, { fingerprint: "a".repeat(64), confirmRecipients: 3 }, deps(svc, noKey))).toMatchObject({ code: "brevo_not_configured" });
  });
});

// ---------------------------------------------------------------- routes: auth, roles, confirmations
describe("routes: authentication, permissions and confirmations", () => {
  const req = (path: string, body: unknown) => new Request(`https://app.test${path}`, { method: "POST", headers: { "content-type": "application/json", origin: "https://app.test" }, body: JSON.stringify(body) });
  const auth = (role: string, db: unknown) => async () => ({ ok: true as const, ctx: { userId: "u", role: role as never, db } });
  const guard = { acquire: () => ({ allowed: true as const, release: () => undefined }) } as never;
  const draftBody = { campaign_id: CAMPAIGN, confirmation: "create-live-brevo-draft", confirmations: { content_reviewed: true, audience_reviewed: true, sender_confirmed: true } };

  it("operators and unauthenticated users can't create live drafts or send", async () => {
    const { db } = fakeDb();
    const svc = fakeServices();
    for (const a of [auth("operator", db), async () => ({ ok: false as const, reason: "unauthenticated" as const })]) {
      expect((await handleLiveDraftRequest(req("/api/campaigns/live-draft", draftBody), { auth: a, guard, ...deps(svc) })).status).toBeGreaterThanOrEqual(401);
      expect((await handleSendRequest(req("/api/campaigns/send", { campaign_id: CAMPAIGN, confirmation: "send-approved-campaign", approval_fingerprint: "a".repeat(64), confirm_recipients: 3 }), { auth: a, guard, ...deps(svc) })).status).toBeGreaterThanOrEqual(401);
    }
    expect(svc.calls).toHaveLength(0);
  });
  it("every review confirmation is required for a live draft", async () => {
    const { db } = fakeDb();
    const svc = fakeServices();
    const res = await handleLiveDraftRequest(req("/api/campaigns/live-draft", { ...draftBody, confirmations: { content_reviewed: true, audience_reviewed: false, sender_confirmed: true } }), { auth: auth("owner", db), guard, ...deps(svc) });
    expect(res.status).toBe(400);
    expect(svc.calls).toHaveLength(0);
    const ok = await handleLiveDraftRequest(req("/api/campaigns/live-draft", draftBody), { auth: auth("owner", db), guard, ...deps(svc) });
    expect(await ok.json()).toMatchObject({ ok: true, outcome: "created" });
  });
  it("send needs the send confirmation and a well-formed approval", async () => {
    const { db } = fakeDb();
    const svc = fakeServices();
    for (const body of [{ campaign_id: CAMPAIGN, approval_fingerprint: "a".repeat(64), confirm_recipients: 3 }, { campaign_id: CAMPAIGN, confirmation: "send-approved-campaign", approval_fingerprint: "nope", confirm_recipients: 3 }]) {
      expect((await handleSendRequest(req("/api/campaigns/send", body), { auth: auth("owner", db), guard, ...deps(svc) })).status).toBe(400);
    }
    expect(svc.calls).toHaveLength(0);
  });
});

describe("approval fingerprint", () => {
  it("covers every fact the owner approves", () => {
    const f = { campaignId: CAMPAIGN, brevoCampaignId: "5", listId: 41, recipients: 3, audienceSha256: "a".repeat(64), senderEmail: "s@x.test", senderName: "S", replyTo: REPLY_TO, contentFingerprint: "c", subject: "S" };
    const base = approvalFingerprint(f);
    for (const k of Object.keys(f) as (keyof typeof f)[]) {
      const changed = { ...f, [k]: typeof f[k] === "number" ? (f[k] as number) + 1 : `${f[k]}x` };
      expect(approvalFingerprint(changed)).not.toBe(base);
    }
  });
});
