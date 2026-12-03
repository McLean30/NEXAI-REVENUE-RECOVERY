import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "@/components/ui/toast";
import type { ContactListRow } from "@/lib/contacts/types";

/* The bulk eligibility review screen, with the Server Actions stubbed. */

const calls: { name: string; input: Record<string, unknown> }[] = [];
let previewData = {
  selected: 3, apply: 2, unchanged: 0, by_outcome: { apply: 2, flag_no_purchase_history: 1 },
  not_applied: [{ id: "c3", name: "Cara Cole", email: "cara@review.example", phone: null, outcome: "flag_no_purchase_history" }],
};

vi.mock("@/lib/actions/contacts", () => ({
  previewEligibilityBatchAction: async (input: Record<string, unknown>) => { calls.push({ name: "preview", input }); return { ok: true, data: previewData }; },
  applyEligibilityBatchAction: async (input: Record<string, unknown>) => { calls.push({ name: "apply", input }); return { ok: true, data: { batch_id: "b", applied: 2 } }; },
}));

const { BulkReview } = await import("@/components/contacts/bulk-review");

const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
const rows: ContactListRow[] = ["Ava Ash", "Ben Birch", "Cara Cole"].map((n, i) => ({
  id: ids[i], email: `${n.split(" ")[0].toLowerCase()}@review.example`, first_name: n.split(" ")[0], last_name: n.split(" ")[1],
  customer_reference: null, previous_service: i < 2 ? "Boiler service" : null, previous_category: null, last_purchase_date: null,
  effective_eligibility: "unknown", marketing_eligible: false, last_marketing_contact_at: null, followups_stopped: false,
}));

function setup(canApply = true, totalMatching = 3) {
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <BulkReview clientId="44444444-4444-4444-8444-444444444444" clientName="Fictional Plumbing Ltd" rows={rows} totalMatching={totalMatching}
        filters={{ eligibility: ["unknown"] }} search="" filterSummary="Unknown" canApply={canApply} />
    </ToastProvider>,
  );
  return user;
}

async function fillSoftOptIn(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Select this page" }));
  await user.click(screen.getByLabelText(/Soft opt-in \(existing customers\)/));
  await user.type(screen.getByLabelText("Where the evidence is held"), "Booking system sales records");
  for (const label of [/collected during a sale/, /clear, simple chance to refuse/, /similar products or services\./, /has refused or opted out/, /reviewed the evidence/]) {
    await user.click(screen.getByRole("checkbox", { name: label }));
  }
}

beforeEach(() => {
  calls.length = 0;
  previewData = { ...previewData };
});

describe("bulk eligibility review", () => {
  it("previews, shows held-back contacts, and applies only after the owner types the exact count", async () => {
    const user = setup();
    await fillSoftOptIn(user);
    expect(screen.getByText("3 selected")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Preview the change for 3 contacts/ }));
    expect((await screen.findAllByText(/No purchase recorded/)).length).toBeGreaterThan(0);
    expect(calls[0].input).toMatchObject({ selection: { mode: "ids" }, change: { action: "record_evidence", route: "soft_opt_in", confirmed_by_owner: false } });

    const apply = screen.getByRole("button", { name: /Apply to 2 contacts/ });
    expect(apply).toBeDisabled();
    await user.click(screen.getByLabelText(/As the owner, I confirm/));
    await user.type(screen.getByLabelText("Type 2 to confirm"), "3");
    expect(apply).toBeDisabled();
    await user.clear(screen.getByLabelText("Type 2 to confirm"));
    await user.type(screen.getByLabelText("Type 2 to confirm"), "2");
    expect(apply).toBeEnabled();
    await user.click(apply);
    expect(calls.at(-1)).toMatchObject({ name: "apply", input: { expectedCount: 2, change: { confirmed_by_owner: true } } });
  });

  it("drops the preview when the evidence changes after previewing", async () => {
    const user = setup();
    await fillSoftOptIn(user);
    await user.click(screen.getByRole("button", { name: /Preview the change/ }));
    await screen.findByRole("heading", { name: /Preview and confirm/ });
    await user.type(screen.getByLabelText("Evidence reference"), "Export 2024");
    expect(screen.queryByRole("heading", { name: /Preview and confirm/ })).not.toBeInTheDocument();
  });

  it("removes flagged contacts from the selection on request", async () => {
    previewData = { ...previewData, not_applied: [{ id: ids[2], name: "Cara Cole", email: "cara@review.example", phone: null, outcome: "flag_no_purchase_history" }] };
    const user = setup();
    await fillSoftOptIn(user);
    await user.click(screen.getByRole("button", { name: /Preview the change/ }));
    await user.click(await screen.findByRole("button", { name: "Remove them from the selection" }));
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    expect(screen.getByLabelText("Select Cara Cole")).not.toBeChecked();
  });

  it("lets a large filtered group be selected with individual exclusions", async () => {
    const user = setup(true, 1200);
    await user.click(screen.getByRole("button", { name: "Select all 1,200 matching" }));
    await user.click(screen.getByLabelText("Select Ben Birch"));
    expect(screen.getByText(/1,199 selected/)).toBeInTheDocument();
    await fillSoftOptInWithoutPageToggle(user);
    await user.click(screen.getByRole("button", { name: /Preview the change for 1,199 contacts/ }));
    expect(calls[0].input).toMatchObject({ selection: { mode: "filter", filters: { eligibility: ["unknown"] }, exclude_ids: [ids[1]] } });
  });

  it("does not offer apply to non-owners", async () => {
    const user = setup(false);
    await fillSoftOptIn(user);
    await user.click(screen.getByRole("button", { name: /Preview the change/ }));
    expect(await screen.findByText(/Only the owner can apply/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Apply to/ })).not.toBeInTheDocument();
  });
});

async function fillSoftOptInWithoutPageToggle(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByLabelText(/Soft opt-in \(existing customers\)/));
  await user.type(screen.getByLabelText("Where the evidence is held"), "Booking system sales records");
  for (const label of [/collected during a sale/, /clear, simple chance to refuse/, /similar products or services\./, /has refused or opted out/, /reviewed the evidence/]) {
    await user.click(screen.getByRole("checkbox", { name: label }));
  }
}
