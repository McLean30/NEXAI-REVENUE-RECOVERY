import "server-only";
/**
 * Authenticated relay for Make.com (NRR 06), fixed purpose:
 *
 *   POST /api/inbound/relay/reply           -> the capture handler (/api/inbound/reply)
 *   POST /api/inbound/relay/classification  -> the classification handler (/api/inbound/classification)
 *
 * Make can't hold the HMAC signing secret, so it authenticates here with a
 * separate random API key (header x-nrr-relay-key = NRR_RELAY_API_KEY). The relay
 * then signs the EXACT raw body it received (never re-serialised) with the
 * server-only signing secret and hands it to the existing handler, which runs
 * its full unchanged gate: enabled switch, HMAC + timestamp check, JSON and
 * field validation, then the database functions with their own secret and
 * safeguards. Nothing else can be signed: there is no general signing endpoint.
 *
 * Nothing here sends email, replies to customers, suppresses or changes
 * eligibility. Nothing logs credentials, headers or the message.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { MAX_BODY_BYTES, handleInboundClassification, handleInboundReply, signInbound, type InboundDeps } from "./handler";

export const RELAY_KEY_HEADER = "x-nrr-relay-key";
/** randomBytes(32) is 43 characters in base64url and 64 in hex: anything shorter isn't one. */
export const MIN_RELAY_KEY_LENGTH = 43;

export type RelayTarget = "reply" | "classification";
const TARGETS: Record<RelayTarget, { path: string; handle: (req: Request, deps: InboundDeps) => Promise<Response> }> = {
  reply: { path: "/api/inbound/reply", handle: handleInboundReply },
  classification: { path: "/api/inbound/classification", handle: handleInboundClassification },
};

const NO_STORE = { "cache-control": "no-store" };
const refuse = (status: number, outcome: string) => Response.json({ ok: false, status: outcome }, { status, headers: NO_STORE });

export function relayKeyConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return (env.NRR_RELAY_API_KEY ?? "").length >= MIN_RELAY_KEY_LENGTH;
}

/** Constant time whatever the lengths: both sides are hashed to 32 bytes first. */
export function relayKeyMatches(expected: string, given: string | null): boolean {
  if (!given) return false;
  const a = createHash("sha256").update(expected, "utf8").digest();
  const b = createHash("sha256").update(given, "utf8").digest();
  return timingSafeEqual(a, b);
}

/** Reads at most MAX_BODY_BYTES; null if the body is larger (stops reading at the limit). */
async function readBounded(req: Request): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}

export async function handleRelay(target: RelayTarget, req: Request, deps: InboundDeps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  const relayKey = env.NRR_RELAY_API_KEY ?? "";
  const signingSecret = env.NRR_INBOUND_SIGNING_SECRET ?? "";
  // The relay key must be its own credential, never one of the server secrets.
  if (!relayKeyConfigured(env) || signingSecret.length < 32 || relayKey === signingSecret || relayKey === env.NRR_INBOUND_DB_SECRET) {
    return refuse(503, "not_configured");
  }
  // Authenticate from the header alone, before reading any body.
  if (!relayKeyMatches(relayKey, req.headers.get(RELAY_KEY_HEADER))) return refuse(401, "unauthenticated");

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return refuse(413, "too_large");
  const raw = await readBounded(req);
  if (raw === null) return refuse(413, "too_large");

  const nowMs = deps.now?.() ?? Date.now();
  const timestamp = String(Math.floor(nowMs / 1000));
  const { path, handle } = TARGETS[target];
  // Only these three headers are passed on: nothing from Make (credentials included) reaches the handler.
  const signed = new Request(`http://relay.internal${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-nrr-timestamp": timestamp, "x-nrr-signature": signInbound(signingSecret, timestamp, raw) },
    body: raw,
  });
  return handle(signed, { ...deps, env, now: () => nowMs });
}
