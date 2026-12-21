import { dispatchAlerts } from "@/lib/live/dispatch";
import { liveConfig } from "@/lib/live/config";
import { internalAuth, NO_STORE, readSmallJson } from "@/lib/live/internal-api";
import { serviceDb } from "@/lib/live/service-db";

/** POST { daily_summary?: true } — queue the morning summary (optional), then push queued alerts (live only when enabled). */
export async function POST(req: Request): Promise<Response> {
  const denied = internalAuth(req);
  if (denied) return denied;
  const body = (await readSmallJson(req)) ?? {};
  const db = serviceDb();
  let queued: number | null = null;
  if (body.daily_summary === true && liveConfig().secret) {
    const { data } = await db.rpc("nrr_alert_queue_daily_summary", { p_secret: liveConfig().secret });
    queued = typeof data === "number" ? data : null;
  }
  const result = await dispatchAlerts({ db });
  return Response.json({ ok: true, daily_summary_queued: queued, ...result }, { status: 200, headers: NO_STORE });
}
