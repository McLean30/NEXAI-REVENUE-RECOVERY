import { liveConfig } from "@/lib/live/config";
import { internalAuth, NO_STORE, readSmallJson } from "@/lib/live/internal-api";
import { serviceDb } from "@/lib/live/service-db";

/**
 * POST { provider: "textbee", provider_message_id, status: accepted|sent|delivered|failed } — delivery
 * events for one-to-one SMS replies (NRR 09). Matched by provider id; never moves a reply backwards.
 */
export async function POST(req: Request): Promise<Response> {
  const denied = internalAuth(req);
  if (denied) return denied;
  const b = await readSmallJson(req);
  const secret = liveConfig().secret;
  if (!secret) return Response.json({ ok: false, status: "not_configured" }, { status: 503, headers: NO_STORE });
  if (!b || b.provider !== "textbee" || typeof b.provider_message_id !== "string" || !/^[A-Za-z0-9_:.-]{4,200}$/.test(b.provider_message_id)
      || !["accepted", "sent", "delivered", "failed"].includes(String(b.status))) return Response.json({ ok: false, status: "bad_request" }, { status: 400, headers: NO_STORE });
  const { data, error } = await serviceDb().rpc("nrr_reply_delivery_event", { p_secret: secret, p_provider: "textbee", p_provider_message_id: b.provider_message_id, p_status: b.status });
  if (error) return Response.json({ ok: false, status: "refused" }, { status: 409, headers: NO_STORE });
  return Response.json({ ok: true, ...data }, { status: 200, headers: NO_STORE });
}
