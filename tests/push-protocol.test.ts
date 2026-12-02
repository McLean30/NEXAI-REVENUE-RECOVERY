// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createECDH, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, Agent, type Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import webpush from "web-push";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ece = require("http_ece") as { decrypt(buf: Buffer, opts: object): Buffer };
import { sendWebPush } from "@/lib/push/sender";
import { APP_TITLE, TEST_MESSAGE } from "@/lib/push/types";

/*
 * The REAL Web Push code path (no mocks of web-push): our sender encrypts the
 * payload for a device key and signs with VAPID, and a local stand-in push
 * service receives it over HTTPS. The test then decrypts it with the device's
 * private key, exactly as a phone's browser would. Nothing leaves this machine.
 */

let server: Server;
let port = 0;
let dir = "";
let received: { headers: Record<string, string | string[] | undefined>; body: Buffer; path: string } | null = null;
let replyStatus = 201;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "nrr-push-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-days", "1",
    "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
  server = createServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      received = { headers: req.headers, body: Buffer.concat(chunks), path: req.url ?? "" };
      res.writeHead(replyStatus).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as { port: number }).port;
});
afterAll(() => {
  server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function device() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url"), authRaw: auth };
}

describe("Web Push protocol (real encryption and VAPID signing)", () => {
  const vapidKeys = webpush.generateVAPIDKeys();
  const vapid = { publicKey: vapidKeys.publicKey, privateKey: vapidKeys.privateKey, subject: "mailto:alerts@example.test" };
  const agent = new Agent({ rejectUnauthorized: false });

  it("delivers an encrypted, VAPID-signed test notification the device can decrypt", async () => {
    replyStatus = 201;
    const d = device();
    const payload = { title: APP_TITLE, body: TEST_MESSAGE, url: "/", tag: "test-1" };
    const r = await sendWebPush({ id: "x", endpoint: `https://127.0.0.1:${port}/push/device-1`, p256dh: d.p256dh, auth_secret: d.auth }, payload, vapid, { agent });
    expect(r).toEqual({ ok: true, status: 201 });

    const h = received!.headers;
    expect(received!.path).toBe("/push/device-1");
    expect(h["content-encoding"]).toBe("aes128gcm");
    expect(h["ttl"]).toBe("86400");
    expect(h["urgency"]).toBe("high");
    // VAPID: a signed JWT plus our public key.
    const authz = String(h["authorization"]);
    expect(authz).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
    expect(authz).toContain(`k=${vapid.publicKey}`);
    const claims = JSON.parse(Buffer.from(authz.split("t=")[1].split(".")[1], "base64url").toString());
    expect(claims).toMatchObject({ aud: `https://127.0.0.1:${port}`, sub: "mailto:alerts@example.test" });
    expect(String(h["authorization"])).not.toContain(vapid.privateKey);

    // The body is ciphertext: unreadable without the device key...
    expect(received!.body.toString("utf8")).not.toContain("Test notification");
    // ...and decrypts to exactly our payload with it.
    const plain = ece.decrypt(received!.body, { version: "aes128gcm", privateKey: d.ecdh, authSecret: d.authRaw });
    expect(JSON.parse(plain.toString("utf8"))).toEqual(payload);
  });

  it("reports an expired subscription (410) so the device can be removed", async () => {
    replyStatus = 410;
    const d = device();
    const r = await sendWebPush({ id: "x", endpoint: `https://127.0.0.1:${port}/push/gone`, p256dh: d.p256dh, auth_secret: d.auth }, { title: "T", body: "B", url: "/", tag: "t" }, vapid, { agent });
    expect(r).toEqual({ ok: false, status: 410, gone: true, transient: false });
  });

  it("treats an unreachable push service as temporary", async () => {
    const d = device();
    const r = await sendWebPush({ id: "x", endpoint: "https://127.0.0.1:1/push/none", p256dh: d.p256dh, auth_secret: d.auth }, { title: "T", body: "B", url: "/", tag: "t" }, vapid, { agent });
    expect(r).toMatchObject({ ok: false, gone: false, transient: true });
  });
});
