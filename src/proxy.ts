import { createServerClient } from "@supabase/ssr";
import { SESSION_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import { NextResponse, type NextRequest } from "next/server";
import { IS_DEMO_MODE, LIVE_CONFIGURATION_MISSING, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/config";
import { SIGN_IN_PATH, isPublicPath } from "@/lib/auth/paths";
import { isSessionTooOld } from "@/lib/auth/session-policy";
import { DEMO_SESSION_COOKIE, getDemoAccessPassword, verifyDemoSessionToken } from "@/lib/auth/demo-session";

/**
 * DEMO mode: every page and Server Action requires a valid demo session
 * cookie (issued after the shared password is checked on the server).
 */
async function demoProxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const token = request.cookies.get(DEMO_SESSION_COOKIE)?.value;
  const check = await verifyDemoSessionToken(token, getDemoAccessPassword());

  if (isPublicPath(pathname)) {
    if (check.valid && pathname === SIGN_IN_PATH) {
      const url = request.nextUrl.clone();
      url.pathname = "/";
      url.search = "";
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  if (!check.valid) {
    const isServerAction = request.method === "POST" && request.headers.has("next-action");
    if (isServerAction || request.method !== "GET") {
      return new NextResponse("Sign in required", { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    const url = request.nextUrl.clone();
    url.pathname = SIGN_IN_PATH;
    url.search = "";
    url.searchParams.set("reason", check.reason === "expired" || check.reason === "invalid" ? "expired" : "required");
    if (pathname !== "/") url.searchParams.set("next", pathname + search);
    const res = NextResponse.redirect(url);
    if (token) res.cookies.delete(DEMO_SESSION_COOKIE);
    return res;
  }

  const res = NextResponse.next();
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

/**
 * Runs before every page request.
 * LIVE mode:
 *  1. refreshes the Supabase session cookie when the access token is due;
 *  2. optimistically sends visitors without a valid session to /sign-in.
 *
 * This is NOT the authorisation boundary. Staff membership is checked again in
 * the server-side data layer and in every Server Action, and Row Level
 * Security enforces it in the database.
 */
/** Machine-to-machine reply tracking endpoints (signed requests, no session). */
const INBOUND_PATHS = new Set(["/api/inbound/reply", "/api/inbound/classification", "/api/inbound/pending"]);
/**
 * Make.com relay (authenticated by the relay API key in the route itself, then
 * signed and passed to the handlers above). Reachable once the key is set, so
 * the credential can be tested while capture is still disabled: the handler
 * then answers 404 "disabled" and nothing is written.
 */
const RELAY_PATHS = new Set(["/api/inbound/relay/reply", "/api/inbound/relay/classification"]);
/** SMS machine endpoints (Make NRR 08/09/09B): signed requests, closed unless NRR_SMS_INBOUND_ENABLED=true. */
const SMS_MACHINE_PATHS = new Set(["/api/sms/inbound", "/api/sms/delivery", "/api/sms/device-health"]);
/** Atlas specialist endpoints: Make tool calls carry a single-request bearer token (checked in the route). */
const ATLAS_TOOL_PATHS = new Set(["/api/atlas/customer-intelligence", "/api/atlas/campaign-intelligence", "/api/atlas/revenue-performance", "/api/atlas/operational-intelligence", "/api/atlas/briefing-context"]);
const relayKeySet = () => (process.env.NRR_RELAY_API_KEY ?? "").length >= 43;
/**
 * Follow-up scheduler (Make NRR 11S): a machine request with no staff session. The route itself checks
 * Authorization: Bearer NRR_INTERNAL_API_SECRET (constant-time) before anything runs, and the worker then
 * obeys the app and database sending switches (no secret configured: the route answers 404). Only this exact
 * POST route, and only requests that carry a Bearer credential; anything else still needs a staff session.
 */
const INTERNAL_SCHEDULER_PATHS = new Set(["/api/internal/followups/dispatch"]);

export async function proxy(request: NextRequest) {
  if (IS_DEMO_MODE) return demoProxy(request);
  if (LIVE_CONFIGURATION_MISSING) {
    // No Supabase settings: pages render a "configuration required" screen and
    // API routes refuse. Nothing is read or written.
    if (request.nextUrl.pathname.startsWith("/api/")) {
      return NextResponse.json({ ok: false, code: "not_configured", message: "The dashboard database isn't configured." }, { status: 503 });
    }
    const res = NextResponse.next({ request });
    res.headers.set("Cache-Control", "private, no-store");
    return res;
  }

  if (ATLAS_TOOL_PATHS.has(request.nextUrl.pathname) && request.method === "POST" && process.env.NRR_ATLAS_ENDPOINTS_ENABLED === "true"
      && (request.headers.get("authorization") ?? "").startsWith("Bearer ")) {
    return NextResponse.next({ request });
  }
  if (INTERNAL_SCHEDULER_PATHS.has(request.nextUrl.pathname) && request.method === "POST"
      && (request.headers.get("authorization") ?? "").startsWith("Bearer ")) {
    // No session work for the scheduler: internalAuth() in the route is the check.
    return NextResponse.next({ request });
  }
  if (RELAY_PATHS.has(request.nextUrl.pathname) && request.method === "POST" && relayKeySet()) {
    // No session work for machine requests: the route checks the key itself.
    return NextResponse.next({ request });
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    cookieOptions: SESSION_COOKIE_OPTIONS,
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
      },
    },
  });

  // Validates the JWT (and refreshes it if needed). Don't add code between
  // client creation and this call.
  const { data } = await supabase.auth.getClaims();
  let signedIn = Boolean(data?.claims?.sub);
  let expired = false;
  if (signedIn && isSessionTooOld(data!.claims)) {
    // Past the 30-day absolute limit: revoke the session in Supabase and clear the cookies.
    await supabase.auth.signOut({ scope: "local" });
    signedIn = false;
    expired = true;
  }
  const { pathname, search } = request.nextUrl;

  // Server Actions verify the session themselves and return a clear error.
  const isServerAction = request.method === "POST" && request.headers.has("next-action");

  // Automatic reply tracking (capture, classification, retry list) authenticates
  // each request by signature, not by a session. Closed (as every other API
  // route) unless explicitly enabled.
  if (INBOUND_PATHS.has(pathname) && request.method === "POST" && process.env.NRR_INBOUND_REPLIES_ENABLED === "true") {
    return response;
  }
  if (SMS_MACHINE_PATHS.has(pathname) && request.method === "POST" && process.env.NRR_SMS_INBOUND_ENABLED === "true") {
    return response;
  }
  // Recipient unsubscribe (signed link; the route verifies it): no session, POST only.
  if (pathname.startsWith("/api/unsubscribe/") && request.method === "POST") {
    return response;
  }

  // API routes answer with JSON (they also verify staff access themselves).
  if (!signedIn && pathname.startsWith("/api/")) {
    const res = NextResponse.json(
      { ok: false, code: "unauthenticated", message: expired ? "Your session has expired. Please sign in again." : "Please sign in.", retryable: false },
      { status: 401 },
    );
    for (const cookie of response.cookies.getAll()) res.cookies.set(cookie);
    return res;
  }

  if (!signedIn && !isPublicPath(pathname) && !isServerAction) {
    const hadSession = request.cookies.getAll().some((c) => c.name.startsWith("sb-") && c.name.includes("auth-token"));
    const url = request.nextUrl.clone();
    url.pathname = SIGN_IN_PATH;
    url.search = "";
    url.searchParams.set("reason", expired || hadSession ? "expired" : "required");
    if (pathname !== "/") url.searchParams.set("next", pathname + search);
    const redirect = NextResponse.redirect(url);
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return redirect;
  }

  if (signedIn && pathname === SIGN_IN_PATH) {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.search = "";
    const redirect = NextResponse.redirect(url);
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return redirect;
  }

  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
