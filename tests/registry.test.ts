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

  it("NRR 04: the pasted-reply test, and captured replies only while capture is switched on", () => {
    expect(scenario("nrr-04").evidence).toMatch(/pasted/);
    expect(scenario("nrr-04").evidence).toMatch(/when reply capture \(NRR 06\) is on/);
    expect(scenario("nrr-04").evidence).not.toMatch(/isn't built yet/);
    expect(PLATFORM_INTEGRATIONS.find((i) => i.id === "inbox")?.purpose).toMatch(/only while capture is switched on/);
  });

  it("NRR 05 and NRR 06: dated historical test runs, each with the server setting it needs", () => {
    expect(scenario("nrr-05")).toMatchObject({ status: "live_tested", verifiedOn: "2026-12-06", setting: "MAKE_NRR05_WEBHOOK_URL" });
    expect(scenario("nrr-06")).toMatchObject({ status: "live_tested", verifiedOn: "2026-12-10", setting: "NRR_INBOUND_REPLIES_ENABLED" });
    for (const id of ["nrr-05", "nrr-06"]) expect(scenario(id).evidence).toMatch(/^Test run/);
    expect(scenario("nrr-07")).toMatchObject({ status: "not_connected" });
  });

  it("states NRR 03's limits: test mode, unsent and recipient-free; NRR 03 never sends", () => {
    expect(scenario("nrr-03").evidence).toMatch(/safety block/);
    expect(scenario("nrr-03").evidence).toMatch(/no recipients/);
    expect(scenario("nrr-03").purpose).toMatch(/never sends or schedules/);
  });

  it("Brevo: both routes described, each off unless switched on for the server (no unconditional claim)", () => {
    const b = PLATFORM_INTEGRATIONS.find((i) => i.id === "brevo")!;
    expect(b.status).toBe("not_connected");
    expect(b.purpose).toMatch(/owner-approved send/);
    expect(b.purpose).toMatch(/Individually personalised emails/);
    expect(b.purpose).toMatch(/off unless switched on/);
    expect(b.purpose).not.toMatch(/never calls Brevo/);
  });
});
