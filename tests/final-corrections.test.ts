/**
 * Final production corrections (January 2027): individual sender and Reply-To,
 * history-based personalisation that must use the history, the next service
 * due date, and per-client reply routing. All fictional data.
 */
import { describe, expect, it } from "vitest";
import { replyRouting } from "@/lib/campaigns/delivery";
import { individualFingerprint, individualIdentity, renderIndividualEmail } from "@/lib/campaigns/individual-email";
import { buildNrr13Request } from "@/lib/live/nrr13";
import { dueWhen, historyUseProblem, parseContext, renderPersonalised, type VerifiedContext } from "@/lib/personalisation/render";

const CA = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";
const K1 = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const NOW = new Date("2027-01-15T12:00:00Z");
const TOKEN = "c".repeat(32);

const svc = (h: Record<string, unknown> = {}, o: Record<string, unknown> = {}) => parseContext({
  ok: true, missing: [], client_id: CA, customer_id: K1, business_name: "Example Heating", first_name: "Sarah", basis: "completed_service", source_id: "job:j1",
  history: { type: "completed_service", description: "Annual boiler service", date: "2026-01-20", source_id: "job:j1", ...h }, ...o,
}) as VerifiedContext;
const R = { expectedClientId: CA, expectedCustomerId: K1, now: NOW, kind: "campaign" as const };

describe("the customer's recorded history is used, or the message is held", () => {
  it("a history-based campaign whose text never mentions the history is refused with a reason (no silent downgrade)", () => {
    const tpl = "Hi {{first_name}},\n\nThis is a test.\n\nKind regards,\n{{business_name}}";
    expect(historyUseProblem(tpl, "completed_service")).toMatch(/completed-service history.*doesn't mention it/);
    expect(historyUseProblem(tpl, "quote")).toMatch(/quotation history/);
    expect(historyUseProblem(tpl, "first_name")).toBeNull();
    expect(renderPersonalised(tpl, svc(), R)).toMatchObject({ ok: false, problem: "history_not_used" });
    // The same text is fine when the requirement is first name only.
    const fn = parseContext({ ok: true, missing: [], client_id: CA, customer_id: K1, business_name: "Example Heating", first_name: "Sarah", basis: "first_name", source_id: `contact:${K1}` });
    expect(renderPersonalised(tpl, fn, R)).toMatchObject({ ok: true });
  });
  it("replies are exempt (a reply answers the customer; it isn't a history campaign)", () => {
    expect(renderPersonalised("Hi {{first_name}}, thanks for getting back to us.", svc(), { ...R, kind: "reply" })).toMatchObject({ ok: true });
  });
  it("the subject needn't mention the history when the body does", () => {
    const out = renderIndividualEmail({ subject: "Your service with {{business_name}}", template: "Hi {{first_name}},\n\n{{history_sentence}}.\n\nKind regards,\n{{business_name}}",
      ctx: svc(), clientId: CA, contactId: K1, now: NOW });
    expect(out).toMatchObject({ ok: true, subject: "Your service with Example Heating" });
    expect(renderIndividualEmail({ subject: "Hi", template: "Hi {{first_name}}, a test.", ctx: svc(), clientId: CA, contactId: K1, now: NOW })).toMatchObject({ ok: false });
  });
});

describe("next service due: only from recorded facts", () => {
  it("is filled from the database's next_due and worded relative to today", () => {
    const tpl = "Hi {{first_name}}, your {{previous_service}} {{next_service_when}} ({{next_service_due}}).";
    expect(renderPersonalised(tpl, svc({ next_due: "2027-01-20" }), R)).toMatchObject({ ok: true, text: "Hi Sarah, your Annual boiler service is due this month (20 January 2027)." });
    expect(renderPersonalised(tpl, svc({ next_due: "2026-11-02" }), R)).toMatchObject({ ok: true, text: expect.stringContaining("was due in November 2026") });
    expect(renderPersonalised(tpl, svc({ next_due: "2027-03-01" }), R)).toMatchObject({ ok: true, text: expect.stringContaining("is due in March (1 March 2027)") });
  });
  it("without a recorded or derivable date the customer is held, never given an invented one", () => {
    const r = renderPersonalised("Hi {{first_name}}, your {{previous_service}} {{next_service_when}}.", svc(), R);
    expect(r).toMatchObject({ ok: false, problem: "missing_fact" });
    expect(parseContext({ ok: true, missing: [], client_id: CA, customer_id: K1, business_name: "B", first_name: "S", basis: "completed_service", source_id: "x",
      history: { type: "completed_service", description: "Boiler service", date: null, source_id: "x", next_due: "not-a-date" } })?.history?.next_due).toBeNull();
  });
  it("a quotation never carries a service due date", () => {
    const q = parseContext({ ok: true, missing: [], client_id: CA, customer_id: K1, business_name: "B", first_name: "S", basis: "quote", source_id: "quotation:q",
      history: { type: "quote", description: "New boiler", date: "2026-10-01", source_id: "quotation:q", next_due: "2027-02-01" } });
    expect(q?.history?.next_due).toBeNull();
  });
  it("dueWhen handles bad input", () => {
    expect(dueWhen(null, NOW)).toBeNull();
    expect(dueWhen("2027-13-01", NOW)).toBeNull();
  });
});

describe("individual emails: sender and Reply-To from the client's registrations", () => {
  const replyOk = { ok: true as const, replyTo: `info+${TOKEN}-nrr-0123456789ab@client.test` };
  it("no registered sender or no reply mailbox: refused with both reasons", () => {
    expect(individualIdentity({ client: { sender_email: null, sender_name: null }, replyTo: { ok: false, problem: "Register this client's reply mailbox first." } }))
      .toEqual({ ok: false, problems: [expect.stringMatching(/no registered sender/), "Register this client's reply mailbox first."] });
  });
  it("resolved: lower-cased sender, the tagged Reply-To", () => {
    expect(individualIdentity({ client: { sender_email: "Info@Client.test ", sender_name: "Client Ltd" }, replyTo: replyOk }))
      .toEqual({ ok: true, identity: { senderEmail: "info@client.test", senderName: "Client Ltd", replyTo: replyOk.replyTo } });
  });
  it("the approval covers the sender and Reply-To (an older approval no longer matches)", () => {
    const base = { id: CA, subject: "s", template: "t", basis: "completed_service", senderEmail: "info@client.test", senderName: "Client", replyTo: replyOk.replyTo };
    expect(individualFingerprint(base)).toBe(individualFingerprint({ ...base, senderEmail: "INFO@client.test" }));
    expect(individualFingerprint(base)).not.toBe(individualFingerprint({ ...base, replyTo: "info@client.test" }));
    expect(individualFingerprint(base)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("reply routing for every client", () => {
  const mb = { reply_address: "Office@Client.test", route_token: TOKEN };
  it("direct mode (client mailbox is the capture inbox): token, plus the campaign reference when there is one", () => {
    expect(replyRouting(mb, "0123456789ab", "office@client.test")).toEqual({ ok: true, direct: true, clientReplyAddress: "office@client.test",
      replyTo: `office+${TOKEN}-nrr-0123456789ab@client.test`, expectedRecipients: ["office@client.test", `office+${TOKEN}-nrr-0123456789ab@client.test`] });
    expect(replyRouting(mb, null, "office@client.test")).toMatchObject({ ok: true, replyTo: `office+${TOKEN}@client.test` });
  });
  it("forwarding mode: the client's own mailbox, tagged with the campaign reference when there is one", () => {
    expect(replyRouting(mb, "0123456789ab", "replies@capture.test")).toMatchObject({ ok: true, direct: false, replyTo: "office+nrr-0123456789ab@client.test" });
    expect(replyRouting(mb, null, undefined)).toMatchObject({ ok: true, replyTo: "office@client.test", expectedRecipients: ["office@client.test"] });
  });
  it("two clients never share routing: each gets its own token", () => {
    const a = replyRouting({ reply_address: "info@a.test", route_token: "a".repeat(32) }, null, "info@a.test");
    const b = replyRouting({ reply_address: "info@b.test", route_token: "b".repeat(32) }, null, "info@a.test");
    expect(a).toMatchObject({ replyTo: `info+${"a".repeat(32)}@a.test` });
    expect(b).toMatchObject({ replyTo: "info@b.test", direct: false });
  });
  it("no mailbox, or an invalid one: refused", () => {
    expect(replyRouting(null, null, undefined)).toMatchObject({ ok: false });
    expect(replyRouting({ reply_address: "a+b@c.test", route_token: TOKEN }, null, undefined)).toMatchObject({ ok: false });
    expect(replyRouting({ reply_address: "a@c.test", route_token: "short" }, null, undefined)).toMatchObject({ ok: false });
  });
  it("NRR 13 carries the client's routing; invalid addresses are refused before Make is called", () => {
    const base = { request_id: "8b0d7a52-4c1e-4f7a-9d6e-2f3b1a0c9e11", kind: "customer_reply" as const, mailbox: "info@nexai.test", client_id: CA, client_name: "Client", conversation_id: CA,
      customer_id: null, draft_id: CA, draft_version: 1, to: "cust@example.test", subject: "Re: x", body_text: "Hello", reply_to_message_id: "AAMk", internet_message_id: null, provider_conversation_id: null };
    const ok = buildNrr13Request({ ...base, reply_to: `office+${TOKEN}@client.test`, client_reply_address: "office@client.test", expected_recipients: ["office@client.test", `Office+${TOKEN}@client.test`] });
    expect(ok).toMatchObject({ ok: true, request: { reply_to: `office+${TOKEN}@client.test`, client_reply_address: "office@client.test", expected_recipients: ["office@client.test", `office+${TOKEN}@client.test`] } });
    expect(buildNrr13Request({ ...base, expected_recipients: ["not an address"] })).toEqual({ ok: false, reason: "invalid_reply_to" });
    expect(buildNrr13Request(base)).toMatchObject({ ok: true, request: { client_reply_address: null, expected_recipients: [] } });
  });
});
