import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ClientForm } from "@/components/clients/client-form";
import { ToastProvider } from "@/components/ui/toast";
import type { ClientRepository } from "@/lib/data/client-repository";
import type { Client, ClientInput } from "@/lib/types/domain";
import { DEMO_CLIENTS } from "@/lib/demo/seed";
import { pushMock } from "./setup";

function makeRepo(): ClientRepository & { create: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> } {
  const asClient = (id: string, input: ClientInput): Client => ({
    ...input, id, createdAt: "", updatedAt: "", archivedAt: null, statusBeforeArchive: null,
  });
  return {
    create: vi.fn(async (input: ClientInput) => asClient("new-id", input)),
    update: vi.fn(async (id: string, input: ClientInput) => asClient(id, input)),
    archive: vi.fn(),
    restore: vi.fn(),
  };
}

function renderForm(props: { client?: Client } = {}) {
  const repo = makeRepo();
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <ClientForm repository={repo} {...props} />
    </ToastProvider>,
  );
  return { repo, user };
}

beforeEach(() => pushMock.mockClear());

describe("ClientForm", () => {
  it("shows an error summary and field errors when submitted empty", async () => {
    const { repo, user } = renderForm();
    await user.click(screen.getByRole("button", { name: "Add client" }));

    const summary = await screen.findByText(/please fix 6 problems before saving/i);
    expect(summary).toBeInTheDocument();
    expect(screen.getByLabelText(/business name/i)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Enter the business name")).toBeInTheDocument();
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("validates a field when the user leaves it", async () => {
    const { user } = renderForm();
    const email = screen.getByLabelText(/contact email/i);
    await user.type(email, "owner@realcompany.co.uk");
    await user.tab();
    expect(await screen.findByText(/use a fictional address/i, { selector: "p[role=alert]" })).toBeInTheDocument();
    expect(email).toHaveAttribute("aria-invalid", "true");
  });

  it("creates a client with valid fictional details and opens its page", async () => {
    const { repo, user } = renderForm();
    await user.type(screen.getByLabelText(/business name/i), "Fernbrook Florists");
    await user.selectOptions(screen.getByLabelText(/^industry/i), "Retail");
    await user.type(screen.getByLabelText(/main contact name/i), "Jo Fern");
    await user.type(screen.getByLabelText(/contact email/i), "jo@fernbrook.example");
    await user.type(screen.getByLabelText(/agreed commission/i), "6");
    await user.type(screen.getByLabelText(/services offered/i), "Bouquets, Weddings");
    await user.click(screen.getByLabelText(/i confirm these details are fictional/i));
    await user.click(screen.getByRole("button", { name: "Add client" }));

    await vi.waitFor(() => expect(repo.create).toHaveBeenCalledTimes(1));
    expect(repo.create.mock.calls[0][0]).toMatchObject({
      businessName: "Fernbrook Florists",
      industry: "Retail",
      contactEmail: "jo@fernbrook.example",
      commissionRate: 6,
      servicesOffered: ["Bouquets", "Weddings"],
      status: "prospect",
    });
    await vi.waitFor(() => expect(pushMock).toHaveBeenCalledWith("/clients/new-id"));
    expect(await screen.findByText("Client added")).toBeInTheDocument();
  });

  it("pre-fills an existing client and saves edits through update()", async () => {
    const client = DEMO_CLIENTS[0];
    const { repo, user } = renderForm({ client });
    const name = screen.getByLabelText(/business name/i);
    expect(name).toHaveValue(client.businessName);

    await user.clear(name);
    await user.type(name, "ABC Plumbing & Heating Ltd");
    await user.click(screen.getByLabelText(/i confirm these details are fictional/i));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await vi.waitFor(() => expect(repo.update).toHaveBeenCalledTimes(1));
    expect(repo.update.mock.calls[0][0]).toBe(client.id);
    expect(repo.update.mock.calls[0][1]).toMatchObject({ businessName: "ABC Plumbing & Heating Ltd", commissionRate: 10 });
  });

  it("locks the status field for archived clients", () => {
    renderForm({ client: DEMO_CLIENTS[4] });
    const status = screen.getByLabelText(/client status/i);
    expect(status).toBeDisabled();
    expect(within(status).getByRole("option", { name: "Archived" })).toBeInTheDocument();
  });
});
