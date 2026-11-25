#!/usr/bin/env node
/**
 * Milestone 2B live security test against the REAL Supabase project using
 * only the public URL + publishable key (what an attacker could see).
 * Requires the fixtures created by the E2E run: NRR_TEST_USERS_FILE with
 * "clients": {"A","B"}; client A must contain ava.lee@shop.example.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const users = JSON.parse(readFileSync(process.env.NRR_TEST_USERS_FILE, "utf8"));
const { A, B } = users.clients;
const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok: Boolean(ok), detail });
const client = () => createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
async function as(role) {
  const c = client();
  const { error } = await c.auth.signInWithPassword({ email: users[role].email, password: users[role].password });
  if (error) throw new Error(`sign-in ${role}: ${error.message}`);
  return c;
}
const KNOWN = "ava.lee@shop.example";

// Anonymous
const anon = client();
for (const t of ["nrr_contacts", "nrr_contact_imports", "nrr_contact_suppressions", "nrr_segments", "nrr_contact_events"]) {
  const { data, error } = await anon.from(t).select("*").limit(1);
  check(`anon cannot read ${t}`, error && !data, error?.code);
}
for (const [fn, args] of [
  ["nrr_list_contacts", { p_client_id: A }], ["nrr_contact_stats", { p_client_id: A }], ["nrr_contact_analysis", { p_client_id: A }],
  ["nrr_match_contacts", { p_client_id: A, p_emails: [KNOWN] }], ["nrr_segment_preview", { p_client_id: A }],
]) {
  const { error } = await anon.rpc(fn, args);
  check(`anon cannot call ${fn}`, error, error?.code);
}

// Outsider (Supabase account, not staff)
const out = await as("outsider");
{
  const { data } = await out.from("nrr_contacts").select("id");
  check("outsider sees no contacts", data?.length === 0, data?.length);
  const { data: m } = await out.rpc("nrr_match_contacts", { p_client_id: A, p_emails: [KNOWN] });
  check("outsider cannot probe whether an email exists", (m ?? []).length === 0);
  const { data: st } = await out.rpc("nrr_contact_stats", { p_client_id: A });
  check("outsider gets zero stats", st?.total === 0, JSON.stringify(st));
}

// Operator B (assigned to client B only)
const opB = await as("op-b");
{
  const { data: list } = await opB.rpc("nrr_list_contacts", { p_client_id: A });
  check("operator B lists nothing from client A", (list ?? []).length === 0, list?.length);
  const { data: m } = await opB.rpc("nrr_match_contacts", { p_client_id: A, p_emails: [KNOWN] });
  check("operator B cannot learn whether an email exists in client A", (m ?? []).length === 0);
  const { data: an } = await opB.rpc("nrr_contact_analysis", { p_client_id: A });
  check("operator B gets no analysis for client A", an?.total === 0, JSON.stringify(an));
  const { data: ev } = await opB.from("nrr_contact_events").select("client_id").eq("client_id", A).limit(1);
  check("operator B reads no client A history", (ev ?? []).length === 0);
  const { data: imps } = await opB.from("nrr_contact_imports").select("id").eq("client_id", A);
  check("operator B sees no client A imports", (imps ?? []).length === 0);
  const { error: ins } = await opB.from("nrr_contacts").insert({ client_id: A, email: "planted@evil.test" });
  check("operator B cannot plant a contact in client A", ins, ins?.code);
  const { error: sup } = await opB.from("nrr_contact_suppressions").insert({ client_id: A, email: KNOWN, reason: "manual" });
  check("operator B cannot suppress client A contacts", sup, sup?.code);
  const { error: seg } = await opB.from("nrr_segments").insert({ client_id: A, name: "Injected", filters: {} });
  check("operator B cannot create segments for client A", seg, seg?.code);
  const { error: imp } = await opB.from("nrr_contact_imports").insert({ client_id: A, file_name: "x.csv", file_size_bytes: 1, file_sha256: "a".repeat(64) });
  check("operator B cannot start an import for client A", imp, imp?.code);
  // Own client: allowed, but rules still apply
  const { data: own } = await opB.from("nrr_contacts").select("id, email").eq("client_id", B).limit(1).single();
  const { error: move } = await opB.from("nrr_contacts").update({ client_id: A }).eq("id", own.id);
  check("a contact cannot be moved to another client", move, move?.message);
  const { error: email } = await opB.from("nrr_contacts").update({ email: "changed@example.test" }).eq("id", own.id);
  check("a contact's email cannot be changed", email, email?.message);
  const { error: ver } = await opB.from("nrr_contacts").update({ eligibility_status: "verified_eligible", permission_basis: "consent", consent_date: "2023-01-01", consent_source: "Form" }).eq("id", own.id);
  check("operators cannot verify eligibility", ver, ver?.message);
  const { error: del } = await opB.from("nrr_contacts").delete().eq("id", own.id);
  check("contacts cannot be deleted via the API", del, del?.code);
  const { error: forged } = await opB.from("nrr_contact_events").insert({ client_id: B, contact_id: own.id, event_type: "suppression_lifted", summary: "forged", source: "system" });
  check("system history events cannot be forged", forged, forged?.code);
}

// Viewer (view access to A)
const viewer = await as("viewer");
{
  const { data } = await viewer.rpc("nrr_contact_stats", { p_client_id: A });
  check("viewer sees client A stats", data?.total > 0, data?.total);
  const { data: upd } = await viewer.from("nrr_contacts").update({ notes: "viewer" }).eq("client_id", A).select("id");
  check("viewer cannot edit contacts", (upd ?? []).length === 0);
  const { data: m } = await viewer.rpc("nrr_match_contacts", { p_client_id: A, p_emails: [KNOWN] });
  check("duplicate check works for permitted staff", (m ?? []).length === 1);
}

// Owner: suppression can't be removed by re-import or edit
const owner = await as("owner");
{
  const { data: s } = await owner.from("nrr_contact_suppressions").select("id").eq("client_id", A).is("lifted_at", null).limit(1).single();
  const { error: edit } = await owner.from("nrr_contact_suppressions").update({ reason: "other" }).eq("id", s.id);
  check("suppressions cannot be edited", edit, edit?.message);
  const { error: del } = await owner.from("nrr_contact_suppressions").delete().eq("id", s.id);
  check("suppressions cannot be deleted, even by the owner", del, del?.code);
  const { error: short } = await owner.from("nrr_contact_suppressions").update({ lift_reason: "nope" }).eq("id", s.id);
  check("lifting requires a written reason", short, short?.message);
}

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail !== "" && r.detail !== undefined ? `  (${r.detail})` : ""}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
