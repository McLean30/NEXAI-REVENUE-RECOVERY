import "server-only";
/**
 * Read-only connection tests. None of them sends anything or starts a
 * scenario. A configured environment variable alone never counts as
 * "connected": only a successful read does.
 */
import { listSenders } from "@/lib/brevo/api";
import { makeApiConfig } from "@/lib/integrations/make-api";
import { getVapidConfig } from "@/lib/push/config";
import { liveConfig, NRR10_SCENARIO_ID } from "./config";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export async function scenarioStatus(scenarioId: number, env: Record<string, string | undefined> = process.env, fetchImpl?: typeof fetch): Promise<{ ok: boolean; detail: string }> {
  const cfg = makeApiConfig(env);
  if (!cfg) return { ok: false, detail: "MAKE_API_ZONE / MAKE_API_TOKEN aren't configured." };
  try {
    const res = await (fetchImpl ?? fetch)(`https://${cfg.zone}/api/v2/scenarios/${scenarioId}`, { headers: { authorization: `Token ${cfg.token}`, accept: "application/json" },
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return { ok: false, detail: `Make answered HTTP ${res.status} for scenario ${scenarioId}.` };
    const b = (await res.json()) as { scenario?: { name?: unknown; isActive?: unknown; isPaused?: unknown } };
    const s = b.scenario ?? {};
    const active = s.isActive === true && s.isPaused !== true;
    return { ok: active, detail: `Scenario ${scenarioId} "${String(s.name ?? "").slice(0, 60)}" is ${active ? "active" : "not active"}.` };
  } catch {
    return { ok: false, detail: `Make couldn't be reached for scenario ${scenarioId}.` };
  }
}

export async function connectionTest(which: "supabase" | "make_nrr10" | "make_nrr13" | "make_nrr09c" | "brevo" | "web_push", db: Db): Promise<{ ok: boolean; detail: string }> {
  const cfg = liveConfig();
  switch (which) {
    case "supabase": {
      const { error } = await db.from("nrr_integration_controls").select("key").limit(1);
      return error ? { ok: false, detail: "The live-integration tables aren't available in this database." } : { ok: true, detail: "Read the integration controls." };
    }
    case "make_nrr10": return scenarioStatus(Number(process.env.NRR_ATLAS_SCENARIO_ID ?? NRR10_SCENARIO_ID) || NRR10_SCENARIO_ID);
    case "make_nrr09c": return scenarioStatus(cfg.presend.scenarioId);
    case "make_nrr13": return cfg.email.scenarioId ? scenarioStatus(cfg.email.scenarioId) : { ok: false, detail: "NRR13_SCENARIO_ID isn't set: NRR 13 hasn't been created in Make yet." };
    case "brevo": {
      const r = await listSenders();
      return r.ok ? { ok: true, detail: `Brevo answered: ${r.data.length} sender(s), ${r.data.filter((s) => s.active).length} active.` } : { ok: false, detail: r.message };
    }
    case "web_push": {
      const v = getVapidConfig();
      return v.ok ? { ok: true, detail: "VAPID keys are configured. Use Settings → Phone alerts → Send test alert to prove delivery." } : { ok: false, detail: `Missing: ${v.missing.join(", ")}.` };
    }
  }
}
