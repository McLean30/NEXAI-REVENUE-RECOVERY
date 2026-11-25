#!/usr/bin/env node
/**
 * Live security test against the REAL Supabase project, using only the public
 * URL + publishable key (exactly what an attacker could obtain from the browser).
 *
 * Required env: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
 * and NRR_TEST_USERS_FILE pointing at a JSON file of fictional test accounts:
 *   { "owner": {email,password}, "op-a": {...}, "op-b": {...}, "viewer": {...}, "outsider": {...} }
 *
 * Creates clients named "NRR TEST …" (cleanup is done separately by a database admin,
 * because clients cannot be deleted through the API by design).
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const users = JSON.parse(readFileSync(process.env.NRR_TEST_USERS_FILE, "utf8"));
const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok: Boolean(ok), detail });
const client = () => createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } });

async function signedIn(role) {
  const c = client();
  const { error } = await c.auth.signInWithPassword({ email: users[role].email, password: users[role].password });
  if (error) throw new Error(`sign-in failed for ${role}: ${error.message}`);
  return c;
}
const newClient = (name) => ({
  business_name: name, industry: "Retail", contact_name: "Test Contact", contact_email: "contact@nrr-test.test", commission_rate: 5,
});

// ---- anonymous ---------------------------------------------------------------
const anon = client();
for (const t of ["nrr_clients", "nrr_staff", "nrr_audit_events", "nrr_client_access"]) {
  const { data, error } = await anon.from(t).select("*").limit(1);
  check(`anon cannot read ${t}`, error && !data, error?.code);
}
{
  const { error } = await anon.from("nrr_clients").insert(newClient("NRR TEST anon"));
  check("anon cannot insert clients", error, error?.code);
}
{
  const { error } = await anon.rpc("grant_staff", { p_email: "x", p_role: "owner", p_full_name: "x" });
  check("anon cannot reach admin functions", error, error?.code);
}

// ---- wrong password ----------------------------------------------------------
{
  const { error } = await client().auth.signInWithPassword({ email: users.owner.email, password: "definitely-wrong" });
  check("wrong password rejected", error?.code === "invalid_credentials", error?.code);
}

// ---- outsider: valid Supabase account, NOT Revenue Recovery staff -----------
const outsider = await signedIn("outsider");
{
  const { data } = await outsider.from("nrr_clients").select("id");
  check("outsider sees no clients", Array.isArray(data) && data.length === 0, `rows=${data?.length}`);
  const { data: staff } = await outsider.from("nrr_staff").select("user_id");
  check("outsider has no staff row", Array.isArray(staff) && staff.length === 0);
  const { error } = await outsider.from("nrr_clients").insert(newClient("NRR TEST outsider"));
  check("outsider cannot create clients", error, error?.code);
  const { error: grantError } = await outsider.from("nrr_client_access").insert({ client_id: "00000000-0000-0000-0000-000000000000", user_id: users.outsider.id, access_level: "manage" });
  check("outsider cannot grant itself access", grantError, grantError?.code);
}

// ---- operators: cross-client isolation --------------------------------------
const opA = await signedIn("op-a");
const opB = await signedIn("op-b");
const idA = crypto.randomUUID();
const idB = crypto.randomUUID();
{
  const { error: eA } = await opA.from("nrr_clients").insert({ id: idA, ...newClient("NRR TEST Client of Operator A") });
  const { error: eB } = await opB.from("nrr_clients").insert({ id: idB, ...newClient("NRR TEST Client of Operator B") });
  check("operators can create clients", !eA && !eB, `${eA?.message ?? ""} ${eB?.message ?? ""}`);
}
{
  const { data } = await opA.from("nrr_clients").select("id").eq("id", idB);
  check("operator A cannot read operator B's client by id", data?.length === 0);
  const { data: all } = await opA.from("nrr_clients").select("id");
  check("operator A's list excludes B's client", all && !all.some((r) => r.id === idB) && all.some((r) => r.id === idA));
  const { data: upd } = await opA.from("nrr_clients").update({ internal_notes: "tampered by A" }).eq("id", idB).select("id");
  check("operator A cannot update B's client", (upd ?? []).length === 0);
  const { data: arch } = await opA.from("nrr_clients").update({ status: "archived" }).eq("id", idB).select("id");
  check("operator A cannot archive B's client", (arch ?? []).length === 0);
  const { error: delErr } = await opA.from("nrr_clients").delete().eq("id", idA);
  const { data: still } = await opA.from("nrr_clients").select("id").eq("id", idA);
  check("clients cannot be deleted via the API", delErr && still?.length === 1, delErr?.code);
  const { data: aud } = await opA.from("nrr_audit_events").select("client_id");
  check("operator A cannot read B's audit events", aud && !aud.some((r) => r.client_id === idB));
  const { error: esc } = await opA.from("nrr_staff").update({ role: "owner" }).eq("user_id", users["op-a"].id);
  const { data: me } = await opA.from("nrr_staff").select("role").eq("user_id", users["op-a"].id).single();
  check("operator cannot escalate own role", me?.role === "operator", esc?.code);
  const { error: spoof } = await opA.from("nrr_clients").insert({ ...newClient("NRR TEST spoofed creator"), created_by: users["op-b"].id });
  const { data: spoofed } = await opA.from("nrr_clients").select("created_by").eq("business_name", "NRR TEST spoofed creator");
  check("created_by cannot be spoofed", spoof || spoofed?.every((r) => r.created_by === users["op-a"].id), spoof?.code);
}

// ---- viewer: read-only, no assignments --------------------------------------
const viewer = await signedIn("viewer");
{
  const { data } = await viewer.from("nrr_clients").select("id");
  const { data: access } = await viewer.from("nrr_client_access").select("client_id");
  const seen = (data ?? []).map((r) => r.id).sort().join(",");
  const assigned = (access ?? []).map((r) => r.client_id).sort().join(",");
  check("viewer sees exactly the clients assigned to them", seen === assigned, `rows=${data?.length}, assigned=${access?.length}`);
  const { error } = await viewer.from("nrr_clients").insert(newClient("NRR TEST viewer"));
  check("viewer cannot create clients", error, error?.code);
}

// ---- owner -------------------------------------------------------------------
const owner = await signedIn("owner");
{
  const { data } = await owner.from("nrr_clients").select("id").in("id", [idA, idB]);
  check("owner sees every client", data?.length === 2);
  const { data: b } = await owner.from("nrr_clients").select("internal_notes, status").eq("id", idB).single();
  check("B's client unchanged after A's attempts", b?.internal_notes === "" && b?.status === "prospect");
  const { data: aud } = await owner.from("nrr_audit_events").select("action, actor_name, client_id").in("client_id", [idA, idB]);
  check("audit records creator for each client", aud?.filter((r) => r.action === "client_created").length === 2 && aud.every((r) => r.actor_name?.startsWith("NRR Test")));
  const { error } = await owner.from("nrr_audit_events").delete().in("client_id", [idA, idB]);
  check("audit log cannot be deleted, even by the owner", error, error?.code);
}

// ---- sign-out invalidates the token ------------------------------------------
{
  const c = await signedIn("op-a");
  const { data: s } = await c.auth.getSession();
  const token = s.session.access_token;
  await c.auth.signOut();
  const res = await fetch(`${URL}/auth/v1/user`, { headers: { apikey: KEY, Authorization: `Bearer ${token}` } });
  check("signed-out session is rejected by the Auth server", res.status === 401 || res.status === 403, `status=${res.status}`);
}

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  (${r.detail})` : ""}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
