import { runFollowupWorker } from "@/lib/live/dispatch";
import { internalAuth, NO_STORE } from "@/lib/live/internal-api";
import { serviceDb } from "@/lib/live/service-db";

/** POST — run the follow-up worker once (one at a time; disabled unless NRR_FOLLOWUP_DISPATCH_ENABLED and the database switches are on). */
export async function POST(req: Request): Promise<Response> {
  const denied = internalAuth(req);
  if (denied) return denied;
  const report = await runFollowupWorker({ db: serviceDb() }, "schedule");
  return Response.json({ ok: true, report }, { status: 200, headers: NO_STORE });
}
