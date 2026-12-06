import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { StaffAccess } from "@/lib/auth/resolve-access";
import { brevoItemReports, summaryFromRpc, DELETION_NOTICE_KEY, type ClientDeletionReport } from "@/lib/clients/deletion";
import { buildNrr07Body, parseNrr07Response } from "@/lib/integrations/nrr07-brevo-cleanup";

/*
 * Permanent client deletion: owner/admin only, exact-name confirmation, one
 * database call that deletes everything (tested in SQL), then optional Brevo
 * clean-up whose results are reported only as Make.com confirms them.
 * Fictional data only.
 */

const CLIENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RPC_SUMMARY = {
  client_id: CLIENT, business_name: "Deletion Test Ltd", status: "active",
  counts: { contacts: 12, imports: 1, eligibility_reviews: 1, suppressions: 1, segments: 2, analyses: 1, campaigns: 3, replies: 2, lead_actions: 1, inbound_messages: 0, revenue_entries: 2 },
  revenue: { sales_pence: 500000, commission_pence: 50000 },
  brevo: { draft_campaigns: [{ brevo_campaign_id: "57", campaign_name: "Website refresh", brevo_status: "draft" }], lists: [{ list_id: 41, list_name: "NRR | Deletion Test Ltd | Website", campaign_name: "Website refresh" }] },
};
const RPC_DELETED = { deleted: true, business_name: "Deletion Test Ltd", counts: { contacts: 12, campaigns: 3, replies: 2, revenue_entries: 2 }, brevo: RPC_SUMMARY.brevo };

const state: { access: StaffAccess; rpc: Record<string, { data: unknown; error: { code: string; message?: string } | null }>; calls: { name: string; args: unknown }[] } =
  { access: { status: "unauthenticated" }, rpc: {}, calls: [] };
const revalidate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<object>()), IS_LIVE_MODE: true, IS_DEMO_MODE: false }));
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));
vi.mock("@/lib/auth/staff", async (orig) => ({ ...(await orig<object>()), getStaffAccess: async () => state.access }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    rpc: (name: string, args: unknown) => { state.calls.push({ name, args }); return Promise.resolve(state.rpc[name] ?? { data: null, error: null }); },
  }),
}));
const staff = (role: "owner" | "admin" | "operator" | "viewer"): StaffAccess => ({ status: "staff", staff: { userId: "u", fullName: "T", email: "t@nexai.test", role } });
const actions = await import("@/lib/actions/client-deletion");

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  state.access = staff("owner"); state.rpc = {}; state.calls = []; revalidate.mockReset();
  fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  delete process.env.MAKE_NRR07_WEBHOOK_URL;
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.MAKE_NRR07_WEBHOOK_URL; });

describe("deletion summary", () => {
  it("is owner/admin only", async () => {
    for (const role of ["operator", "viewer"] as const) {
      state.access = staff(role);
      expect(await actions.getClientDeletionSummaryAction(CLIENT)).toMatchObject({ ok: false, code: "forbidden" });
    }
    expect(state.calls).toHaveLength(0);
    state.access = staff("admin");
    state.rpc.nrr_client_deletion_summary = { data: RPC_SUMMARY, error: null };
    expect((await actions.getClientDeletionSummaryAction(CLIENT)).ok).toBe(true);
  });
  it("returns counts, totals and the Brevo items, and says when the client is already gone", async () => {
    state.rpc.nrr_client_deletion_summary = { data: RPC_SUMMARY, error: null };
    const r = await actions.getClientDeletionSummaryAction(CLIENT);
    expect(r).toMatchObject({ ok: true, data: { businessName: "Deletion Test Ltd", counts: { contacts: 12, campaigns: 3, replies: 2, revenueEntries: 2 }, salesPence: 500000, commissionPence: 50000, brevoCleanupAvailable: false,
      brevo: { folderName: "NRR | Deletion Test Ltd", lists: [{ listId: "41" }], drafts: [{ brevoCampaignId: "57" }] } } });
    state.rpc.nrr_client_deletion_summary = { data: null, error: null };
    expect(await actions.getClientDeletionSummaryAction(CLIENT)).toMatchObject({ ok: false, code: "not_found" });
    expect(await actions.getClientDeletionSummaryAction("not-a-uuid")).toMatchObject({ ok: false, code: "not_found" });
  });
});

describe("deleting a client", () => {
  const input = { clientId: CLIENT, confirmName: "Deletion Test Ltd", cleanupBrevo: false };

  it("calls the single transactional delete with the typed name and refreshes every page", async () => {
    state.rpc.nrr_delete_client = { data: RPC_DELETED, error: null };
    const r = await actions.deleteClientAction(input);
    expect(state.calls).toEqual([{ name: "nrr_delete_client", args: { p_client_id: CLIENT, p_confirm_name: "Deletion Test Ltd" } }]);
    expect(revalidate).toHaveBeenCalledWith("/", "layout");
    expect(r).toMatchObject({ ok: true, data: { businessName: "Deletion Test Ltd", deleted: { contacts: 12 }, brevo: { cleanup: "not_requested" } } });
    // Nothing in Brevo is claimed deleted: both items are left for manual removal.
    if (r.ok) expect(r.data.brevo.items.map((i) => i.status)).toEqual(["manual", "manual"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is refused for non-admins, and maps database refusals without deleting", async () => {
    state.access = staff("operator");
    expect(await actions.deleteClientAction(input)).toMatchObject({ ok: false, code: "forbidden" });
    expect(state.calls).toHaveLength(0);
    state.access = staff("owner");
    for (const [code, expected] of [["22023", "name_mismatch"], ["P0002", "not_found"], ["42501", "forbidden"], ["PGRST202", "not_ready"], ["XX000", "error"]] as const) {
      state.rpc.nrr_delete_client = { data: null, error: { code, message: "Another client's records refer to this client" } };
      expect(await actions.deleteClientAction(input)).toMatchObject({ ok: false, code: expected });
    }
    state.rpc.nrr_delete_client = { data: null, error: { code: "P0001", message: "Another client's records refer to this client, so nothing was deleted." } };
    expect(await actions.deleteClientAction(input)).toMatchObject({ ok: false, code: "refused", message: expect.stringMatching(/nothing was deleted/) });
    expect(revalidate).not.toHaveBeenCalled();
    expect(await actions.deleteClientAction({ clientId: CLIENT, cleanupBrevo: false })).toMatchObject({ ok: false, code: "invalid" });
  });

  it("a repeated request after success reports that the client is already gone", async () => {
    state.rpc.nrr_delete_client = { data: RPC_DELETED, error: null };
    expect((await actions.deleteClientAction(input)).ok).toBe(true);
    state.rpc.nrr_delete_client = { data: null, error: { code: "P0002" } };
    expect(await actions.deleteClientAction(input)).toMatchObject({ ok: false, code: "not_found" });
  });

  it("asks NRR 07 only when requested and configured, and reports only what Brevo confirmed", async () => {
    state.rpc.nrr_delete_client = { data: RPC_DELETED, error: null };
    // Requested but not configured: nothing sent, everything manual.
    let r = await actions.deleteClientAction({ ...input, cleanupBrevo: true });
    expect(r).toMatchObject({ ok: true, data: { brevo: { cleanup: "not_configured" } } });
    expect(fetchMock).not.toHaveBeenCalled();

    process.env.MAKE_NRR07_WEBHOOK_URL = "https://hook.eu1.make.com/n6";
    fetchMock.mockImplementation(async (_u: unknown, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      return new Response(JSON.stringify({ ok: true, cleanup_id: body.cleanup_id, results: [{ type: "list", id: "41", outcome: "deleted" }] }), { status: 200 });
    });
    r = await actions.deleteClientAction({ ...input, cleanupBrevo: true });
    const sent = JSON.parse((fetchMock.mock.calls[0] as [URL, RequestInit])[1].body as string);
    expect(sent).toMatchObject({ contract: "nrr07.brevo_cleanup.v1", folder_name: "NRR | Deletion Test Ltd", lists: [{ list_id: "41" }], draft_campaigns: [{ brevo_campaign_id: "57" }], delete_contacts: false, delete_sent_or_scheduled_campaigns: false });
    expect(JSON.stringify(sent)).not.toMatch(/@/);
    expect(r).toMatchObject({ ok: true, data: { brevo: { cleanup: "requested", items: [{ type: "list", id: "41", status: "deleted" }, { type: "draft_campaign", id: "57", status: "unconfirmed" }] } } });

    // Make.com failing never turns into a "deleted" claim; NRR data is already gone either way.
    fetchMock.mockResolvedValue(new Response("down", { status: 503 }));
    r = await actions.deleteClientAction({ ...input, cleanupBrevo: true });
    expect(r).toMatchObject({ ok: true, data: { brevo: { cleanup: "failed" } } });
    if (r.ok) expect(r.data.brevo.items.every((i) => i.status === "manual")).toBe(true);
  });
});

describe("helpers", () => {
  it("parses NRR 07 answers strictly", () => {
    expect(parseNrr07Response('{"ok":true,"cleanup_id":"c1","results":[{"type":"list","id":41,"outcome":"deleted"},{"type":"x","id":"1","outcome":"deleted"},{"type":"draft_campaign","id":"57","outcome":"maybe"}]}', "c1"))
      .toEqual({ ok: true, value: [{ type: "list", id: "41", outcome: "deleted", detail: null }] });
    expect(parseNrr07Response('{"ok":true,"cleanup_id":"other","results":[]}', "c1")).toMatchObject({ ok: false });
    expect(parseNrr07Response('{"ok":false,"results":[]}', "c1")).toMatchObject({ ok: false });
    expect(parseNrr07Response("Accepted", "c1")).toMatchObject({ ok: false });
    expect(buildNrr07Body({ cleanupId: "c1", folderName: "F", listIds: [], draftIds: [] })).toMatchObject({ delete_contacts: false, delete_folder_only_if_empty: true });
  });
  it("maps the summary and Brevo outcomes", () => {
    const s = summaryFromRpc(RPC_SUMMARY, true)!;
    expect(s.brevo.folderName).toBe("NRR | Deletion Test Ltd");
    expect(brevoItemReports(s.brevo, null).map((i) => i.status)).toEqual(["manual", "manual"]);
    expect(brevoItemReports(s.brevo, [{ type: "draft_campaign", id: "57", outcome: "skipped", detail: "sent" }]).map((i) => i.status)).toEqual(["unconfirmed", "skipped"]);
    expect(summaryFromRpc(null, false)).toBeNull();
  });
});

/* -------------------------------------------------------------------- UI */

const ui = vi.hoisted(() => ({ getClientDeletionSummaryAction: vi.fn(), deleteClientAction: vi.fn() }));
const nav = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));

describe("Delete client dialog", async () => {
  vi.doMock("@/lib/actions/client-deletion", () => ui);
  vi.doMock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: nav.replace, refresh: nav.refresh, back: vi.fn(), prefetch: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
  vi.resetModules();
  const { DeleteClientButton, DeletedClientNotice } = await import("@/components/clients/delete-client");
  const { ToastProvider: Toasts } = await import("@/components/ui/toast");
  const summary = summaryFromRpc(RPC_SUMMARY, false)!;

  beforeEach(() => { ui.getClientDeletionSummaryAction.mockReset(); ui.deleteClientAction.mockReset(); nav.replace.mockReset(); nav.refresh.mockReset(); window.sessionStorage.clear(); });

  it("shows the counts and Brevo items, and only enables deletion once the exact name is typed", async () => {
    ui.getClientDeletionSummaryAction.mockResolvedValue({ ok: true, data: summary });
    render(<Toasts><DeleteClientButton clientId={CLIENT} businessName="Deletion Test Ltd" /></Toasts>);
    fireEvent.click(screen.getByTestId("delete-client"));
    expect(await screen.findByTestId("delete-summary")).toHaveTextContent("Customer records12");
    expect(screen.getByTestId("delete-summary")).toHaveTextContent("Campaigns3");
    expect(screen.getByText(/£5,000\.00 of recovered sales and £500\.00 of commission/)).toBeInTheDocument();
    expect(screen.getByTestId("delete-brevo")).toHaveTextContent("Contact list 41");
    expect(screen.getByTestId("delete-brevo")).toHaveTextContent("Draft campaign 57");
    expect(screen.getByTestId("delete-brevo")).toHaveTextContent(/remove these in Brevo yourself/);
    const confirm = screen.getByRole("button", { name: "Delete permanently" }) as HTMLButtonElement;
    const box = screen.getByLabelText(/to confirm/);
    expect(confirm.disabled).toBe(true);
    fireEvent.change(box, { target: { value: "deletion test ltd" } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(box, { target: { value: "Deletion Test Ltd" } });
    expect(confirm.disabled).toBe(false);

    const report: ClientDeletionReport = { businessName: "Deletion Test Ltd", deleted: { contacts: 12, campaigns: 3, replies: 2, revenue_entries: 2 },
      brevo: { cleanup: "not_requested", folderName: "NRR | Deletion Test Ltd", items: brevoItemReports(summary.brevo, null) } };
    ui.deleteClientAction.mockResolvedValue({ ok: true, data: report });
    fireEvent.click(confirm);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/clients"));
    expect(ui.deleteClientAction).toHaveBeenCalledWith({ clientId: CLIENT, confirmName: "Deletion Test Ltd", cleanupBrevo: false });
    expect(nav.refresh).toHaveBeenCalled();
    expect(JSON.parse(window.sessionStorage.getItem(DELETION_NOTICE_KEY)!)).toMatchObject({ businessName: "Deletion Test Ltd" });
  });

  it("keeps the client when deletion fails, and says why", async () => {
    ui.getClientDeletionSummaryAction.mockResolvedValue({ ok: true, data: summary });
    ui.deleteClientAction.mockResolvedValue({ ok: false, code: "error", message: "The client couldn't be deleted. Nothing was changed." });
    render(<Toasts><DeleteClientButton clientId={CLIENT} businessName="Deletion Test Ltd" /></Toasts>);
    fireEvent.click(screen.getByTestId("delete-client"));
    fireEvent.change(await screen.findByLabelText(/to confirm/), { target: { value: "Deletion Test Ltd" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
    expect(await screen.findByText(/Nothing was changed/)).toBeInTheDocument();
    expect(nav.replace).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(DELETION_NOTICE_KEY)).toBeNull();
  });

  it("explains a refused summary (for example a non-admin) without offering deletion", async () => {
    ui.getClientDeletionSummaryAction.mockResolvedValue({ ok: false, code: "forbidden", message: "Only the owner or an admin can delete a client." });
    render(<Toasts><DeleteClientButton clientId={CLIENT} businessName="Deletion Test Ltd" /></Toasts>);
    fireEvent.click(screen.getByTestId("delete-client"));
    expect(await screen.findByTestId("delete-load-error")).toHaveTextContent("Only the owner or an admin");
    expect((screen.getByRole("button", { name: "Delete permanently" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("the Clients page notice lists what to remove in Brevo, and never claims unconfirmed deletions", () => {
    const report: ClientDeletionReport = { businessName: "Deletion Test Ltd", deleted: { contacts: 12, campaigns: 3, replies: 2, revenue_entries: 2 },
      brevo: { cleanup: "requested", folderName: "NRR | Deletion Test Ltd", items: brevoItemReports(summary.brevo, [{ type: "list", id: "41", outcome: "deleted", detail: null }]) } };
    window.sessionStorage.setItem(DELETION_NOTICE_KEY, JSON.stringify(report));
    render(<DeletedClientNotice />);
    expect(screen.getByTestId("deleted-client-notice")).toHaveTextContent("Deletion Test Ltd was permanently deleted");
    expect(screen.getByTestId("deleted-client-notice")).toHaveTextContent("Removed 12 customer records, 3 campaigns");
    expect(document.querySelector('[data-status="deleted"]')).toHaveTextContent("Deleted in Brevo (confirmed)");
    expect(document.querySelector('[data-status="unconfirmed"]')).toHaveTextContent("Not confirmed: check in Brevo");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("deleted-client-notice")).toBeNull();
  });
});
