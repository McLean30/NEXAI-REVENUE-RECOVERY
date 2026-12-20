// LOCAL ONLY. A tiny stand-in for the Supabase API so the app can run against
// the isolated demo database: /rest/v1/* is forwarded to a local PostgREST,
// and the few Auth endpoints the app uses are answered here with tokens signed
// by a per-run secret. It listens on 127.0.0.1 only and forwards nowhere else.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import http from "node:http";

const PORT = Number(process.env.DEMO_GATEWAY_PORT ?? 54321);
const REST = process.env.DEMO_POSTGREST_URL ?? "http://127.0.0.1:54331";
const SECRET = process.env.DEMO_JWT_SECRET;
const OWNER_ID = process.env.DEMO_OWNER_ID;
const OWNER_EMAIL = process.env.DEMO_OWNER_EMAIL;
const PASSWORD = process.env.DEMO_OWNER_PASSWORD;
const SESSION_ID = process.env.DEMO_SESSION_ID;
if (!SECRET || SECRET.length < 32 || !OWNER_ID || !OWNER_EMAIL || !PASSWORD || !SESSION_ID) {
  console.error("gateway: missing demo settings");
  process.exit(1);
}
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(REST)) {
  console.error("gateway: PostgREST must be local");
  process.exit(1);
}

const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
export function sign(payload) {
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64(payload);
  return `${head}.${body}.${createHmac("sha256", SECRET).update(`${head}.${body}`).digest("base64url")}`;
}
function verify(token) {
  const [h, b, s] = (token ?? "").split(".");
  if (!h || !b || !s) return null;
  const expect = createHmac("sha256", SECRET).update(`${h}.${b}`).digest();
  const got = Buffer.from(s, "base64url");
  if (got.length !== expect.length || !timingSafeEqual(got, expect)) return null;
  const claims = JSON.parse(Buffer.from(b, "base64url").toString());
  return claims.exp && claims.exp * 1000 < Date.now() ? null : claims;
}
const user = () => ({
  id: OWNER_ID, aud: "authenticated", role: "authenticated", email: OWNER_EMAIL, email_confirmed_at: "2026-01-01T00:00:00Z",
  app_metadata: { provider: "email", providers: ["email"] }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
});
function session() {
  const now = Math.floor(Date.now() / 1000);
  const access = sign({ sub: OWNER_ID, email: OWNER_EMAIL, role: "authenticated", aud: "authenticated", session_id: SESSION_ID, iat: now, exp: now + 3600, aal: "aal1" });
  return { access_token: access, token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: randomUUID(), user: user() };
}
const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" });
  res.end(body === undefined ? "" : JSON.stringify(body));
};
const readBody = (req) => new Promise((resolve) => { let d = ""; req.on("data", (c) => { d += c; if (d.length > 1e6) req.destroy(); }); req.on("end", () => resolve(d)); });

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://local");
  if (req.method === "OPTIONS") {
    res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS" });
    return res.end();
  }
  if (url.pathname.startsWith("/auth/v1/")) {
    const path = url.pathname.slice(8);
    if (path === "/token" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      if (url.searchParams.get("grant_type") === "password") {
        if (body.email?.toLowerCase() !== OWNER_EMAIL || body.password !== PASSWORD) return send(res, 400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" });
        return send(res, 200, session());
      }
      if (url.searchParams.get("grant_type") === "refresh_token") return send(res, 200, session());
      return send(res, 400, { msg: "unsupported grant" });
    }
    if (path === "/user" && req.method === "GET") {
      const claims = verify((req.headers.authorization ?? "").replace(/^Bearer /, ""));
      return claims?.sub === OWNER_ID ? send(res, 200, user()) : send(res, 401, { code: 401, error_code: "bad_jwt", msg: "invalid JWT" });
    }
    if (path === "/logout") return send(res, 204);
    if (path === "/.well-known/jwks.json") return send(res, 200, { keys: [] });
    return send(res, 404, { msg: "not available in the local demo" });
  }
  if (url.pathname.startsWith("/rest/v1/")) {
    const headers = { ...req.headers };
    delete headers.host;
    // The publishable (anon) key arrives as apikey; PostgREST only needs the bearer token.
    if (!headers.authorization && headers.apikey) headers.authorization = `Bearer ${headers.apikey}`;
    const body = ["GET", "HEAD"].includes(req.method) ? undefined : await readBody(req);
    const r = await fetch(`${REST}${url.pathname.slice(8)}${url.search}`, { method: req.method, headers, body }).catch(() => null);
    if (!r) return send(res, 502, { message: "PostgREST unavailable" });
    const out = {};
    r.headers.forEach((v, k) => { if (!["content-encoding", "transfer-encoding", "connection"].includes(k)) out[k] = v; });
    res.writeHead(r.status, out);
    return res.end(Buffer.from(await r.arrayBuffer()));
  }
  send(res, 404, { msg: "not found" });
}).listen(PORT, "127.0.0.1", () => console.log(`gateway on http://127.0.0.1:${PORT}`));
