import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AtlasAudio } from "@/components/atlas/visual/atlas-audio";

/* A recording fake of the parts of Web Audio the engine uses. */
class FakeParam {
  value = 0; max = 0;
  constructor(v = 0) { this.value = v; }
  private rec(v: number) { this.max = Math.max(this.max, v); this.value = v; return this; }
  setValueAtTime(v: number) { return this.rec(v); }
  linearRampToValueAtTime(v: number) { return this.rec(v); }
  exponentialRampToValueAtTime(v: number) { return this.rec(v); }
  setTargetAtTime(v: number) { return this.rec(v); }
  cancelScheduledValues() { return this; }
}
let ctxs: FakeCtx[] = [];
class FakeNode {
  connected: unknown[] = []; started = false; stopped = false; disconnected = false; onended: (() => void) | null = null;
  gain = new FakeParam(1); frequency = new FakeParam(440); detune = new FakeParam(); Q = new FakeParam(); type = "";
  threshold = new FakeParam(); knee = new FakeParam(); ratio = new FakeParam(); attack = new FakeParam(); release = new FakeParam();
  buffer: unknown = null; loop = false;
  constructor(public kind: string, public ctx: FakeCtx) { ctx.nodes.push(this); }
  connect<T>(n: T): T { this.connected.push(n); return n; }
  disconnect() { this.disconnected = true; }
  start() { this.started = true; }
  stop() { this.stopped = true; }
}
class FakeCtx {
  static allowResume = true;
  state: AudioContextState = "suspended"; currentTime = 0; sampleRate = 8000; destination = { kind: "destination" };
  nodes: FakeNode[] = []; closedCalls = 0; suspendCalls = 0;
  constructor() { ctxs.push(this); }
  async resume() { if (FakeCtx.allowResume) this.state = "running"; }
  async suspend() { this.suspendCalls++; this.state = "suspended"; }
  async close() { this.closedCalls++; this.state = "closed"; }
  createGain() { return new FakeNode("gain", this); }
  createOscillator() { return new FakeNode("osc", this); }
  createBiquadFilter() { return new FakeNode("filter", this); }
  createDynamicsCompressor() { return new FakeNode("comp", this); }
  createBufferSource() { return new FakeNode("buffer", this); }
  createBuffer(_c: number, len: number) { return { getChannelData: () => new Float32Array(len) }; }
}

beforeEach(() => {
  ctxs = []; FakeCtx.allowResume = true;
  vi.stubGlobal("window", { AudioContext: FakeCtx, setTimeout: (f: () => void) => { f(); return 0; }, setInterval: () => 1, clearInterval: () => {} });
});
afterEach(() => vi.unstubAllGlobals());

const sources = (c: FakeCtx) => c.nodes.filter((n) => n.kind === "osc" || n.kind === "buffer");

describe("Atlas sound engine", () => {
  it("creates nothing until unlocked (muted by default: no audio context at all)", () => {
    new AtlasAudio({ reducedMotion: false });
    expect(ctxs).toHaveLength(0);
  });

  it("reports blocked audio honestly and stays silent", async () => {
    FakeCtx.allowResume = false;
    const a = new AtlasAudio({ reducedMotion: false });
    expect(await a.unlock()).toBe(false);
    expect(a.contextState).toBe("suspended");
    const before = sources(ctxs[0]).length;
    a.intro(); a.setState("responding");
    expect(sources(ctxs[0]).length).toBe(before); // no one-shots scheduled while blocked
  });

  it("plays the intro and real state cues when running, at low levels", async () => {
    const a = new AtlasAudio({ reducedMotion: false });
    expect(await a.unlock()).toBe(true);
    const c = ctxs[0], base = sources(c).length;
    a.intro();
    expect(sources(c).length).toBeGreaterThan(base + 6);
    a.setState("thinking"); a.setState("responding"); a.setState("error");
    const master = c.nodes.find((n) => n.kind === "gain" && n.connected.some((x) => (x as FakeNode).kind === "comp"))!;
    expect(master.gain.max).toBeLessThanOrEqual(0.42);
    // Every one-shot envelope peaks at or below 0.12 before the master and limiter.
    const envelopes = c.nodes.filter((n) => n.kind === "gain" && n !== master && n.connected.includes(master));
    expect(envelopes.length).toBeGreaterThan(5);
    for (const g of envelopes) expect(g.gain.max).toBeLessThanOrEqual(0.12);
  });

  it("reduced motion: no start-up swell and no continuous ambience (discrete cues only)", async () => {
    const a = new AtlasAudio({ reducedMotion: true });
    await a.unlock();
    const c = ctxs[0], base = sources(c).length;
    a.intro();
    expect(sources(c).length).toBe(base);
    const pad = c.nodes.find((n) => n.kind === "gain" && n.connected.some((x) => (x as FakeNode).kind === "filter") && n.gain.value === 0)!;
    expect(pad.gain.max).toBe(0);
  });

  it("inactive (tab hidden or core off-screen): fades out and suspends; nothing new is scheduled", async () => {
    const a = new AtlasAudio({ reducedMotion: false });
    await a.unlock();
    const c = ctxs[0];
    a.setActive(false);
    expect(c.suspendCalls).toBe(1);
    const base = sources(c).length;
    a.intro(); a.setState("responding");
    expect(sources(c).length).toBe(base);
  });

  it("dispose stops and disconnects every source and closes the context", async () => {
    const a = new AtlasAudio({ reducedMotion: false });
    await a.unlock(); a.intro();
    const c = ctxs[0];
    await a.dispose();
    expect(c.closedCalls).toBe(1);
    for (const s of sources(c).filter((n) => n.started)) expect(s.stopped).toBe(true);
    expect(await a.unlock()).toBe(false); // a disposed engine never restarts
    expect(ctxs).toHaveLength(1);
  });
});
