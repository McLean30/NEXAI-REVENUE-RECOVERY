import { NextResponse } from "next/server";
import { liveConfig } from "@/lib/live/config";
import { serviceDb } from "@/lib/live/service-db";
import { unsubscribeConfig, verifyUnsubscribe } from "@/lib/campaigns/unsubscribe";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/unsubscribe/{token}
 *  - RFC 8058 one-click (body "List-Unsubscribe=One-Click", sent by mail providers): 200.
 *  - The confirmation page's button (form field confirm=1): 303 back to the page.
 * Suppresses that email address for the sending client only, immediately.
 * GET does nothing (link scanners and prefetchers must never unsubscribe anyone).
 */
export async function POST(req: Request, ctx: RouteContext<"/api/unsubscribe/[token]">): Promise<Response> {
  const { token } = await ctx.params;
  const cfg = unsubscribeConfig();
  const secret = liveConfig().secret;
  if (!cfg || !secret) return NextResponse.json({ ok: false, status: "not_configured" }, { status: 503, headers: NO_STORE });
  const ref = verifyUnsubscribe(token, cfg.secret);
  if (!ref) return NextResponse.json({ ok: false, status: "invalid_link" }, { status: 404, headers: NO_STORE });
  const raw = (await req.text()).slice(0, 2000);
  const form = new URLSearchParams(raw);
  const oneClick = form.get("List-Unsubscribe") === "One-Click";
  if (!oneClick && form.get("confirm") !== "1") return NextResponse.json({ ok: false, status: "bad_request" }, { status: 400, headers: NO_STORE });
  const { data, error } = await serviceDb().rpc("nrr_unsubscribe", { p_secret: secret, p_kind: ref.kind, p_ref: ref.id, p_apply: true, p_method: oneClick ? "one_click" : "link" });
  if (error) return NextResponse.json({ ok: false, status: "unavailable" }, { status: 503, headers: NO_STORE });
  if (oneClick) return NextResponse.json({ ok: data?.status !== "not_found", status: data?.status ?? "unknown" }, { status: data?.status === "not_found" ? 404 : 200, headers: NO_STORE });
  return NextResponse.redirect(new URL(`/u/${token}?done=${data?.status === "not_found" ? "0" : "1"}`, cfg.baseUrl), { status: 303, headers: NO_STORE });
}

export function GET(): Response {
  return NextResponse.json({ ok: false, status: "method_not_allowed" }, { status: 405, headers: { ...NO_STORE, Allow: "POST" } });
}
