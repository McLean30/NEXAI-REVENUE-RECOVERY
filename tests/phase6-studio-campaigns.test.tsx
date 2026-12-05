import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { ToastProvider } from "@/components/ui/toast";
import { campaignFromRow, type CampaignRow } from "@/lib/data/workflow-mappers";
import { createLiveCampaignBackend } from "@/lib/data/campaign-backend";
import type { DemoCampaignDraft } from "@/lib/data/demo-campaign-store";

/*
 * Regression: Campaign Studio must show every saved campaign for the client,
 * open exactly the campaign requested by ?draft=, and pick up campaigns saved
 * elsewhere when the (preserved) studio page receives new server data.
 * The three campaigns mirror the shapes found in the live database: one older
 * unlinked draft and two segment-linked drafts. Placeholder text only.
 */

const nav = vi.hoisted(() => ({ params: new URLSearchParams(), refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace, refresh: nav.refresh, back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/campaign-studio",
  useSearchParams: () => nav.params,
}));
const audienceActions = vi.hoisted(() => ({ getCampaignAudienceAction: vi.fn(), syncCampaignAudienceAction: vi.fn(), exportCampaignAudienceAction: vi.fn() }));
vi.mock("@/lib/actions/segment-campaigns", () => audienceActions);
vi.mock("@/lib/actions/workflow", () => ({ updateCampaignContentAction: vi.fn(), archiveCampaignAction: vi.fn(), recordBrevoAttemptAction: vi.fn() }));

const { LiveCampaignStudio } = await import("@/components/campaigns/live-campaign-studio");

const CLIENT = "ae0468cd-7573-4e09-b0a9-37de82bd659d";
const OLD = "07276215-34df-4588-8a48-4c5fb267a7f9";
const WEB = "3006fec2-d32b-4775-bb92-176f356f1e2d";
const SOFT = "e78597a2-9b76-4868-8bed-541548a01466";
const SEG_WEB = "595c8f7c-5e94-45e0-856c-f366018b28e0";
const SEG_SOFT = "fab2ff87-953c-4a98-9374-e41f26f5e25f";

function row(over: Partial<CampaignRow>): CampaignRow {
  return {
    id: OLD, client_id: CLIENT, analysis_id: null, name: "N", target_segment: "", campaign_goal: "Reactivate past clients", brand_tone: "Plain",
    subject_lines: ["Subject"], subject: "Subject", email_body: "Hello [[NRR_FIRSTNAME]],\n\nBody.", follow_up_email: "", call_to_action: "Reply", warnings: [],
    status: "draft", preparation: null, brevo_campaign_id: null, brevo_campaign_status: null, brevo_created_at: null, brevo_content_fingerprint: null,
    brevo_attempt: null, created_at: "2026-12-05T15:58:44Z", updated_at: "2026-12-05T16:10:34Z", segment_id: null, campaign_strategy: "", audience: null,
    ...over,
  } as CampaignRow;
}
const named = (d: DemoCampaignDraft, segmentName: string | null) => ({ ...d, segmentName: segmentName ?? undefined });
const old = named(campaignFromRow(row({ id: OLD, name: "Nexai Digital re-engagement: website refresh", target_segment: "Dormant website clients", email_body: "Hello [[NRR_FIRSTNAME]],\n\nOld website copy.", brevo_campaign_id: "3" }), "Nexai Digital"), null);
const web = named(campaignFromRow(row({ id: WEB, name: "nexai website reactivation (test mode)", target_segment: "Professional Website customers", segment_id: SEG_WEB, campaign_strategy: "Website refresh offer", email_body: "Hello [[NRR_FIRSTNAME]],\n\nWebsite customers copy.", created_at: "2026-12-05T18:11:06Z", updated_at: "2026-12-05T18:11:06Z" }), "Nexai Digital"), "Professional Website customers");
const soft = named(campaignFromRow(row({ id: SOFT, name: "Nexai Digital reactivation - custom software customers", target_segment: "Custom Business Software customers", segment_id: SEG_SOFT, campaign_strategy: "Software support review", email_body: "Hello [[NRR_FIRSTNAME]],\n\nSoftware customers copy.", created_at: "2026-12-05T18:11:12Z", updated_at: "2026-12-05T18:11:12Z" }), "Nexai Digital"), "Custom Business Software customers");

const FACTS = { [CLIENT]: { total: 200, verifiedEligible: 0, unverified: 200, ineligible: 0 } };
const SCENARIOS = [{ id: "nrr-02", name: "NRR 02 – AI Campaign Creator", label: "Tested", tone: "teal" as const }];
const studio = (drafts: DemoCampaignDraft[], facts = FACTS) => <ToastProvider><LiveCampaignStudio scenarios={SCENARIOS} drafts={drafts} factsByClient={facts} /></ToastProvider>;
const open = (id: string | null) => { nav.params = new URLSearchParams(id ? { draft: id } : {}); };

const audienceFor: Record<string, unknown> = {
  [WEB]: { linked: true, campaignName: web.campaignName, segmentId: SEG_WEB, segmentName: "Professional Website customers", segmentArchived: false, total: 70, eligible: 0, unverified: 70, ineligible: 0, suppressed: 0, excluded: 0, overlaps: [], lastExport: null, lastSync: null, syncConfigured: false, listName: "NRR | Nexai Digital | website | 3006fec2", folderName: "NRR | Nexai Digital" },
  [SOFT]: { linked: true, campaignName: soft.campaignName, segmentId: SEG_SOFT, segmentName: "Custom Business Software customers", segmentArchived: false, total: 50, eligible: 0, unverified: 50, ineligible: 0, suppressed: 0, excluded: 0, overlaps: [], lastExport: null, lastSync: null, syncConfigured: false, listName: "NRR | Nexai Digital | software | e78597a2", folderName: "NRR | Nexai Digital" },
  [OLD]: { linked: false, campaignName: old.campaignName },
};

beforeEach(() => {
  nav.refresh.mockReset(); open(null);
  audienceActions.getCampaignAudienceAction.mockReset();
  audienceActions.getCampaignAudienceAction.mockImplementation(async (id: string) => ({ ok: true, data: audienceFor[id] }));
});

const editorName = () => screen.getByTestId("campaign-name").textContent;
const listNames = () => within(screen.getByTestId("draft-list")).getAllByRole("link").map((a) => a.querySelector("span")?.textContent);

describe("Campaign Studio with several saved campaigns (live)", () => {
  it("lists every saved campaign for the client, newest first", () => {
    render(studio([old, web, soft]));
    expect(listNames()).toEqual([soft.campaignName, web.campaignName, old.campaignName]);
    expect(screen.getByText("3 saved across 1 client")).toBeInTheDocument();
  });

  it("opens each campaign directly by its link, with its own segment and audience counts", async () => {
    open(WEB);
    const { rerender } = render(studio([old, web, soft]));
    expect(editorName()).toBe(web.campaignName);
    expect(screen.getByTestId("linked-segment")).toHaveTextContent("Professional Website customers");
    expect(await screen.findByText(/Matching customers: 70/)).toBeInTheDocument();
    expect(audienceActions.getCampaignAudienceAction).toHaveBeenLastCalledWith(WEB);

    open(SOFT);
    rerender(studio([old, web, soft]));
    expect(editorName()).toBe(soft.campaignName);
    expect(screen.getByTestId("linked-segment")).toHaveTextContent("Custom Business Software customers");
    expect(await screen.findByText(/Matching customers: 50/)).toBeInTheDocument();
    expect(audienceActions.getCampaignAudienceAction).toHaveBeenLastCalledWith(SOFT);
  });

  it("switching back and forth keeps each campaign's own content and segment", () => {
    const { rerender } = render(studio([old, web, soft]));
    for (const [id, d, seg] of [[WEB, web, "Professional Website customers"], [SOFT, soft, "Custom Business Software customers"], [OLD, old, null], [WEB, web, "Professional Website customers"]] as const) {
      open(id);
      rerender(studio([old, web, soft]));
      expect(editorName()).toBe(d.campaignName);
      expect(screen.getByTestId("draft-editor")).toHaveTextContent(d.emailBody.split("\n\n")[1]);
      if (seg) expect(screen.getByTestId("linked-segment")).toHaveTextContent(seg);
      else expect(screen.queryByTestId("linked-segment")).toBeNull();
    }
  });

  it("keeps the older unsegmented campaign working, without an audience", async () => {
    open(OLD);
    render(studio([old, web, soft]));
    expect(editorName()).toBe(old.campaignName);
    expect(await screen.findByTestId("audience-unlinked")).toBeInTheDocument();
  });

  it("REGRESSION: a preserved studio picks up campaigns saved elsewhere and opens the requested one, never the old default", async () => {
    // First visit: only the older campaign existed.
    open(null);
    const { rerender } = render(studio([old]));
    expect(editorName()).toBe(old.campaignName);

    // Two campaigns are saved on Customer Databases; "Open in Campaign Studio" links to the first.
    // The preserved page re-renders with the URL first, before the fresh server data arrives.
    open(WEB);
    rerender(studio([old]));
    expect(screen.queryByTestId("campaign-name")).toBeNull(); // never the old campaign instead
    expect(screen.queryByTestId("draft-opening") ?? screen.queryByTestId("draft-missing")).toBeInTheDocument();
    await waitFor(() => expect(nav.refresh).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("campaign-name")).toBeNull();

    // The refresh delivers the latest server data: all three campaigns, the requested one open.
    rerender(studio([old, web, soft]));
    expect(editorName()).toBe(web.campaignName);
    expect(listNames()).toHaveLength(3);
    expect(screen.getByTestId("linked-segment")).toHaveTextContent("Professional Website customers");
    expect(await screen.findByText(/Matching customers: 70/)).toBeInTheDocument();
    expect(screen.queryByTestId("audience-unlinked")).toBeNull();

    // Opening the second one works too, without another refresh.
    open(SOFT);
    rerender(studio([old, web, soft]));
    expect(editorName()).toBe(soft.campaignName);
    expect(nav.refresh).toHaveBeenCalledTimes(1);
  });

  it("says a campaign isn't available (after one refresh) instead of opening a different one", async () => {
    open("99999999-9999-4999-8999-999999999999");
    render(studio([old, web]));
    expect(await screen.findByTestId("draft-missing")).toBeInTheDocument();
    expect(screen.queryByTestId("campaign-name")).toBeNull();
    expect(nav.refresh).toHaveBeenCalledTimes(1);
    expect(listNames()).toHaveLength(2);
  });

  it("a full page reload (fresh mount) shows the same campaigns and the requested one", () => {
    open(SOFT);
    render(studio([old, web, soft]));
    expect(editorName()).toBe(soft.campaignName);
    expect(listNames()).toHaveLength(3);
    expect(nav.refresh).not.toHaveBeenCalled();
  });
});

describe("live campaign backend sync", () => {
  it("adds new server campaigns, keeps newer local edits and hides discarded ones", async () => {
    const backend = createLiveCampaignBackend([old], FACTS);
    const listener = vi.fn();
    backend.subscribe(listener);
    expect(backend.sync([old, web, soft], FACTS)).toBe(true);
    expect(backend.getSnapshot().map((d) => d.id)).toEqual([SOFT, WEB, OLD]);
    expect(listener).toHaveBeenCalledTimes(1);
    // Same data again: nothing changes (idempotent).
    expect(backend.sync([old, web, soft], FACTS)).toBe(false);

    // A local edit newer than stale server data survives; a newer server copy wins.
    const edited = { ...web, emailBody: "Edited here", updatedAt: "2026-12-05T19:00:00Z" };
    backend.recordResult(web, edited);
    backend.sync([old, web, soft], FACTS);
    expect(backend.getSnapshot().find((d) => d.id === WEB)!.emailBody).toBe("Edited here");
    const server = { ...web, emailBody: "Server copy", updatedAt: "2026-12-05T20:00:00Z" };
    backend.sync([old, server, soft], FACTS);
    expect(backend.getSnapshot().find((d) => d.id === WEB)!.emailBody).toBe("Server copy");

    // A campaign the server no longer lists disappears.
    backend.sync([web, soft], FACTS);
    expect(backend.getSnapshot().map((d) => d.id)).not.toContain(OLD);
    // Facts follow the server too.
    const facts2 = { [CLIENT]: { total: 201, verifiedEligible: 1, unverified: 200, ineligible: 0 } };
    backend.sync([web, soft], facts2, { notify: false });
    expect(backend.facts(web).database.total).toBe(201);
  });

  it("a campaign discarded here stays hidden even if stale server data still lists it", async () => {
    const { archiveCampaignAction } = await import("@/lib/actions/workflow");
    vi.mocked(archiveCampaignAction).mockResolvedValue({ ok: true, data: undefined } as never);
    const backend = createLiveCampaignBackend([old, web], FACTS);
    await act(() => backend.discard(old));
    backend.sync([old, web], FACTS);
    expect(backend.getSnapshot().map((d) => d.id)).toEqual([WEB]);
  });
});
