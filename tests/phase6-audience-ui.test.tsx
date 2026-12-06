import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ToastProvider } from "@/components/ui/toast";
import type { CampaignAudience } from "@/lib/segmentation/audience";
import type { DemoCampaignDraft } from "@/lib/data/demo-campaign-store";

/* Phase 6: the campaign audience panel (Brevo sync first, CSV as fallback). Placeholder data only. */

const actions = vi.hoisted(() => ({
  getCampaignAudienceAction: vi.fn(),
  syncCampaignAudienceAction: vi.fn(),
  exportCampaignAudienceAction: vi.fn(),
}));
vi.mock("@/lib/actions/segment-campaigns", () => actions);
const { CampaignAudiencePanel } = await import("@/components/campaigns/campaign-audience");

const linked = (over: Partial<Extract<CampaignAudience, { linked: true }>> = {}): CampaignAudience => ({
  linked: true, campaignName: "Website refresh", segmentId: "seg", segmentName: "Website customers", segmentArchived: false,
  total: 74, eligible: 3, unverified: 69, ineligible: 0, suppressed: 2, excluded: 1, testInboxes: 0,
  overlaps: [
    { campaignId: "c-synced", campaignName: "Software", hasBrevoDraft: false, hasSyncedAudience: true, total: 4, eligible: 1 },
    { campaignId: "c-plain", campaignName: "Automation", hasBrevoDraft: false, hasSyncedAudience: false, total: 2, eligible: 0 },
  ],
  lastExport: null, lastSync: null, syncConfigured: true, listName: "NRR | Nexai Digital | Website refresh | Website customers | 33333333", folderName: "NRR | Nexai Digital",
  ...over,
});
const draft = { id: "33333333-3333-4333-8333-333333333333", brevoDraft: null } as unknown as DemoCampaignDraft;
const renderPanel = () => render(<ToastProvider><CampaignAudiencePanel draft={draft} /></ToastProvider>);

beforeEach(() => { Object.values(actions).forEach((f) => f.mockReset()); });
afterEach(cleanup);

describe("campaign audience panel", () => {
  it("syncs only after confirmation, skipping overlaps that already have a Brevo list", async () => {
    actions.getCampaignAudienceAction.mockResolvedValue({ ok: true, data: linked() });
    actions.syncCampaignAudienceAction.mockResolvedValue({ ok: true, data: { recipients: 2, listId: 41, listName: "L" } });
    renderPanel();
    const button = await screen.findByRole("button", { name: "Sync audience to Brevo" });
    expect(screen.getByText(/NRR \| Nexai Digital \| Website refresh/)).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: /Software/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: /Automation/ }) as HTMLInputElement).checked).toBe(false);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /I have reviewed/ }));
    fireEvent.click(button);
    await waitFor(() => expect(actions.syncCampaignAudienceAction).toHaveBeenCalledWith({ campaignId: draft.id, skipCampaignIds: ["c-synced"], confirmed: true }));
    expect(actions.exportCampaignAudienceAction).not.toHaveBeenCalled();
  });

  it("offers the CSV fallback when the sync isn't connected", async () => {
    actions.getCampaignAudienceAction.mockResolvedValue({ ok: true, data: linked({ syncConfigured: false }) });
    renderPanel();
    expect(await screen.findByTestId("audience-sync-off")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Sync audience/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Export reviewed audience/ })).toBeTruthy();
  });

  it("shows the campaign's existing list and offers to update it", async () => {
    actions.getCampaignAudienceAction.mockResolvedValue({ ok: true, data: linked({ lastSync: { sync_id: "s", synced_at: "2026-12-05T10:00:00Z", segment_id: "seg", segment_name: "W", list_id: 41, list_name: "NRR | Old", folder_name: "F", recipients: 2, segment_total: 74, eligible_now: 3, left_out_overlap: 1, skipped_campaigns: 1, contacts_received: 2 } }) });
    renderPanel();
    expect(await screen.findByRole("button", { name: "Update the Brevo list" })).toBeTruthy();
    expect(screen.getByTestId("audience-list").textContent).toBe("List 41: NRR | Old");
    expect(screen.getByTestId("audience-last-sync").textContent).toMatch(/Synced 2 recipients to Brevo list 41/);
  });

  it("never offers an audience for an unlinked campaign or when nobody is eligible", async () => {
    actions.getCampaignAudienceAction.mockResolvedValue({ ok: true, data: { linked: false, campaignName: "Old" } });
    renderPanel();
    expect(await screen.findByTestId("audience-unlinked")).toBeTruthy();
    cleanup();
    actions.getCampaignAudienceAction.mockResolvedValue({ ok: true, data: linked({ eligible: 0 }) });
    renderPanel();
    expect(await screen.findByTestId("audience-none-eligible")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Sync audience|Export/ })).toBeNull();
  });
});
