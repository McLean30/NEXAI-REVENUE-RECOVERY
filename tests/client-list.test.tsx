import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ClientList } from "@/components/clients/client-list";
import { demoClientStore } from "@/lib/data/demo-client-store";
import { DemoClientDataProvider, LiveClientDataProvider } from "@/lib/data/client-data";
import { DEMO_CLIENTS } from "@/lib/demo/seed";
import { DEMO_CLIENT_IDS } from "@/lib/demo/seed";

beforeEach(() => demoClientStore.reset());

/** Client names in the desktop table (one row per visible client). */
function tableNames() {
  const table = screen.getByRole("table", { name: /clients/i });
  return within(table)
    .queryAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("link")[0].textContent);
}

describe("ClientList", () => {
  it("lists current clients and hides archived ones by default", () => {
    render(<DemoClientDataProvider><ClientList /></DemoClientDataProvider>);
    expect(tableNames()).toHaveLength(4);
    expect(tableNames()).not.toContain("Kestrel Auto Care");
    expect(screen.getByText(/showing/i)).toHaveTextContent("Showing 4 of 5 clients");
  });

  it("searches clients", async () => {
    const user = userEvent.setup();
    render(<DemoClientDataProvider><ClientList /></DemoClientDataProvider>);
    await user.type(screen.getByRole("searchbox", { name: /search clients/i }), "dental");
    expect(tableNames()).toEqual(["Brightside Dental Studio"]);
  });

  it("filters by status and shows archived clients on request", async () => {
    const user = userEvent.setup();
    render(<DemoClientDataProvider><ClientList /></DemoClientDataProvider>);
    const chips = screen.getByRole("group", { name: /filter by status/i });
    await user.click(within(chips).getByRole("button", { name: /archived/i }));
    expect(tableNames()).toEqual(["Kestrel Auto Care"]);
    expect(within(chips).getByRole("button", { name: /archived/i })).toHaveAttribute("aria-pressed", "true");
  });

  it("filters by industry", async () => {
    const user = userEvent.setup();
    render(<DemoClientDataProvider><ClientList /></DemoClientDataProvider>);
    await user.selectOptions(screen.getByLabelText(/filter by industry/i), "Building & Home Improvement");
    expect(tableNames()).toEqual(["Oakfield Garden Rooms"]);
  });

  it("shows an empty state with a working clear-filters action", async () => {
    const user = userEvent.setup();
    render(<DemoClientDataProvider><ClientList /></DemoClientDataProvider>);
    await user.type(screen.getByRole("searchbox", { name: /search clients/i }), "no such business");
    expect(screen.getByText("No clients match your filters")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: /clear filters/i })[0]);
    expect(tableNames()).toHaveLength(4);
  });

  it("updates live when a client is archived elsewhere", async () => {
    render(<DemoClientDataProvider><ClientList /></DemoClientDataProvider>);
    await demoClientStore.archive(DEMO_CLIENT_IDS.abc);
    expect(await screen.findByText(/showing/i)).toHaveTextContent("Showing 3 of 5 clients");
  });

  it("renders live data without demo labels", () => {
    render(
      <LiveClientDataProvider clients={DEMO_CLIENTS.slice(0, 2)} canEdit>
        <ClientList />
      </LiveClientDataProvider>,
    );
    expect(tableNames()).toHaveLength(2);
    expect(screen.queryByText(/demo data/i)).not.toBeInTheDocument();
  });
});
