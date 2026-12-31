import { describe, expect, it, vi } from "vitest";
import { awaitExecution, REGISTRATION_GRACE_MS, runAndWait } from "@/lib/live/make-run";

/**
 * 31 December 2026: Atlas runs ended "uncertain: execution_not_found" because the first status check came
 * before Make had registered the execution (it answers 404 for a moment). A 404 inside the grace period
 * now means "still starting"; after it, the run is uncertain and is never started again.
 */
const cfg = { zone: "eu2.make.com", token: "x".repeat(40) };
const E1 = "a1b2c3d4e5f60718293a4b5c6d7e8f01", E2 = "b1b2c3d4e5f60718293a4b5c6d7e8f02", E3 = "c1b2c3d4e5f60718293a4b5c6d7e8f03", E4 = "d1b2c3d4e5f60718293a4b5c6d7e8f04";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Make execution registration grace", () => {
  it("a 404 straight after starting is waited out, then the outputs are read", async () => {
    const calls: string[] = [];
    let polls = 0;
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(url)}`);
      if (init?.method === "POST") return json(200, { executionId: E1 });
      polls += 1;
      return polls < 3 ? json(404, { message: "not found" }) : json(200, { status: "SUCCESS", outputs: { answer: "ok" } });
    }) as unknown as typeof fetch;
    const r = await runAndWait(cfg, 9299508, { a: 1 }, { fetchImpl, sleep: async () => {}, waitMs: 60_000 });
    expect(r).toEqual({ kind: "finished", executionId: E1, outputs: { answer: "ok" }, warning: false });
    expect(calls.filter((c) => c.startsWith("POST"))).toHaveLength(1); // started once, never re-run
  });

  it("after the grace period a 404 is uncertain (not re-run, not reported as failed)", async () => {
    const fetchImpl = vi.fn(async () => json(404, {})) as unknown as typeof fetch;
    const r = await awaitExecution(cfg, 9299508, E2, { fetchImpl, sleep: async () => {}, notFoundGraceUntil: Date.now() - 1 });
    expect(r).toEqual({ kind: "uncertain", reason: "execution_not_found", executionId: E2 });
  });

  it("with no grace (checking an old run) a 404 is uncertain immediately", async () => {
    const fetchImpl = vi.fn(async () => json(404, {})) as unknown as typeof fetch;
    expect(await awaitExecution(cfg, 1, E3, { fetchImpl, sleep: async () => {} })).toMatchObject({ kind: "uncertain" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("a 404 that lasts until we stop waiting stays pending (checked again later, never re-run)", async () => {
    const fetchImpl = vi.fn(async () => json(404, {})) as unknown as typeof fetch;
    const r = await awaitExecution(cfg, 1, E4, { fetchImpl, sleep: async () => {}, waitMs: 0, notFoundGraceUntil: Date.now() + REGISTRATION_GRACE_MS });
    expect(r).toEqual({ kind: "pending", executionId: E4 });
  });
});
