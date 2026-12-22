/**
 * Atlas sound design: original, synthesized with the Web Audio API (no samples,
 * no files, no network, no microphone). Everything passes through one master
 * gain and a limiter, at a deliberately low level, with smooth fades.
 *
 *  - intro():   a ~2.8 s swell synced to the core's start-up (low pulse rising
 *               with an airy filtered sweep, a soft harmonic chord as the
 *               particles form, a high shimmer as ATLAS resolves).
 *  - ambience:  a very quiet, slowly moving harmonic pad while the core is idle.
 *  - cues:      thinking = the pad opens slightly with a slow soft pulse;
 *               responding = one gentle rising two-note figure; error = one low
 *               soft fall. Only real application states drive them.
 *
 * Browsers only allow audio after a user gesture. This class never tries to
 * get around that: unlock() must be called from a click/tap handler, and
 * resume() reports honestly whether the browser allowed it.
 */
import type { AtlasVisualState } from "./core-engine";

const MASTER = 0.42;         // master level (the limiter keeps peaks well below 0 dBFS)
const AMBIENT_LEVEL = 0.022; // the idle pad, very quiet
const FADE = 0.6;            // seconds

type Ctx = AudioContext;

export class AtlasAudio {
  private ctx: Ctx | null = null;
  private master: GainNode | null = null;
  private padBus: GainNode | null = null;
  private padFilter: BiquadFilterNode | null = null;
  private padSources: AudioScheduledSourceNode[] = [];
  private oneShots = new Set<AudioScheduledSourceNode>();
  private pulseTimer: number | null = null;
  private state: AtlasVisualState = "idle";
  private active = true;      // visible tab and core on screen
  private closed = false;

  constructor(private readonly options: { reducedMotion: boolean }) {}

  /** The real state of the audio device: "running" means sound can be heard. */
  get contextState(): AudioContextState | "none" { return this.ctx?.state ?? "none"; }

  /** Create and start the audio graph. Call from a user gesture (or when the browser already allows audio). */
  async unlock(): Promise<boolean> {
    if (this.closed) return false;
    if (!this.ctx) {
      const AC: typeof AudioContext | undefined = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return false;
      this.ctx = new AC({ latencyHint: "interactive" });
      this.build();
    }
    return this.resume();
  }

  /** Try to resume; resolves to whether the browser actually let audio run. */
  async resume(): Promise<boolean> {
    if (!this.ctx || this.closed) return false;
    // Under an autoplay block, resume() can stay pending rather than reject: wait briefly, then report the real state.
    if (this.ctx.state === "suspended") {
      try { await Promise.race([this.ctx.resume(), new Promise((r) => window.setTimeout(r, 400))]); } catch { /* blocked: reported below */ }
    }
    if (!this.ctx || this.closed) return false;
    const running = this.ctx.state === "running";
    if (running && this.active) this.fadeMaster(MASTER);
    this.updateAmbience();
    return running;
  }

  /** Visible tab + core on screen. Inactive = silent and suspended (nothing plays offscreen or hidden). */
  setActive(active: boolean) {
    if (this.active === active) return;
    this.active = active;
    if (!this.ctx || this.closed) return;
    if (!active) {
      this.stopPulse();
      this.fadeMaster(0, 0.25);
      const c = this.ctx;
      window.setTimeout(() => { if (!this.active && c.state === "running") void c.suspend().catch(() => {}); }, 320);
    } else {
      void this.resume();
    }
  }

  setState(next: AtlasVisualState) {
    const prev = this.state;
    if (next === prev) return;
    this.state = next;
    if (!this.audible()) return;
    if (next === "responding") this.responseCue();
    if (next === "error") this.errorCue();
    this.updateAmbience();
  }

  /** The start-up swell, timed to the core's ~2.8 s formation. Skipped under reduced motion. */
  intro() {
    if (!this.audible() || this.options.reducedMotion) return;
    const c = this.ctx!, t = c.currentTime + 0.05;
    // 1. Low pulse rising (55 → 110 Hz) under an airy filtered noise sweep.
    const low = c.createOscillator(); low.type = "sine";
    low.frequency.setValueAtTime(55, t); low.frequency.exponentialRampToValueAtTime(110, t + 1.3);
    this.voice(low, t, 0.12, 0.9, 1.6, 0.5);
    const noise = this.noise(2.2);
    const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 0.9;
    bp.frequency.setValueAtTime(300, t); bp.frequency.exponentialRampToValueAtTime(3200, t + 1.25); bp.frequency.exponentialRampToValueAtTime(900, t + 2.1);
    this.voice(noise, t, 0.05, 0.8, 1.3, 0.4, bp);
    // 2. Soft harmonic chord as the particles form the mark (~1.2 s).
    [220, 329.63, 440, 659.25].forEach((f, i) => {
      const o = c.createOscillator(); o.type = i % 2 ? "triangle" : "sine"; o.frequency.value = f; o.detune.value = (i - 1.5) * 4;
      this.voice(o, t + 1.15 + i * 0.03, 0.035, 0.25, 1.9, 0.0);
    });
    // 3. High shimmer as ATLAS resolves (~2.1 s), then one deep settling pulse.
    [1318.5, 1760, 2637].forEach((f, i) => {
      const o = c.createOscillator(); o.type = "sine"; o.frequency.value = f;
      const trem = c.createOscillator(); trem.frequency.value = 6 + i; const tg = c.createGain(); tg.gain.value = 0.004; // gentle tremolo, a third of the 0.012 peak
      trem.connect(tg);
      const g = this.voice(o, t + 2.0 + i * 0.07, 0.012, 0.2, 1.4, 0.0);
      if (g) { tg.connect(g.gain); this.start(trem, t + 2.0, t + 3.8); }
    });
    const settle = c.createOscillator(); settle.type = "sine"; settle.frequency.setValueAtTime(98, t + 2.55); settle.frequency.exponentialRampToValueAtTime(73.4, t + 3.4);
    this.voice(settle, t + 2.55, 0.08, 0.12, 0.9, 0.0);
  }

  /** Stop and release everything (unmount / leaving Atlas). */
  async dispose() {
    if (this.closed) return;
    this.closed = true;
    this.stopPulse();
    for (const s of [...this.padSources, ...this.oneShots]) { try { s.stop(); } catch { /* already stopped */ } try { s.disconnect(); } catch { /* */ } }
    this.padSources = []; this.oneShots.clear();
    const c = this.ctx; this.ctx = null;
    if (c && c.state !== "closed") { try { await c.close(); } catch { /* */ } }
  }

  /* ------------------------------------------------------------------ internals */
  private audible() { return !!this.ctx && !this.closed && this.active && this.ctx.state === "running"; }

  private build() {
    const c = this.ctx!;
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -20; limiter.knee.value = 12; limiter.ratio.value = 12; limiter.attack.value = 0.003; limiter.release.value = 0.25;
    this.master = c.createGain(); this.master.gain.value = 0;
    this.master.connect(limiter).connect(c.destination);
    // Idle pad: three detuned sines with a slow filter drift, plus a faint airy band of noise.
    this.padBus = c.createGain(); this.padBus.gain.value = 0;
    this.padFilter = c.createBiquadFilter(); this.padFilter.type = "lowpass"; this.padFilter.frequency.value = 700; this.padFilter.Q.value = 0.4;
    this.padBus.connect(this.padFilter).connect(this.master);
    const now = c.currentTime;
    [[110, 0.5], [164.81, 0.32], [220.5, 0.22]].forEach(([f, lvl]) => {
      const o = c.createOscillator(); o.type = "sine"; o.frequency.value = f;
      const g = c.createGain(); g.gain.value = lvl;
      const lfo = c.createOscillator(); lfo.frequency.value = 0.05 + Math.random() * 0.05; const lg = c.createGain(); lg.gain.value = lvl * 0.35;
      lfo.connect(lg).connect(g.gain);
      o.connect(g).connect(this.padBus!);
      o.start(now); lfo.start(now);
      this.padSources.push(o, lfo);
    });
    const air = this.noise(4, true); const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 2400; bp.Q.value = 1.4;
    const ag = c.createGain(); ag.gain.value = 0.05; air.connect(bp).connect(ag).connect(this.padBus);
    air.start(now); this.padSources.push(air);
    const drift = c.createOscillator(); drift.frequency.value = 0.03; const dg = c.createGain(); dg.gain.value = 260;
    drift.connect(dg).connect(this.padFilter.frequency); drift.start(now); this.padSources.push(drift);
  }

  private updateAmbience() {
    if (!this.ctx || !this.padBus || !this.padFilter || this.closed) return;
    const c = this.ctx, t = c.currentTime;
    // Reduced motion: no continuous movement sound, only discrete cues.
    const target = !this.audible() || this.options.reducedMotion ? 0 : this.state === "thinking" ? AMBIENT_LEVEL * 1.4 : this.state === "error" ? AMBIENT_LEVEL * 0.5 : AMBIENT_LEVEL;
    this.padBus.gain.cancelScheduledValues(t); this.padBus.gain.setTargetAtTime(target, t, 0.9);
    this.padFilter.frequency.cancelScheduledValues(t); this.padFilter.frequency.setTargetAtTime(this.state === "thinking" ? 1500 : 700, t, 0.8);
    if (this.state === "thinking" && this.audible()) this.startPulse(); else this.stopPulse();
  }

  private startPulse() {
    if (this.pulseTimer !== null) return;
    const tick = () => {
      if (!this.audible() || this.state !== "thinking") { this.stopPulse(); return; }
      const c = this.ctx!, t = c.currentTime + 0.02;
      const o = c.createOscillator(); o.type = "sine"; o.frequency.value = 523.25;
      this.voice(o, t, 0.012, 0.06, 0.5, 0.0);
    };
    tick();
    this.pulseTimer = window.setInterval(tick, 1600);
  }

  private stopPulse() { if (this.pulseTimer !== null) { window.clearInterval(this.pulseTimer); this.pulseTimer = null; } }

  private responseCue() {
    const c = this.ctx!, t = c.currentTime + 0.03;
    [[659.25, 0], [987.77, 0.14]].forEach(([f, d]) => {
      const o = c.createOscillator(); o.type = "sine"; o.frequency.value = f;
      this.voice(o, t + d, 0.03, 0.03, 0.9, 0.0);
    });
  }

  private errorCue() {
    const c = this.ctx!, t = c.currentTime + 0.03;
    const o = c.createOscillator(); o.type = "triangle"; o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(174.6, t + 0.5);
    const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 900;
    this.voice(o, t, 0.035, 0.05, 0.8, 0.0, lp);
  }

  /** A one-shot: attack, hold, release envelope into the master; cleaned up after it ends. */
  private voice(src: AudioScheduledSourceNode, at: number, peak: number, attack: number, release: number, hold: number, filter?: BiquadFilterNode): GainNode | null {
    if (!this.ctx || !this.master) return null;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(peak, at + attack);
    g.gain.setValueAtTime(peak, at + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, at + attack + hold + release);
    (filter ? src.connect(filter).connect(g) : src.connect(g)).connect(this.master);
    this.start(src, at, at + attack + hold + release + 0.05);
    return g;
  }

  private start(src: AudioScheduledSourceNode, at: number, until: number) {
    this.oneShots.add(src);
    src.onended = () => { this.oneShots.delete(src); try { src.disconnect(); } catch { /* */ } };
    src.start(at); src.stop(until);
  }

  private noise(seconds: number, loop = false): AudioBufferSourceNode {
    const c = this.ctx!;
    const buf = c.createBuffer(1, Math.floor(c.sampleRate * seconds), c.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < d.length; i++) { last = 0.97 * last + 0.03 * (Math.random() * 2 - 1); d[i] = last * 3; } // soft, low-passed noise
    const s = c.createBufferSource(); s.buffer = buf; s.loop = loop;
    return s;
  }

  private fadeMaster(to: number, seconds = FADE) {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime, g = this.master.gain;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(to, t + seconds);
  }
}
