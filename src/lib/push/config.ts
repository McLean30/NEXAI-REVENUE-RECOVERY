import "server-only";

/**
 * VAPID configuration (server-only). The public key is also exposed to the
 * browser as NEXT_PUBLIC_VAPID_PUBLIC_KEY; the private key never leaves the
 * server. Generate a pair with: node scripts/generate-vapid-keys.mjs
 */
export interface VapidConfig { publicKey: string; privateKey: string; subject: string }

export type VapidStatus = { ok: true; config: VapidConfig } | { ok: false; missing: string[] };

import { stagingBlocksAlways } from "@/lib/environment";

export function getVapidConfig(env: Record<string, string | undefined> = process.env): VapidStatus {
  if (stagingBlocksAlways(env)) return { ok: false, missing: ["web push (off in staging)"] };
  const publicKey = env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() ?? "";
  const privateKey = env.VAPID_PRIVATE_KEY?.trim() ?? "";
  const subject = env.VAPID_SUBJECT?.trim() ?? "";
  const missing: string[] = [];
  // P-256 public key: 65 bytes → 87 base64url characters. Private key: 32 bytes → 43.
  if (!/^[A-Za-z0-9_-]{87}$/.test(publicKey)) missing.push("NEXT_PUBLIC_VAPID_PUBLIC_KEY");
  if (!/^[A-Za-z0-9_-]{43}$/.test(privateKey)) missing.push("VAPID_PRIVATE_KEY");
  if (!/^(mailto:[^\s@]+@[^\s@]+\.[^\s@]+|https:\/\/[^\s]+)$/.test(subject)) missing.push("VAPID_SUBJECT");
  return missing.length ? { ok: false, missing } : { ok: true, config: { publicKey, privateKey, subject } };
}
