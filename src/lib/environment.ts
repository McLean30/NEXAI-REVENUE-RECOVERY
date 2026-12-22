/**
 * Deployment environment guard (staging isolation).
 *
 * NEXT_PUBLIC_NRR_ENVIRONMENT=staging marks a deployment as the isolated
 * staging copy (public names, so the browser bundle enforces it too; the
 * server-only names NRR_ENVIRONMENT / NRR_STAGING_SUPABASE_REF also work):
 *   1. It must point at the declared staging Supabase project
 *      (NEXT_PUBLIC_NRR_STAGING_SUPABASE_REF), never at Production's. Otherwise
 *      the database settings are treated as missing: no page, sign-in, action
 *      or API route reaches any database.
 *   2. Every outbound integration is off: Make webhooks, the Make API, Brevo
 *      and web push. The only exceptions are exact Make test-scenario webhook
 *      URLs listed in NRR_STAGING_OUTBOUND_ALLOWLIST, and Brevo transactional
 *      email to exact internal addresses listed in NRR_STAGING_EMAIL_ALLOWLIST.
 *      Bulk Brevo sends, the Make API and web push are never allowed in staging.
 *
 * Production doesn't set NRR_ENVIRONMENT, so none of this applies there.
 */

/** The shared Production Supabase project. Staging must never use it. */
export const PRODUCTION_SUPABASE_REF = "owjllllafgxokjwuqjlr";

type Env = Record<string, string | undefined>;

export function isStaging(env: Env = process.env): boolean {
  return (env.NEXT_PUBLIC_NRR_ENVIRONMENT ?? env.NRR_ENVIRONMENT)?.trim().toLowerCase() === "staging";
}

/** Literal reads, so Next.js builds them into the browser bundle as well. */
export function publicStagingEnv(): Env {
  return {
    NEXT_PUBLIC_NRR_ENVIRONMENT: process.env.NEXT_PUBLIC_NRR_ENVIRONMENT, NRR_ENVIRONMENT: process.env.NRR_ENVIRONMENT,
    NEXT_PUBLIC_NRR_STAGING_SUPABASE_REF: process.env.NEXT_PUBLIC_NRR_STAGING_SUPABASE_REF, NRR_STAGING_SUPABASE_REF: process.env.NRR_STAGING_SUPABASE_REF,
  };
}

/** Why a staging deployment must not use its database settings; null = fine (or not staging). */
export function stagingDatabaseProblem(env: Env = process.env, url: string = env.NEXT_PUBLIC_SUPABASE_URL ?? ""): string | null {
  if (!isStaging(env)) return null;
  const ref = (env.NEXT_PUBLIC_NRR_STAGING_SUPABASE_REF ?? env.NRR_STAGING_SUPABASE_REF)?.trim().toLowerCase() ?? "";
  if (!/^[a-z0-9]{20}$/.test(ref)) return "NEXT_PUBLIC_NRR_STAGING_SUPABASE_REF isn't set to the staging project's reference.";
  if (ref === PRODUCTION_SUPABASE_REF) return "NEXT_PUBLIC_NRR_STAGING_SUPABASE_REF is the Production project. Staging must use its own project.";
  const u = url.trim().replace(/\/+$/, "").toLowerCase();
  if (u.includes(PRODUCTION_SUPABASE_REF)) return "The Supabase URL points at the Production project. Staging must never use it.";
  if (u !== `https://${ref}.supabase.co`) return "The Supabase URL isn't the declared staging project.";
  return null;
}

const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/** Outbound webhook URL allowed? Always outside staging; in staging only exact allow-listed test webhooks. */
export function stagingAllowsWebhook(url: URL, env: Env = process.env): boolean {
  if (!isStaging(env)) return true;
  return list(env.NRR_STAGING_OUTBOUND_ALLOWLIST).some((a) => a === url.href || a === url.href.replace(/\/$/, ""));
}

/** Brevo transactional email to this address allowed? Always outside staging; in staging only exact internal addresses. */
export function stagingAllowsEmailTo(to: string, env: Env = process.env): boolean {
  if (!isStaging(env)) return true;
  return list(env.NRR_STAGING_EMAIL_ALLOWLIST).map((a) => a.toLowerCase()).includes(to.trim().toLowerCase());
}

/** Brevo API usable at all? In staging only when internal test recipients are listed (read checks and allow-listed sends). */
export function stagingAllowsBrevo(env: Env = process.env): boolean {
  return !isStaging(env) || list(env.NRR_STAGING_EMAIL_ALLOWLIST).length > 0;
}

/** Make API (scenario runs: NRR 09C, 10, 13), bulk Brevo sends and web push: never in staging. */
export function stagingBlocksAlways(env: Env = process.env): boolean {
  return isStaging(env);
}
