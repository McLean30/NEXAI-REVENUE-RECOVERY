import { internalAuth, NO_STORE } from "@/lib/live/internal-api";
import { runReplyRecheck } from "@/lib/live/reply-recheck";
import { serviceDb } from "@/lib/live/service-db";

/**
 * POST — one bounded, READ-ONLY pass over uncertain Microsoft 365 replies that
 * are due a recheck of their ORIGINAL Make execution. Never runs a scenario,
 * never resends. One pass at a time (lease). 404 until NRR_INTERNAL_API_SECRET is set.
 */
export async function POST(req: Request): Promise<Response> {
  const denied = internalAuth(req);
  if (denied) return denied;
  const report = await runReplyRecheck(serviceDb(), { trigger: "schedule" });
  return Response.json({ ok: true, report }, { status: 200, headers: NO_STORE });
}
