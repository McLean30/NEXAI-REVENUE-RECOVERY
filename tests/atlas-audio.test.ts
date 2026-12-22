import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* A recording fake of the parts of Web Audio the engine uses. Real loudness is
   measured separately by rendering the engine in Chromium. */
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
  connected: unknown[] = []; started = false; stopped = false; onended: (() => void) | null = null;
  gain = new FakeParam(1); frequency = new FakeParam(440); detune = new FakeParam(); Q = new FakeParam(); pan = new FakeParam(); type = "";
  threshold = new FakeParam(); knee = new FakeParam(); ratio = new FakeParam(); attack = new FakeParam(); release = new FakeParam();
  buffer: unknown = null; loop = false;
  constructor(public kind: string, public ctx: FakeCtx) { ctx.nodes.push(this); }
  connect<T>(n: T): T { this.connected.push(n); return n; }
  disconnect() {}
  start() { this.started = true; }
  stop() { this.stopped = true; }
}
class FakeCtx {
  static allowResume = true;
  state: string = "suspended"; currentTime = 0; sampleRate = 8000; destination = { kind: "destination" };
  nodes: FakeNode[] = []; closedCalls = 0; suspendCalls = 0; onstatechange: (() => void) | null = null;
  constructor() { ctxs.push(this); }
  resume() { if (FakeCtx.allowResume) this.state = "running"; return FakeCtx.allowResume ? Promise.resolve() : new Promise<void>(() => {}); }
  async suspend() { this.suspendCalls++; this.state = "suspended"; }
  async close() { this.closedCalls++; this.state = "closed"; }
  createGain() { return new FakeNode("gain", this); }
  createOscillator() { return new FakeNode("osc", this); }
  createBiquadFilter() { return new FakeNode("filter", this); }
  createDynamicsCompressor() { return new FakeNode("comp", this); }
  createBufferSource() { return new FakeNode("buffer", this); }
  createConvolver() { return new FakeNode("convolver", this); }
  createStereoPanner() { return new FakeNode("panner", this); }
  createBuffer(ch: number, len: number) { const d = Array.from({ length: ch }, () => new Float32Array(len)); return { getChannelData: (i: number) => d[i] }; }
}

let AtlasAudio: typeof import("@/components/atlas/visual/atlas-audio").AtlasAudio;
const session = { type: "auto" };
beforeEach(async () => {
  ctxs = []; FakeCtx.allowResume = true; session.type = "auto";
  vi.useFakeTimers();
  vi.stubGlobal("window", { AudioContext: FakeCtx, setTimeout, clearTimeout, setInterval, clearInterval });
  vi.stubGlobal("navigator", { audioSession: session });
  vi.resetModules(); // fresh shared-context state for each test
  ({ AtlasAudio } = await import("@/components/atlas/visual/atlas-audio"));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const sources = (c: FakeCtx) => c.nodes.filter((n) => n.kind === "osc" || n.kind === "buffer");
const settle = async <T,>(p: Promise<T>) => { await vi.advanceTimersByTimeAsync(500); return p; };

describe("Atlas sound engine", () => {
  it("creates nothing until unlocked (muted by default: no audio context at all)", () => {
    new AtlasAudio({ reducedMotion: false });
    expect(ctxs).toHaveLength(0);
  });

  it("unlocks inside the gesture: resume is requested synchronously and iOS is asked to play through the silent switch", () => {
    const a = new AtlasAudio({ reducedMotion: false });
    void a.unlockFromGesture();
    expect(ctxs).toHaveLength(1);
    expect(ctxs[0].state).toBe("running"); // resume() was called before the handler returned
    expect(session.type).toBe("playback");
  });

  it("reports blocked audio honestly (resume left pending) and stays silent", async () => {
    FakeCtx.allowResume = false;
    const a = new AtlasAudio({ reducedMotion: false });
    expect(await settle(a.unlockFromGesture())).toBe(false);
    const before = sources(ctxs[0]).length;
    a.confirm(); a.intro(); a.setState("responding");
    expect(sources(ctxs[0]).length).toBe(before);
  });

  it("plays the confirmation, the start-up and real state cues when running", async () => {
    const a = new AtlasAudio({ reducedMotion: false });
    expect(await settle(a.unlockFromGesture())).toBe(true);
    const c = ctxs[0];
    let n = sources(c).length; a.confirm(); expect(sources(c).length).toBeGreaterThan(n + 3);
    n = sources(c).length; a.intro(); expect(sources(c).length).toBeGreaterThan(n + 25);
    n = sources(c).length; a.setState("thinking"); expect(sources(c).length).toBeGreaterThan(n);
    n = sources(c).length; a.setState("responding"); expect(sources(c).length).toBeGreaterThanOrEqual(n + 6);
  });

  it("volume: the master follows the setting on a perceptual curve; 0 is silent", async () => {
    const a = new AtlasAudio({ reducedMotion: false });
    await settle(a.unlockFromGesture());
    const master = ctxs[0].nodes.find((n) => n.kind === "gain" && n.connected.some((x) => (x as FakeNode).kind === "comp"))!;
    a.setVolume(0); expect(master.gain.value).toBe(0);
    a.setVolume(1); expect(master.gain.value).toBeCloseTo(1.25);
    a.setVolume(0.5); expect(master.gain.value).toBeGreaterThan(0.3); expect(master.gain.value).toBeLessThan(0.45);
  });

  it("reduced motion: no start-up swell; the ambience still plays, without movement", async () => {
    const a = new AtlasAudio({ reducedMotion: true });
    await settle(a.unlockFromGesture());
    const c = ctxs[0], n = sources(c).length;
    a.intro();
    expect(sources(c).length).toBe(n);
    expect(c.nodes.some((x) => x.kind === "gain" && x.gain.value > 0.04 && x.gain.value < 0.07)).toBe(true); // pad at its level
  });

  it("inactive (tab hidden or core off-screen): fades out and suspends; nothing new is scheduled", async () => {
    const a = new AtlasAudio({ reducedMotion: false });
    await settle(a.unlockFromGesture());
    const c = ctxs[0];
    a.setActive(false);
    await vi.advanceTimersByTimeAsync(400);
    expect(c.suspendCalls).toBe(1);
    const n = sources(c).length;
    a.intro(); a.confirm(); a.setState("responding");
    expect(sources(c).length).toBe(n);
  });

  it("leaving Atlas: sources stop, the context is suspended, reused on return, and closed if unused for 30 s", async () => {
    const a = new AtlasAudio({ reducedMotion: false });
    await settle(a.unlockFromGesture()); a.intro();
    const c = ctxs[0];
    a.dispose();
    for (const s of sources(c).filter((x) => x.started)) expect(s.stopped).toBe(true);
    expect(c.state).toBe("suspended");
    expect(session.type).toBe("auto");
    const b = new AtlasAudio({ reducedMotion: false });
    expect(await settle(b.tryResume())).toBe(true);
    expect(ctxs).toHaveLength(1); // the same context, no duplicate
    b.dispose();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(c.closedCalls).toBe(1);
  });

  it("muting closes at once, and a disposed engine never restarts", async () => {
    const a = new AtlasAudio({ reducedMotion: false });
    await settle(a.unlockFromGesture());
    a.dispose(true);
    expect(ctxs[0].closedCalls).toBe(1);
    expect(await a.tryResume()).toBe(false);
    expect(ctxs).toHaveLength(1);
  });
});
