import { describe, expect, it } from "vitest";
import { INTEGRATION_STATUS_LABELS, MAKE_SCENARIOS, PLATFORM_INTEGRATIONS } from "@/lib/integrations/registry";

describe("integration statuses", () => {
  const status = (id: string) => MAKE_SCENARIOS.find((s) => s.id === id)?.status;
  it("reflects what has been verified", () => {
    expect(status("nrr-01")).toBe("connected_tested");
    expect(status("nrr-02")).toBe("connected_tested");
    expect(status("nrr-03")).toBe("connected_safety_tested");
    expect(status("nrr-04")).toBe("connected_untested");
    expect(INTEGRATION_STATUS_LABELS.connected_safety_tested).toBe("Connected · safety block tested");
  });
  it("keeps Brevo itself not connected", () => {
    expect(PLATFORM_INTEGRATIONS.find((i) => i.id === "brevo")?.status).toBe("not_connected");
  });
});
