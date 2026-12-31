/**
 * Links in Atlas answers. A link is kept only when it is a dashboard path that
 * was in the facts Atlas was given (a record it was told about) or one of the
 * fixed section pages below — so an answer can never point at a record the
 * operator wasn't shown, or anywhere outside the dashboard.
 */

import type { AtlasFacts } from "./facts";

export const SECTION_LINKS = new Set([
  "/replies-leads/conversations", "/replies-leads/leads", "/revenue-intelligence/quotations", "/revenue-intelligence/diary",
  "/revenue-intelligence/jobs", "/customer-intelligence", "/customer-intelligence/opportunities", "/customer-intelligence/reactivation",
  "/customer-intelligence/cross-selling", "/campaign-studio/follow-ups", "/settings/integrations", "/sms-health", "/revenue-intelligence/reports",
]);

const PATH = /^\/[a-z0-9-]+(\/[a-z0-9-]+)*(#[a-z]+)?$/;

/** Every record link in the worklists Atlas was given. */
export function factLinks(f: Pick<AtlasFacts, "worklists"> | null | undefined): Set<string> {
  const out = new Set<string>();
  const w = f?.worklists as Record<string, unknown> | null | undefined;
  if (!w) return out;
  for (const v of Object.values(w)) {
    if (!Array.isArray(v)) continue;
    for (const item of v) {
      const l = (item as { link?: unknown })?.link;
      if (typeof l === "string") out.add(l);
    }
  }
  return out;
}

/** The link if it is allowed, otherwise null. */
export function verifiedLink(link: unknown, allowed: Set<string>): string | null {
  if (typeof link !== "string" || link.length > 200 || !PATH.test(link)) return null;
  return allowed.has(link) || SECTION_LINKS.has(link) ? link : null;
}
