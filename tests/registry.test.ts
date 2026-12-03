import { describe, expect, it } from "vitest";
import { INTEGRATION_STATUS_LABELS, MAKE_SCENARIOS, PLATFORM_INTEGRATIONS, formatVerifiedOn } from "@/lib/integrations/registry";

describe("integration statuses", () => {
  const scenario = (id: string) => MAKE_SCENARIOS.find((s) => s.id === id)!;

  it("records the live-dashboard tests verified on 2 Dec 2026, with what each proved", () => {
    for (const id of ["nrr-01", "nrr-02", "nrr-03", "nrr-04"]) {
      expect(scenario(id)).toMatchObject({ status: "live_tested", verifiedOn: "2026-12-02" });
      expect(scenario(id).evidence).toBeTruthy();
    }
    expect(formatVerifiedOn("2026-12-02")).toBe("2 Dec 2026");
    expect(INTEGRATION_STATUS_LABELS.live_tested).toBe("Tested from the live dashboard");
  });

  it("never claims NRR 04 captures email replies automatically", () => {
    expect(scenario("nrr-04").evidence).toMatch(/pasted/);
    expect(scenario("nrr-04").evidence).toMatch(/isn't built yet/);
    expect(PLATFORM_INTEGRATIONS.find((i) => i.id === "inbox")?.status).toBe("not_built");
  });

  it("states NRR 03's limits: test mode, unsent and recipient-free", () => {
    expect(scenario("nrr-03").evidence).toMatch(/safety block/);
    expect(scenario("nrr-03").evidence).toMatch(/no recipients/);
    expect(scenario("nrr-03").evidence).toMatch(/cannot send or schedule/);
  });

  it("keeps Brevo itself not connected to the dashboard (drafts only go through NRR 03)", () => {
    expect(PLATFORM_INTEGRATIONS.find((i) => i.id === "brevo")?.status).toBe("not_connected");
  });
});
