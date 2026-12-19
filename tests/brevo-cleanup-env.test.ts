import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { getNrr07WebhookUrl, BREVO_CLEANUP_ENV, NRR07_ENV } = await import("@/lib/integrations/nrr07-brevo-cleanup");

describe("Brevo clean-up webhook (no longer 'NRR 07')", () => {
  it("uses MAKE_BREVO_CLEANUP_WEBHOOK_URL and still reads the legacy name", () => {
    expect(BREVO_CLEANUP_ENV).toBe("MAKE_BREVO_CLEANUP_WEBHOOK_URL");
    expect(getNrr07WebhookUrl({})).toBeNull();
    expect(getNrr07WebhookUrl({ [NRR07_ENV]: "https://hook.eu1.make.com/legacy" })?.href).toBe("https://hook.eu1.make.com/legacy");
    expect(getNrr07WebhookUrl({ [BREVO_CLEANUP_ENV]: "https://hook.eu1.make.com/new", [NRR07_ENV]: "https://hook.eu1.make.com/legacy" })?.href).toBe("https://hook.eu1.make.com/new");
  });
});
