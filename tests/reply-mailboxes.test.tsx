import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { StaffAccess } from "@/lib/auth/resolve-access";
import type { ReplyMailbox } from "@/lib/replies/mailboxes";

/* Registering client campaign reply mailboxes (owner/admin). Fictional data only. */

const CLIENT = "fb821ff1-cf58-4a79-879e-ac7554fd042c";
const MAILBOX = "22222222-2222-4222-8222-222222222222";
const state: { access: StaffAccess; result: { data: unknown; error: { code: string; message?: string } | null }; calls: { name: string; args: unknown }[] } =
  { access: { status: "unauthenticated" }, result: { data: {}, error: null }, calls: [] };
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<object>()), IS_LIVE_MODE: true, IS_DEMO_MODE: false }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/staff", async (orig) => ({ ...(await orig<object>()), getStaffAccess: async () => state.access }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc: (name: string, args: unknown) => { state.calls.push({ name, args }); return Promise.resolve(state.result); } }),
}));
const staff = (role: "owner" | "admin" | "operator" | "viewer"): StaffAccess => ({ status: "staff", staff: { userId: "u", fullName: "T", email: "t@nexai.test", role } });
const { registerReplyMailboxAction, changeReplyMailboxAction } = await import("@/lib/actions/reply-mailboxes");

beforeEach(() => { state.access = staff("owner"); state.result = { data: {}, error: null }; state.calls = []; });

describe("mailbox actions", () => {
  it("register: owner/admin only; the database generates the secret token", async () => {
    expect(await registerReplyMailboxAction({ clientId: CLIENT, label: "Campaign replies", replyAddress: " Replies@ExamplePlumbing.test " })).toEqual({ ok: true });
    expect(state.calls).toEqual([{ name: "nrr_register_reply_mailbox", args: { p_client_id: CLIENT, p_label: "Campaign replies", p_reply_address: "replies@exampleplumbing.test" } }]);
    for (const role of ["operator", "viewer"] as const) {
      state.access = staff(role);
      expect(await registerReplyMailboxAction({ clientId: CLIENT, label: "x", replyAddress: "a@b.test" })).toMatchObject({ ok: false, code: "forbidden" });
    }
    expect(state.calls).toHaveLength(1);
  });
  it("register: validates input and reports a mailbox already registered", async () => {
    expect(await registerReplyMailboxAction({ clientId: CLIENT, label: "x", replyAddress: "not-an-address" })).toMatchObject({ ok: false, code: "invalid" });
    expect(await registerReplyMailboxAction({ clientId: CLIENT, label: "x", replyAddress: "replies+tag@b.test" })).toMatchObject({ ok: false, code: "invalid" });
    expect(await registerReplyMailboxAction({ clientId: CLIENT, label: "x", replyAddress: "a@b.test", route_token: "chosen" })).toMatchObject({ ok: false, code: "invalid" });
    state.result = { data: null, error: { code: "23505" } };
    expect(await registerReplyMailboxAction({ clientId: CLIENT, label: "x", replyAddress: "a@b.test" })).toMatchObject({ ok: false, message: "That mailbox address is already registered." });
  });
  it("pause / resume / retire / new address", async () => {
    await changeReplyMailboxAction({ clientId: CLIENT, mailboxId: MAILBOX, change: "paused" });
    await changeReplyMailboxAction({ clientId: CLIENT, mailboxId: MAILBOX, change: "rotate" });
    expect(state.calls).toEqual([
      { name: "nrr_set_reply_mailbox_status", args: { p_mailbox_id: MAILBOX, p_status: "paused" } },
      { name: "nrr_rotate_reply_mailbox", args: { p_mailbox_id: MAILBOX } },
    ]);
    expect(await changeReplyMailboxAction({ clientId: CLIENT, mailboxId: MAILBOX, change: "delete" })).toMatchObject({ ok: false, code: "invalid" });
  });
});

describe("Campaign reply mailboxes card", async () => {
  vi.doMock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
  vi.doMock("@/lib/actions/reply-mailboxes", () => ({ registerReplyMailboxAction: vi.fn(async () => ({ ok: true })), changeReplyMailboxAction: vi.fn(async () => ({ ok: true })) }));
  vi.resetModules();
  const { ReplyMailboxesCard } = await import("@/components/clients/reply-mailboxes");
  const { ToastProvider } = await import("@/components/ui/toast");
  const actions = await import("@/lib/actions/reply-mailboxes");
  const mailbox: ReplyMailbox = {
    id: MAILBOX, label: "Campaign replies", replyAddress: "replies@exampleplumbing.test", status: "active", lastMessageAt: null, createdAt: "2026-12-06T10:00:00Z",
    forwardingAddress: "replies+0123456789abcdef0123456789abcdef@capture.nexai.test",
  };

  it("shows the forwarding address and management to the owner", async () => {
    render(<ToastProvider><ReplyMailboxesCard clientId={CLIENT} mailboxes={[mailbox]} canManage captureConfigured /></ToastProvider>);
    expect(screen.getByTestId("forwarding-address")).toHaveTextContent(mailbox.forwardingAddress!);
    fireEvent.click(screen.getByRole("button", { name: "Add mailbox" }));
    fireEvent.change(within(screen.getByTestId("add-mailbox")).getByLabelText(/reply mailbox address/), { target: { value: "replies@second.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Register" }));
    await waitFor(() => expect(actions.registerReplyMailboxAction).toHaveBeenCalledWith({ clientId: CLIENT, label: "Campaign replies", replyAddress: "replies@second.test" }));
    fireEvent.click(screen.getByRole("button", { name: "New address" }));
    fireEvent.click(screen.getByRole("button", { name: "Issue new address" }));
    await waitFor(() => expect(actions.changeReplyMailboxAction).toHaveBeenCalledWith({ clientId: CLIENT, mailboxId: MAILBOX, change: "rotate" }));
  });

  it("other staff see the mailbox but not its secret forwarding address or controls", () => {
    render(<ToastProvider><ReplyMailboxesCard clientId={CLIENT} mailboxes={[{ ...mailbox, forwardingAddress: null }]} canManage={false} captureConfigured /></ToastProvider>);
    expect(screen.getByTestId("mailbox-row")).toHaveTextContent("replies@exampleplumbing.test");
    expect(screen.queryByTestId("forwarding-address")).toBeNull();
    expect(screen.queryByRole("button", { name: /Add mailbox|Pause|Retire|New address/ })).toBeNull();
  });
});
