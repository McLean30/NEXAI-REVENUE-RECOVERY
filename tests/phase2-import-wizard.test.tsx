import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "@/components/ui/toast";

/* The import wizard end to end in the browser, with the Server Actions stubbed. */

const calls: { name: string; args: unknown[] }[] = [];
const stagedRows: unknown[] = [];
let commitResult: { ok: boolean; data?: unknown; code?: string; message?: string } = {
  ok: true, data: { created: 0, updated: 0, skipped_existing: 0, suppressions_added: 0 },
};

vi.mock("@/lib/actions/contacts", () => {
  const rec = (name: string, fn: (...a: unknown[]) => unknown) => async (...args: unknown[]) => { calls.push({ name, args }); return fn(...args); };
  return {
    previousImportOfFileAction: rec("previous", () => ({ ok: true, data: { importedAt: null } })),
    matchContactsExtendedAction: rec("match", () => ({ ok: true, data: { emails: ["priya@dates.example"], phones: [], references: [], suppressed: [] } })),
    startImportAction: rec("start", () => ({ ok: true, data: { importId: "44444444-4444-4444-8444-444444444444" } })),
    stageRowsAction: rec("stage", (_id, rows) => { stagedRows.push(...(rows as unknown[])); return { ok: true, data: { staged: stagedRows.length } }; }),
    commitImportAction: rec("commit", () => commitResult),
    finishImportAction: rec("finish", () => ({ ok: true, data: undefined })),
  };
});

const { ImportWizard } = await import("@/components/contacts/import-wizard");
const CLIENT = { id: "55555555-5555-4555-8555-555555555555", businessName: "Fictional Plumbing Ltd", archived: false };

function sample(name: string, type = "text/csv") {
  const buf = readFileSync(`samples/phase2/${name}`);
  return new File([buf], name, { type });
}

async function upload(user: ReturnType<typeof userEvent.setup>, file: File) {
  render(<ToastProvider><ImportWizard clients={[CLIENT]} initialClientId={CLIENT.id} /></ToastProvider>);
  await user.upload(screen.getByLabelText(/Choose a CSV or Excel file/i), file);
  await screen.findByText(file.name);
  await user.click(screen.getByRole("button", { name: /Continue/ }));
  await screen.findByRole("heading", { name: /Analyse/ });
}

beforeEach(() => {
  calls.length = 0;
  stagedRows.length = 0;
  commitResult = { ok: true, data: { created: 4, updated: 0, skipped_existing: 1, suppressions_added: 0 } };
});

describe("import wizard", () => {
  it("requires an explicit date-format decision for 03/04/2025-style dates, and writes nothing before confirmation", async () => {
    const user = userEvent.setup();
    await upload(user, sample("06-ambiguous-dates.csv"));
    await user.click(screen.getByRole("button", { name: /Analyse columns/ }));
    await screen.findByRole("heading", { name: /Map columns/ });
    expect(screen.getByText(/pattern-matching rules/)).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveValue("email");

    await user.click(screen.getByRole("button", { name: /Continue/ }));
    await screen.findByText(/How are dates written in this file/);
    const check = screen.getByRole("button", { name: /Check 5 records/ });
    expect(check).toBeDisabled();
    await user.click(screen.getByLabelText(/Day first \(UK\)/));
    await user.click(screen.getByRole("button", { name: /Check 5 records/ }));
    await screen.findByText("Ready to import");

    // Nothing was written yet: only lookups happened.
    expect(calls.map((c) => c.name)).toEqual(["previous", "match"]);

    await user.click(screen.getByRole("button", { name: /Continue/ }));
    await screen.findByText("Database health report");
    const report = screen.getByRole("region", { name: "Database health report" });
    expect(within(report).getByText("Already stored for this client").closest("li")).toHaveTextContent(/Already stored for this client1$/);
    const next = screen.getByRole("button", { name: /Continue/ });
    expect(next).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: /I understand/ }));
    await user.click(next);

    await screen.findByRole("heading", { name: /Confirm/ });
    expect(screen.getByText("Day first (UK)")).toBeInTheDocument();
    expect(calls.some((c) => c.name === "stage" || c.name === "start")).toBe(false);

    await user.click(screen.getByRole("button", { name: /Import 5 rows/ }));
    await screen.findByText("Import complete.");
    expect(calls.map((c) => c.name)).toEqual(["previous", "match", "start", "stage", "commit"]);
    expect(calls.find((c) => c.name === "commit")!.args[1]).toBe(5);
    expect(calls.find((c) => c.name === "start")!.args[0]).toMatchObject({ sourceFormat: "csv", dateFormat: "dmy" });
    // 03/04/2025 read day-first.
    expect(stagedRows[0]).toMatchObject({ email: "olivia@dates.example", last_purchase_date: "2025-04-03", first_name: "Olivia", last_name: "Owen" });
  });

  it("reads month-first when the owner chooses it", async () => {
    const user = userEvent.setup();
    await upload(user, sample("06-ambiguous-dates.csv"));
    await user.click(screen.getByRole("button", { name: /Analyse columns/ }));
    await user.click(await screen.findByRole("button", { name: /Continue/ }));
    await user.click(await screen.findByLabelText(/Month first \(US\)/));
    await user.click(screen.getByRole("button", { name: /Check 5 records/ }));
    await screen.findByText("Ready to import");
    await user.click(screen.getByRole("button", { name: /Continue/ }));
    await user.click(await screen.findByRole("checkbox", { name: /I understand/ }));
    await user.click(screen.getByRole("button", { name: /Continue/ }));
    await user.click(await screen.findByRole("button", { name: /Import 5 rows/ }));
    await screen.findByText("Import complete.");
    expect(stagedRows[0]).toMatchObject({ last_purchase_date: "2025-03-04" });
  });

  it("leaves the contact list untouched when the final save fails", async () => {
    commitResult = { ok: false, code: "invalid", message: "Only 3 of 5 rows reached the server. Nothing was imported; please try again." };
    const user = userEvent.setup();
    await upload(user, sample("06-ambiguous-dates.csv"));
    await user.click(screen.getByRole("button", { name: /Analyse columns/ }));
    await user.click(await screen.findByRole("button", { name: /Continue/ }));
    await user.click(await screen.findByLabelText(/Day first/));
    await user.click(screen.getByRole("button", { name: /Check 5 records/ }));
    await screen.findByText("Ready to import");
    await user.click(screen.getByRole("button", { name: /Continue/ }));
    await user.click(await screen.findByRole("checkbox", { name: /I understand/ }));
    await user.click(screen.getByRole("button", { name: /Continue/ }));
    await user.click(await screen.findByRole("button", { name: /Import 5 rows/ }));
    await screen.findByText(/Your contact list is unchanged/);
    const finish = calls.find((c) => c.name === "finish")!;
    expect(finish.args[1]).toBe("failed");
  });

  it("asks which sheet and header row to use for a multi-sheet Excel workbook", async () => {
    const user = userEvent.setup();
    await upload(user, sample("02-messy-1000.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"));
    expect(screen.getByText(/Which sheet holds the customers/)).toBeInTheDocument();
    const customers = screen.getByRole("radio", { name: /Customers/ });
    await waitFor(() => expect(customers).toBeChecked());
    // Title rows above the headings are skipped automatically.
    expect((screen.getByLabelText(/Which row has the column headings/) as HTMLSelectElement).value).not.toBe("0");
    expect(screen.getByText("Formula cells (values used)")).toBeInTheDocument();
  });

  it("refuses unsupported files", async () => {
    const user = userEvent.setup({ applyAccept: false });
    render(<ToastProvider><ImportWizard clients={[CLIENT]} initialClientId={CLIENT.id} /></ToastProvider>);
    await user.upload(screen.getByLabelText(/Choose a CSV or Excel file/i), new File(["x"], "old.xls"));
    expect(await screen.findByText(/Old .xls files can't be read/)).toBeInTheDocument();
    await user.upload(screen.getByLabelText(/Choose a CSV or Excel file/i), new File(["PK"], "fake.xlsx"));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
});
