/**
 * Atlas sound design: original, synthesized with the Web Audio API (no samples,
 * no files, no network, no microphone).
 *
 * Voiced for real speakers: laptop and phone speakers reproduce little below
 * ~250-500 Hz, so every sound carries its character in harmonics and mid/high
 * detail, with low end only as weight. All of it runs through a user volume, a
 * soft limiter and a generated room reverb.
 *
 *  - confirm():  a short electronic confirmation when sound is switched on.
 *  - intro():    the cinematic start-up, synced to the core's 2.8 s formation:
 *                rising pulses and sweep while the rings gather, an impact and
 *                chord bloom as the scorpion mark forms (~1.1 s), a bell shimmer
 *                as it dissolves into ATLAS (~1.9 s), and a soft settle (~2.6 s).
 *  - ambience:   an airy harmonic pad with slow movement and occasional faint glints.
 *  - cues:       thinking = the pad opens with soft alternating ticks; responding =
 *                a gentle rising three-note figure; error = a soft fall.
 *
 * Browsers only start audio after a user gesture. unlockFromGesture() must be
 * called synchronously inside a click/tap/key handler; tryResume() is for
 * page entry and reports honestly whether the browser allowed it.
 */
import type { AtlasVisualState } from "./core-engine";

export const DEFAULT_VOLUME = 0.7;
const CLOSE_AFTER_MS = 30_000; // a released context is closed after this long unused

/* One audio context per page, shared by successive visits to Atlas (a browser
   lets an unlocked context resume; a brand-new one may need another gesture). */
let shared: AudioContext | null = null;
let closeTimer: number | null = null;

function acquire(): AudioContext | null {
  if (closeTimer !== null) { window.clearTimeout(closeTimer); closeTimer = null; }
  if (shared && shared.state !== "closed") return shared;
  const AC: typeof AudioContext | undefined = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  shared = new AC({ latencyHint: "interactive" });
  return shared;
}

/** Silence the shared context now; close it if nothing reuses it soon (or at once). */
function release(closeNow: boolean) {
  const c = shared;
  if (!c) return;
  if (closeTimer !== null) { window.clearTimeout(closeTimer); closeTimer = null; }
  const close = () => { if (shared === c) shared = null; if (c.state !== "closed") void c.close().catch(() => {}); };
  if (closeNow) { close(); return; }
  if (c.state === "running") void c.suspend().catch(() => {});
  closeTimer = window.setTimeout(() => { closeTimer = null; close(); }, CLOSE_AFTER_MS);
}

/** On iPhone and iPad, Web Audio follows the ring/silent switch unless the page asks to play. */
function preferPlayback(on: boolean) {
  const s = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
  if (s) { try { s.type = on ? "playback" : "auto"; } catch { /* not supported */ } }
}

const perceptual = (v: number) => Math.pow(Math.min(1, Math.max(0, v)), 1.7) * 1.25;

export class AtlasAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private send: ConvolverNode | null = null;
  private padBus: GainNode | null = null;
  private padFilter: BiquadFilterNode | null = null;
  private nodes: AudioNode[] = [];
  private loops: AudioScheduledSourceNode[] = [];
  private oneShots = new Set<AudioScheduledSourceNode>();
  private timers = new Set<number>();
  private pulseTimer: number | null = null;
  private glintTimer: number | null = null;
  private state: AtlasVisualState = "idle";
  private active = true;
  private closed = false;
  private volume = DEFAULT_VOLUME;
  private tickSide = 1;
  /** Called when the browser or system changes whether audio can run (e.g. iOS interruption). */
  onRunningChange: ((running: boolean) => void) | null = null;

  constructor(private readonly options: { reducedMotion: boolean }) {}

  get contextState(): AudioContextState | "interrupted" | "none" { return (this.ctx?.state as AudioContextState | "interrupted") ?? "none"; }
  get running() { return this.ctx?.state === "running"; }

  setVolume(v: number) {
    this.volume = Math.min(1, Math.max(0, v));
    if (this.ctx && this.master && this.active) this.master.gain.setTargetAtTime(perceptual(this.volume), this.ctx.currentTime, 0.06);
  }

  /** Inside a user gesture: create/resume synchronously (required by Safari and iOS), then report. */
  unlockFromGesture(): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    preferPlayback(true);
    this.ensureGraph();
    const c = this.ctx;
    if (!c) return Promise.resolve(false);
    const p = c.state === "running" ? Promise.resolve() : c.resume();
    // A one-sample silent buffer started inside the gesture unlocks older iOS versions.
    try { const s = c.createBufferSource(); s.buffer = c.createBuffer(1, 1, c.sampleRate); s.connect(c.destination); s.start(); s.stop(c.currentTime + 0.01); s.onended = () => s.disconnect(); } catch { /* */ }
    return this.settle(p);
  }

  /** On page entry (no gesture): the browser decides; resolves to whether audio runs. */
  tryResume(): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    preferPlayback(true);
    this.ensureGraph();
    const c = this.ctx;
    if (!c) return Promise.resolve(false);
    return this.settle(c.state === "running" ? Promise.resolve() : c.resume());
  }

  /** Tab hidden or core off-screen: fade out, stop scheduling, suspend. Visible again: resume. */
  setActive(active: boolean) {
    if (this.active === active) return;
    this.active = active;
    if (!this.ctx || this.closed) return;
    const c = this.ctx;
    if (!active) {
      this.stopTimers();
      this.fadeMaster(0, 0.2);
      this.later(() => { if (!this.active && c.state === "running") void c.suspend().catch(() => {}); }, 260);
    } else {
      void this.settle(c.state === "running" ? Promise.resolve() : c.resume());
    }
  }

  setState(next: AtlasVisualState) {
    if (next === this.state) return;
    this.state = next;
    if (!this.audible()) return;
    if (next === "responding") this.responseCue();
    if (next === "error") this.errorCue();
    this.updateAmbience();
  }

  /** The electronic confirmation when sound is switched on. */
  confirm() {
    if (!this.audible()) return;
    const c = this.ctx!, t = c.currentTime + 0.02;
    // Rising filtered sweep (two detuned saws, a fifth apart) into two bright bell tones.
    const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.Q.value = 6;
    lp.frequency.setValueAtTime(350, t); lp.frequency.exponentialRampToValueAtTime(5200, t + 0.2); lp.frequency.exponentialRampToValueAtTime(1400, t + 0.55);
    for (const [f, d] of [[440, -6], [659.25, 6]] as const) {
      const o = c.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.value = d;
      this.voice(o, t, 0.08, 0.02, 0.12, 0.4, { filter: lp, send: 0.25 });
    }
    this.bell(1318.5, t + 0.12, 0.26, 0.9, -0.25, 0.45);
    this.bell(1975.5, t + 0.24, 0.2, 1.1, 0.25, 0.5);
  }

  /** A soft glassy tick at the current volume (for judging the volume while it is set). */
  preview() {
    if (!this.audible()) return;
    this.bell(1318.5, this.ctx!.currentTime + 0.02, 0.1, 0.5, 0, 0.4);
  }

  /** The start-up, timed to the core's formation. Skipped under reduced motion (no formation is shown). */
  intro() {
    if (!this.audible() || this.options.reducedMotion) return;
    const c = this.ctx!, t = c.currentTime + 0.03;
    // 0-1.1 s: rings gather. Accelerating pulses (weight + audible click) under a rising sweep.
    [0, 0.42, 0.74, 0.96].forEach((d, i) => this.pulse(t + d, 0.55 + i * 0.15));
    const noise = this.noise(1.6);
    const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 1.1;
    bp.frequency.setValueAtTime(300, t); bp.frequency.exponentialRampToValueAtTime(6500, t + 1.1);
    this.voice(noise, t, 0.12, 1.05, 0.0, 0.25, { filter: bp, send: 0.3, curve: "exp" });
    const riseLp = c.createBiquadFilter(); riseLp.type = "lowpass"; riseLp.Q.value = 3;
    riseLp.frequency.setValueAtTime(220, t); riseLp.frequency.exponentialRampToValueAtTime(3400, t + 1.1);
    for (const [f, d] of [[110, -8], [164.81, 7], [220, -4], [329.63, 5]] as const) {
      const o = c.createOscillator(); o.type = "sawtooth"; o.frequency.setValueAtTime(f * 0.985, t); o.frequency.linearRampToValueAtTime(f, t + 1.1); o.detune.value = d;
      this.voice(o, t, 0.045, 1.05, 0.0, 0.3, { filter: riseLp, send: 0.3, curve: "exp" });
    }
    // ~1.1 s: the scorpion mark forms. Impact and a wide chord bloom.
    const hit = t + 1.1;
    this.impact(hit);
    const bloomLp = c.createBiquadFilter(); bloomLp.type = "lowpass"; bloomLp.Q.value = 1;
    bloomLp.frequency.setValueAtTime(3200, hit); bloomLp.frequency.exponentialRampToValueAtTime(900, hit + 2.6);
    [220, 329.63, 440, 493.88, 659.25].forEach((f, i) => {
      for (const d of [-7, 7]) {
        const o = c.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.value = d;
        this.voice(o, hit, 0.022, 0.06, 0.5, 2.4, { filter: bloomLp, pan: (i - 2) * 0.32 * Math.sign(d), send: 0.45 });
      }
    });
    // ~1.9 s: the mark dissolves into ATLAS. Rising bell shimmer across the field.
    [1318.5, 1760, 1975.5, 2637].forEach((f, i) => this.bell(f, t + 1.88 + i * 0.075, 0.075, 1.6, -0.6 + i * 0.4, 0.6));
    // ~2.6 s: settle. A soft resolving tone with harmonics, and an air wash.
    const s1 = c.createOscillator(); s1.type = "triangle"; s1.frequency.value = 220;
    this.voice(s1, t + 2.6, 0.09, 0.35, 0.3, 1.8, { send: 0.4 });
    const s2 = c.createOscillator(); s2.type = "sine"; s2.frequency.value = 110;
    this.voice(s2, t + 2.6, 0.12, 0.35, 0.3, 1.6, {});
    const air = this.noise(2.5); const ahp = c.createBiquadFilter(); ahp.type = "highpass"; ahp.frequency.value = 3500;
    this.voice(air, t + 2.5, 0.05, 0.4, 0.2, 1.4, { filter: ahp, send: 0.5 });
  }

  /** Stop and release everything (muted, or Atlas left). */
  dispose(closeNow = false) {
    if (this.closed) return;
    this.closed = true;
    this.stopTimers();
    for (const id of this.timers) window.clearTimeout(id);
    this.timers.clear();
    for (const s of [...this.loops, ...this.oneShots]) { try { s.stop(); } catch { /* */ } }
    for (const n of [...this.loops, ...this.oneShots, ...this.nodes]) { try { n.disconnect(); } catch { /* */ } }
    this.loops = []; this.oneShots.clear(); this.nodes = [];
    if (this.ctx) this.ctx.onstatechange = null;
    this.ctx = null; this.master = null; this.padBus = null; this.padFilter = null; this.send = null;
    preferPlayback(false);
    release(closeNow);
  }

  /* ------------------------------------------------------------------ internals */
  private audible() { return !!this.ctx && !this.closed && this.active && this.ctx.state === "running"; }

  private async settle(p: Promise<void>): Promise<boolean> {
    // Under an autoplay block, resume() can stay pending rather than reject: wait briefly, then report.
    try { await Promise.race([p, new Promise((r) => window.setTimeout(r, 400))]); } catch { /* reported below */ }
    if (!this.ctx || this.closed) return false;
    const ok = this.ctx.state === "running";
    if (ok && this.active) { this.fadeMaster(perceptual(this.volume), 0.12); this.updateAmbience(); } // the pad itself fades in slowly
    return ok;
  }

  private ensureGraph() {
    if (this.ctx || this.closed) return;
    const c = acquire();
    if (!c) return;
    this.ctx = c;
    c.onstatechange = () => { if (this.active && !this.closed) this.onRunningChange?.(c.state === "running"); };
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -10; limiter.knee.value = 8; limiter.ratio.value = 10; limiter.attack.value = 0.002; limiter.release.value = 0.2;
    this.master = c.createGain(); this.master.gain.value = 0;
    const out = c.createGain(); out.gain.value = 0.9; // headroom after the limiter
    this.master.connect(limiter).connect(out).connect(c.destination);
    this.nodes.push(out);
    // Generated room: decaying stereo noise, darker as it fades (about 2.8 s).
    const len = Math.floor(c.sampleRate * 2.8), ir = c.createBuffer(2, len, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); let lp = 0; for (let i = 0; i < len; i++) { const k = i / len; lp += (Math.random() * 2 - 1 - lp) * (0.9 - 0.75 * k); d[i] = lp * Math.pow(1 - k, 2.6); } }
    this.send = c.createConvolver(); this.send.buffer = ir;
    const ret = c.createGain(); ret.gain.value = 0.55;
    this.send.connect(ret).connect(this.master);
    this.nodes.push(limiter, this.master, this.send, ret);
    this.buildPad();
  }

  /** Airy harmonic pad: detuned saws on an open add9 voicing, slow filter and level movement, faint air. */
  private buildPad() {
    const c = this.ctx!, now = c.currentTime, still = this.options.reducedMotion;
    this.padBus = c.createGain(); this.padBus.gain.value = 0;
    this.padFilter = c.createBiquadFilter(); this.padFilter.type = "lowpass"; this.padFilter.frequency.value = 1500; this.padFilter.Q.value = 0.7;
    const warm = c.createBiquadFilter(); warm.type = "lowpass"; warm.frequency.value = 2200; warm.Q.value = 0.5; // second slope: warm, not buzzy
    const padOut = c.createGain(); padOut.gain.value = 1;
    this.padBus.connect(this.padFilter).connect(warm).connect(padOut).connect(this.master!);
    this.nodes.push(warm);
    const padSend = c.createGain(); padSend.gain.value = 0.5; padOut.connect(padSend).connect(this.send!);
    this.nodes.push(this.padBus, this.padFilter, padOut, padSend);
    const notes: [number, number, number][] = [[110, 0.5, 0], [220, 0.8, -0.3], [329.63, 0.7, 0.35], [493.88, 0.5, -0.2], [659.25, 0.32, 0.25]];
    for (const [f, lvl, pan] of notes) {
      for (const d of [-6, 6]) {
        const o = c.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.value = d + (Math.random() - 0.5) * 2;
        const g = c.createGain(); g.gain.value = lvl;
        const p = c.createStereoPanner(); p.pan.value = pan * Math.sign(d);
        o.connect(g).connect(p).connect(this.padBus);
        o.start(now); this.loops.push(o); this.nodes.push(g, p);
        if (!still) { // each voice breathes at its own slow rate
          const lfo = c.createOscillator(); lfo.frequency.value = 0.04 + Math.random() * 0.07; const lg = c.createGain(); lg.gain.value = lvl * 0.4;
          lfo.connect(lg).connect(g.gain); lfo.start(now); this.loops.push(lfo); this.nodes.push(lg);
        }
      }
    }
    const air = this.noise(4, true); const abp = c.createBiquadFilter(); abp.type = "bandpass"; abp.frequency.value = 6000; abp.Q.value = 2.2;
    const ag = c.createGain(); ag.gain.value = 0.35; air.connect(abp).connect(ag).connect(this.padBus);
    air.start(now); this.loops.push(air); this.nodes.push(abp, ag);
    if (!still) {
      const drift = c.createOscillator(); drift.frequency.value = 0.035; const dg = c.createGain(); dg.gain.value = 500;
      drift.connect(dg).connect(this.padFilter.frequency); drift.start(now); this.loops.push(drift); this.nodes.push(dg);
    }
  }

  private updateAmbience() {
    if (!this.ctx || !this.padBus || !this.padFilter || this.closed) return;
    const t = this.ctx.currentTime, on = this.audible();
    const level = !on ? 0 : this.state === "thinking" ? 0.068 : this.state === "error" ? 0.028 : 0.055;
    this.padBus.gain.cancelScheduledValues(t); this.padBus.gain.setTargetAtTime(level, t, on ? 0.9 : 0.15);
    this.padFilter.frequency.cancelScheduledValues(t); this.padFilter.frequency.setTargetAtTime(this.state === "thinking" ? 2600 : 1500, t, 0.8);
    if (on && this.state === "thinking") this.startPulse(); else this.stopPulse();
    if (on && !this.options.reducedMotion) this.startGlints(); else this.stopGlints();
  }

  /** Thinking: soft alternating ticks, left and right, in the reverb. */
  private startPulse() {
    if (this.pulseTimer !== null) return;
    const tick = () => {
      if (!this.audible() || this.state !== "thinking") { this.stopPulse(); return; }
      const c = this.ctx!, t = c.currentTime + 0.02;
      this.tickSide = -this.tickSide;
      const o = c.createOscillator(); o.type = "sine"; o.frequency.value = this.tickSide > 0 ? 1760 : 1318.5;
      this.voice(o, t, 0.05, 0.005, 0.0, 0.35, { pan: 0.45 * this.tickSide, send: 0.55 });
    };
    tick();
    this.pulseTimer = window.setInterval(tick, 900);
  }
  private stopPulse() { if (this.pulseTimer !== null) { window.clearInterval(this.pulseTimer); this.pulseTimer = null; } }

  /** Idle movement: an occasional faint glint somewhere in the field (never a regular beat). */
  private startGlints() {
    if (this.glintTimer !== null) return;
    const next = () => {
      this.glintTimer = window.setTimeout(() => {
        this.glintTimer = null;
        if (!this.audible() || this.options.reducedMotion) return;
        const scale = [987.77, 1318.5, 1479.98, 1975.5, 2217.46];
        this.bell(scale[Math.floor(Math.random() * scale.length)], this.ctx!.currentTime + 0.02, 0.022, 1.4, Math.random() * 1.6 - 0.8, 0.75);
        next();
      }, 3200 + Math.random() * 4800);
    };
    next();
  }
  private stopGlints() { if (this.glintTimer !== null) { window.clearTimeout(this.glintTimer); this.glintTimer = null; } }
  private stopTimers() { this.stopPulse(); this.stopGlints(); }

  private responseCue() {
    const t = this.ctx!.currentTime + 0.03;
    [659.25, 987.77, 1318.5].forEach((f, i) => this.bell(f, t + i * 0.09, 0.13, 0.9, -0.2 + i * 0.2, 0.45));
  }

  private errorCue() {
    const c = this.ctx!, t = c.currentTime + 0.03;
    [[493.88, 0], [369.99, 0.16]].forEach(([f, d]) => {
      const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 1800;
      const o = c.createOscillator(); o.type = "triangle"; o.frequency.value = f;
      this.voice(o, t + d, 0.07, 0.02, 0.05, 0.6, { filter: lp, send: 0.35 });
    });
  }

  /** Pulse: weight below plus a short bright click that small speakers carry. */
  private pulse(at: number, strength: number) {
    const c = this.ctx!;
    const o = c.createOscillator(); o.type = "sine"; o.frequency.setValueAtTime(120, at); o.frequency.exponentialRampToValueAtTime(55, at + 0.25);
    this.voice(o, at, 0.2 * strength, 0.005, 0.02, 0.3, {});
    const h = c.createOscillator(); h.type = "triangle"; h.frequency.setValueAtTime(240, at); h.frequency.exponentialRampToValueAtTime(110, at + 0.2);
    this.voice(h, at, 0.12 * strength, 0.004, 0.01, 0.22, { send: 0.2 });
    const n = this.noise(0.08); const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 2600; bp.Q.value = 0.9;
    this.voice(n, at, 0.12 * strength, 0.002, 0.0, 0.06, { filter: bp, send: 0.3 });
  }

  /** Impact as the mark forms: a pitched-down body, a bright transient and a long room. */
  private impact(at: number) {
    const c = this.ctx!;
    const body = c.createOscillator(); body.type = "sine"; body.frequency.setValueAtTime(95, at); body.frequency.exponentialRampToValueAtTime(42, at + 0.9);
    this.voice(body, at, 0.19, 0.018, 0.05, 1.1, { send: 0.3 });
    const grit = c.createOscillator(); grit.type = "sawtooth"; grit.frequency.setValueAtTime(190, at); grit.frequency.exponentialRampToValueAtTime(84, at + 0.7);
    const glp = c.createBiquadFilter(); glp.type = "lowpass"; glp.frequency.setValueAtTime(2400, at); glp.frequency.exponentialRampToValueAtTime(400, at + 0.8);
    this.voice(grit, at, 0.09, 0.012, 0.05, 0.8, { filter: glp, send: 0.4 });
    const n = this.noise(0.9); const nlp = c.createBiquadFilter(); nlp.type = "lowpass"; nlp.frequency.setValueAtTime(7000, at); nlp.frequency.exponentialRampToValueAtTime(600, at + 0.6);
    this.voice(n, at, 0.11, 0.003, 0.02, 0.6, { filter: nlp, send: 0.6 });
  }

  /** A soft FM bell: clear and glassy, decaying into the reverb. */
  private bell(f: number, at: number, peak: number, decay: number, pan: number, send: number) {
    const c = this.ctx!;
    const carrier = c.createOscillator(); carrier.type = "sine"; carrier.frequency.value = f;
    const mod = c.createOscillator(); mod.type = "sine"; mod.frequency.value = f * 2.0;
    const idx = c.createGain(); idx.gain.setValueAtTime(f * 0.9, at); idx.gain.exponentialRampToValueAtTime(f * 0.02, at + decay * 0.6);
    mod.connect(idx).connect(carrier.frequency);
    this.start(mod, at, at + decay + 0.1, [idx]);
    this.voice(carrier, at, peak, 0.004, 0.0, decay, { pan, send });
  }

  /** One-shot through an envelope into the master (and the room); cleaned up when it ends. */
  private voice(src: AudioScheduledSourceNode, at: number, peak: number, attack: number, hold: number, release: number,
    o: { filter?: BiquadFilterNode; pan?: number; send?: number; curve?: "exp" }) {
    const c = this.ctx!;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, at);
    if (o.curve === "exp") g.gain.exponentialRampToValueAtTime(peak, at + attack); else g.gain.linearRampToValueAtTime(peak, at + attack);
    g.gain.setValueAtTime(peak, at + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, at + attack + hold + release);
    let out: AudioNode = g;
    if (o.pan) { const p = c.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, o.pan)); g.connect(p); out = p; }
    if (o.filter) src.connect(o.filter).connect(g); else src.connect(g);
    out.connect(this.master!);
    let sg: GainNode | null = null;
    if (o.send && this.send) { sg = c.createGain(); sg.gain.value = o.send; out.connect(sg).connect(this.send); }
    this.start(src, at, at + attack + hold + release + 0.05, [g, out, sg]);
  }

  private start(src: AudioScheduledSourceNode, at: number, until: number, extra: (AudioNode | null)[] = []) {
    this.oneShots.add(src);
    src.onended = () => { this.oneShots.delete(src); for (const n of [src, ...extra]) { try { n?.disconnect(); } catch { /* */ } } };
    src.start(at); src.stop(until);
  }

  private noise(seconds: number, loop = false): AudioBufferSourceNode {
    const c = this.ctx!;
    const buf = c.createBuffer(1, Math.floor(c.sampleRate * seconds), c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const s = c.createBufferSource(); s.buffer = buf; s.loop = loop;
    return s;
  }

  private later(fn: () => void, ms: number) {
    const id = window.setTimeout(() => { this.timers.delete(id); fn(); }, ms);
    this.timers.add(id);
  }

  private fadeMaster(to: number, seconds: number) {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime, g = this.master.gain;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(to, t + seconds);
  }
}
