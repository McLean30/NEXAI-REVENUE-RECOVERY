import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { IS_LIVE_MODE, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/config";
import { SIGN_IN_PATH, isPublicPath } from "@/lib/auth/paths";

/**
 * Runs before every page request (LIVE mode only):
 *  1. refreshes the Supabase session cookie when the access token is due;
 *  2. optimistically sends visitors without a valid session to /sign-in.
 *
 * This is NOT the authorisation boundary. Staff membership is checked again in
 * the server-side data layer and in every Server Action, and Row Level
 * Security enforces it in the database.
 */
export async function proxy(request: NextRequest) {
  if (!IS_LIVE_MODE) return NextResponse.next();

  let response = NextResponse.next({ request });
  const supabase = createServerClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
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
  const signedIn = Boolean(data?.claims?.sub);
  const { pathname, search } = request.nextUrl;

  // Server Actions verify the session themselves and return a clear error.
  const isServerAction = request.method === "POST" && request.headers.has("next-action");

  if (!signedIn && !isPublicPath(pathname) && !isServerAction) {
    const hadSession = request.cookies.getAll().some((c) => c.name.startsWith("sb-") && c.name.includes("auth-token"));
    const url = request.nextUrl.clone();
    url.pathname = SIGN_IN_PATH;
    url.search = "";
    url.searchParams.set("reason", hadSession ? "expired" : "required");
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
