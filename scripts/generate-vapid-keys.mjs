#!/usr/bin/env node
/*
 * Generate a VAPID key pair for Web Push (P-256), using the web-push library.
 * Prints to your terminal only: nothing is written to disk or sent anywhere.
 *
 *   node scripts/generate-vapid-keys.mjs
 *
 * Put the values straight into Vercel → Settings → Environment Variables
 * (mark VAPID_PRIVATE_KEY as Sensitive). Never commit them or paste them into
 * chat. Changing the pair later invalidates every device subscription (each
 * device just needs "Enable Push Notifications" again).
 */
import webpush from "web-push";

const { publicKey, privateKey } = webpush.generateVAPIDKeys();
process.stdout.write(
  [
    "Nexai Revenue Recovery: new VAPID key pair (keep the private key secret)",
    "",
    `NEXT_PUBLIC_VAPID_PUBLIC_KEY=${publicKey}`,
    `VAPID_PRIVATE_KEY=${privateKey}`,
    "VAPID_SUBJECT=mailto:<an address you control>",
    "",
  ].join("\n"),
);
