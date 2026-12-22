/**
 * Atlas intelligence core: a self-contained WebGL2 renderer (no dependencies).
 *
 * Everything moves on the GPU. Particles, neural connections and rings are
 * static buffers uploaded once; the vertex shaders animate them from a few
 * uniforms (time, orbital phase, energy, waves, boot progress). There are no
 * per-frame particle-to-particle calculations: the connection graph is built
 * once, at start-up, from a bounded subset of nodes.
 *
 * Visual states mirror real Atlas application states only (see AtlasVisualState).
 * The engine never fetches data except the existing Nexai mark image used for
 * the start-up formation.
 */

export type AtlasVisualState = "idle" | "typing" | "thinking" | "responding" | "error";
export type Tier = "high" | "mid" | "low";

export interface CoreOptions {
  /** Play the cinematic start-up (entering Atlas from another section). */
  boot: boolean;
  /** prefers-reduced-motion: one still frame, no start-up, no pointer response. */
  reducedMotion: boolean;
  /** Optional image whose alpha the particles briefly form during start-up. */
  logoUrl?: string;
}

/* ------------------------------------------------------------------ maths */
type M4 = Float32Array;
const perspective = (fovy: number, aspect: number, near: number, far: number): M4 => {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
};
const mul = (a: M4, b: M4): M4 => {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
};
const rotX = (t: number): M4 => { const c = Math.cos(t), s = Math.sin(t); return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]); };
const rotY = (t: number): M4 => { const c = Math.cos(t), s = Math.sin(t); return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]); };
const rotZ = (t: number): M4 => { const c = Math.cos(t), s = Math.sin(t); return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); };
const translate = (x: number, y: number, z: number): M4 => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
const scaleM = (s: number): M4 => new Float32Array([s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1]);
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (e0: number, e1: number, x: number) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };

/** Deterministic PRNG, so the structure is identical on every visit. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/* ---------------------------------------------------------------- shaders */
const MOTION = /* glsl */ `
uniform float uTime, uPhase, uEnergy, uGather, uSplit, uSplitCluster, uBreath;
vec3 rotAxis(vec3 p, vec3 a, float t) { float c = cos(t), s = sin(t); return p * c + cross(a, p) * s + a * dot(a, p) * (1.0 - c); }
vec3 bandAxis(float layer) {
  if (layer < 2.5) return normalize(vec3(0.25, 1.0, 0.18));
  if (layer < 3.5) return normalize(vec3(-0.55, 0.85, 0.3));
  return normalize(vec3(0.7, 0.45, -0.55));
}
vec3 clusterDir(float c) {
  float a = c * 1.2566 + 0.4;
  return normalize(vec3(cos(a), sin(c * 2.1) * 0.55, sin(a)));
}
vec3 motion(vec3 home, vec4 seed, float cluster, float layer) {
  vec3 p = home;
  float ph = seed.x * 6.2831;
  // Orbital layers rotate independently; the shell and inner volume drift slowly.
  if (layer > 1.5 && layer < 4.5) {
    float sp = layer < 2.5 ? 0.16 : (layer < 3.5 ? -0.11 : 0.075);
    p = rotAxis(p, bandAxis(layer), uPhase * sp * (0.85 + 0.3 * seed.y));
  } else {
    p = rotAxis(p, vec3(0.0, 1.0, 0.0), uPhase * (layer < 0.5 ? 0.045 : (layer < 1.5 ? -0.07 : 0.02)));
  }
  // Organic movement: three detuned oscillators per particle.
  float amp = (layer < 0.5 ? 0.05 : 0.035) * (1.0 + 1.4 * uEnergy);
  p += amp * vec3(sin(uTime * (0.55 + seed.y) + ph), sin(uTime * (0.47 + seed.z) + ph * 1.7), sin(uTime * (0.61 + seed.w) + ph * 0.6));
  // Breathing and gathering towards the centre.
  p *= uBreath * (1.0 - 0.13 * uGather * (0.4 + seed.y));
  // A cluster occasionally drifts away and reforms.
  float sel = 1.0 - step(0.5, abs(cluster - uSplitCluster));
  if (layer < 1.5) p += clusterDir(cluster) * sel * uSplit * (0.28 + 0.3 * seed.z);
  return p;
}
`;

const PARTICLE_VS = /* glsl */ `#version 300 es
precision highp float;
in vec3 aHome; in vec4 aSeed; in vec2 aMeta; in vec3 aLogo;
uniform mat4 uProj, uView, uModel;
uniform vec2 uShift;
uniform float uBoot, uHasLogo, uPx, uWaveR, uWaveAmp, uWaveDir, uAmber, uBright, uLogoPhase;
out vec3 vColor; out float vAlpha;
${MOTION}
void main() {
  float cluster = aMeta.x, layer = aMeta.y;
  vec3 core = motion(aHome, aSeed, cluster, layer);
  vec3 pos = core;
  float vis = 1.0;
  if (uBoot < 1.0) {
    vec3 dir = normalize(vec3(aSeed.y - 0.5, aSeed.z - 0.5, aSeed.w - 0.5) + 1e-3);
    vec3 start = dir * (3.6 + aSeed.x * 3.2);
    float arrive = smoothstep(0.1 + aSeed.x * 0.12, 0.4 + aSeed.x * 0.1, uBoot);
    vec3 form = mix(core, aLogo, uHasLogo * step(layer, 4.5));
    vec3 mid = mix(start, form, arrive);
    float morph = smoothstep(0.58 + aSeed.y * 0.1, 0.86 + aSeed.y * 0.1, uBoot);
    pos = mix(mid, core, uHasLogo > 0.5 ? morph : 1.0);
    if (uHasLogo < 0.5) pos = mix(start, core, arrive);
    vis = arrive;
  }
  vec4 world = uModel * vec4(pos, 1.0);
  vec4 view = uView * world;
  gl_Position = uProj * view;
  gl_Position.xy += uShift * gl_Position.w;
  float depth = -view.z;
  float r = length(pos);
  // Energy waves travelling through the network (outwards or inwards).
  float w = uWaveAmp * exp(-pow((r - uWaveR) * 5.5, 2.0));
  float size = (layer > 4.5 ? 0.8 : 0.9 + aSeed.w * 1.55) * (1.0 + 0.35 * w) * (1.0 + 0.25 * smoothstep(0.7, 0.0, r));
  size *= 1.0 - 0.38 * uLogoPhase;
  gl_PointSize = clamp(size * uPx / depth, 1.0, 14.0);
  vec3 electric = vec3(0.086, 0.482, 1.0), cyan = vec3(0.0, 0.851, 1.0), ice = vec3(0.604, 0.961, 1.0);
  vec3 col = mix(electric, cyan, smoothstep(0.15, 0.85, aSeed.y));
  if (aSeed.z > 0.9) col = ice;
  col = mix(col, ice, clamp(w * 0.8, 0.0, 1.0));
  col = mix(col, vec3(1.0, 0.71, 0.28), uAmber * 0.6);
  float front = smoothstep(9.5, 5.0, depth);
  float a = (layer > 4.5 ? 0.35 : 0.85) * (0.45 + 0.55 * front) * vis * uBright;
  a *= 0.75 + 0.25 * sin(uTime * (1.3 + aSeed.w * 2.0) + aSeed.x * 40.0);
  a *= 1.0 - 0.45 * uLogoPhase;
  vColor = col * (1.0 + 1.6 * w); vAlpha = a;
}`;

const PARTICLE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec3 vColor; in float vAlpha;
out vec4 o;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float d2 = dot(q, q);
  if (d2 > 1.0) discard;
  float a = exp(-d2 * 4.0) * vAlpha;
  o = vec4(vColor * a, a * 0.6);
}`;

const LINE_VS = /* glsl */ `#version 300 es
precision highp float;
in vec3 aHome; in vec4 aSeed; in vec2 aMeta; in vec2 aEdge;
uniform mat4 uProj, uView, uModel;
uniform vec2 uShift;
out float vT; out float vEdge; out float vDepth;
${MOTION}
void main() {
  vec3 pos = motion(aHome, aSeed, aMeta.x, aMeta.y);
  vec4 view = uView * (uModel * vec4(pos, 1.0));
  gl_Position = uProj * view;
  gl_Position.xy += uShift * gl_Position.w;
  vT = aEdge.y; vEdge = aEdge.x; vDepth = -view.z;
}`;

const LINE_FS = /* glsl */ `#version 300 es
precision highp float;
in float vT; in float vEdge; in float vDepth;
uniform float uTime, uConn, uEnergy, uAmber;
out vec4 o;
void main() {
  float head = fract(uTime * (0.22 + 0.3 * fract(vEdge * 13.0)) + vEdge * 7.0);
  float d = abs(vT - head);
  float pulse = exp(-d * d * 140.0) * step(0.55, fract(vEdge * 31.0));
  // Rare electrical sparks across a whole connection.
  float spark = step(0.985, fract(uTime * 0.35 + vEdge * 91.0)) * 0.9;
  float front = smoothstep(9.5, 5.0, vDepth);
  float a = (0.15 + 0.1 * uEnergy + pulse * (0.9 + 0.6 * uEnergy) + spark) * uConn * (0.4 + 0.6 * front);
  vec3 col = mix(vec3(0.0, 0.62, 1.0), vec3(0.62, 0.97, 1.0), clamp(pulse + spark, 0.0, 1.0));
  col = mix(col, vec3(1.0, 0.7, 0.3), uAmber * 0.6);
  o = vec4(col * a, a * 0.5);
}`;

const RING_VS = /* glsl */ `#version 300 es
precision highp float;
in float aAngle;
uniform mat4 uProj, uView, uModel;
uniform vec2 uShift;
out float vAngle; out float vDepth;
void main() {
  vec4 view = uView * (uModel * vec4(cos(aAngle), sin(aAngle), 0.0, 1.0));
  gl_Position = uProj * view;
  gl_Position.xy += uShift * gl_Position.w;
  vAngle = aAngle; vDepth = -view.z;
}`;

const RING_FS = /* glsl */ `#version 300 es
precision highp float;
in float vAngle; in float vDepth;
uniform float uAlpha, uDash, uArc, uArcStart, uAmber;
uniform vec3 uColor;
out vec4 o;
void main() {
  float a = uAlpha;
  if (uDash > 0.0) a *= step(0.45, fract(vAngle * uDash / 6.2831));
  if (uArc > 0.0) {
    float x = fract((vAngle - uArcStart) / 6.2831);
    a *= smoothstep(0.0, 0.02, x) * (1.0 - smoothstep(uArc - 0.02, uArc, x)) * 2.2 + 0.18;
  }
  a *= 0.45 + 0.55 * smoothstep(9.5, 5.0, vDepth);
  vec3 col = mix(uColor, vec3(1.0, 0.7, 0.3), uAmber * 0.6);
  o = vec4(col * a, a * 0.5);
}`;

const GLOW_VS = /* glsl */ `#version 300 es
precision highp float;
in vec2 aCorner;
uniform vec2 uCenter, uRadius;
out vec2 vQ;
void main() { vQ = aCorner; gl_Position = vec4(uCenter + aCorner * uRadius, 0.0, 1.0); }`;

const GLOW_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vQ;
uniform float uIntensity, uTime, uAmber, uShock, uShockR;
out vec4 o;
void main() {
  float r2 = dot(vQ, vQ);
  float flick = 0.93 + 0.07 * sin(uTime * 23.0) * sin(uTime * 7.3);
  float core = exp(-r2 * 520.0) * 2.6 * flick;
  float inner = exp(-r2 * 70.0) * 0.5;
  float halo = 0.16 / (1.0 + r2 * 90.0) - 0.0014;
  float shock = uShock * exp(-pow((sqrt(r2) - uShockR) * 18.0, 2.0)) * 0.35;
  float a = max(0.0, (core + inner + halo) * uIntensity + shock);
  vec3 col = mix(vec3(0.0, 0.78, 1.0), vec3(0.85, 0.99, 1.0), clamp(core, 0.0, 1.0));
  col = mix(col, vec3(1.0, 0.72, 0.32), uAmber * 0.55);
  o = vec4(col * a, a * 0.55);
}`;

/* ---------------------------------------------------------------- engine */
interface StateTarget { speed: number; energy: number; gather: number; conn: number; ring: number; center: number; amber: number; bright: number }
const TARGETS: Record<AtlasVisualState, StateTarget> = {
  idle: { speed: 1, energy: 0.12, gather: 0, conn: 0.55, ring: 1, center: 1, amber: 0, bright: 1 },
  typing: { speed: 1.35, energy: 0.32, gather: 0.55, conn: 0.7, ring: 1.3, center: 1.3, amber: 0, bright: 1.05 },
  thinking: { speed: 2.5, energy: 0.85, gather: 0.35, conn: 1.25, ring: 2.8, center: 1.7, amber: 0, bright: 1.12 },
  responding: { speed: 1.6, energy: 0.6, gather: 0, conn: 1, ring: 1.7, center: 1.35, amber: 0, bright: 1.1 },
  error: { speed: 0.6, energy: 0.08, gather: 0, conn: 0.35, ring: 0.6, center: 0.75, amber: 1, bright: 0.85 },
};

const TIERS: Record<Tier, { particles: number; nodes: number; dpr: number; antialias: boolean }> = {
  high: { particles: 14000, nodes: 1300, dpr: 2, antialias: true },
  mid: { particles: 8000, nodes: 850, dpr: 1.75, antialias: true },
  low: { particles: 3600, nodes: 420, dpr: 1.25, antialias: false },
};

export function pickTier(): Tier {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;
  const small = Math.min(window.innerWidth, window.innerHeight) < 600;
  const cores = nav.hardwareConcurrency || 4;
  const mem = nav.deviceMemory ?? 4;
  if (coarse || small) return mem <= 3 || cores <= 4 ? "low" : "mid";
  return cores >= 8 && mem >= 8 ? "high" : "mid";
}

interface Ring { radius: number; tilt: M4; speed: number; phase: number; alpha: number; dash: number; arc: number; color: [number, number, number] }

export class AtlasCoreEngine {
  private gl: WebGL2RenderingContext;
  private raf = 0;
  private running = false;
  private disposed = false;
  private last = 0;
  private t = 0;
  private phase = 0;
  private bootStart = 0;
  private boot: number;
  private tier: Tier;
  private particleCount: number;
  private drawFraction = 1;
  private edgeVertexCount = 0;
  private dprCap: number;
  private width = 1;
  private height = 1;
  private state: AtlasVisualState = "idle";
  private cur: StateTarget = { ...TARGETS.idle };
  private pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  private compact = 0;
  private compactTarget = 0;
  private split = { cluster: 0, t0: -100, next: 6 };
  private wave = { r: 0, amp: 0, ambientNext: 4 };
  private shock = { r: 0, a: 0 };
  private hasLogo = 0;
  private frameTimes: number[] = [];
  private programs: { particle: WebGLProgram; line: WebGLProgram; ring: WebGLProgram; glow: WebGLProgram };
  private vaos: { particle: WebGLVertexArrayObject; line: WebGLVertexArrayObject; ring: WebGLVertexArrayObject; glow: WebGLVertexArrayObject };
  private buffers: WebGLBuffer[] = [];
  private logoBuffer: WebGLBuffer | null = null;
  private uniforms = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private rings: Ring[] = [];
  private ringSegments = 256;
  private resizeObserver: ResizeObserver | null = null;
  private onVisibility = () => this.updateRunning();
  private onPointer = (e: PointerEvent) => {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width) return;
    this.pointer.tx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
    this.pointer.ty = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
  };
  private visible = true;
  private intersection: IntersectionObserver | null = null;

  constructor(private canvas: HTMLCanvasElement, private opts: CoreOptions, tier: Tier = pickTier()) {
    this.tier = tier;
    const spec = TIERS[tier];
    this.dprCap = spec.dpr;
    const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: spec.antialias, depth: false, stencil: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL2 unavailable");
    this.gl = gl;
    this.boot = opts.boot && !opts.reducedMotion ? 0 : 1;
    this.particleCount = spec.particles;
    this.programs = {
      particle: this.program(PARTICLE_VS, PARTICLE_FS),
      line: this.program(LINE_VS, LINE_FS),
      ring: this.program(RING_VS, RING_FS),
      glow: this.program(GLOW_VS, GLOW_FS),
    };
    this.vaos = { particle: gl.createVertexArray()!, line: gl.createVertexArray()!, ring: gl.createVertexArray()!, glow: gl.createVertexArray()! };
    this.buildGeometry(spec.particles, spec.nodes);
    if (opts.logoUrl && this.boot < 1) this.loadLogo(opts.logoUrl);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    this.resize();
    this.resizeObserver = new ResizeObserver(() => { this.resize(); if (!this.running) this.draw(); });
    this.resizeObserver.observe(canvas);
    document.addEventListener("visibilitychange", this.onVisibility);
    if (!opts.reducedMotion) window.addEventListener("pointermove", this.onPointer, { passive: true });
    this.intersection = new IntersectionObserver((entries) => { this.visible = entries.some((e) => e.isIntersecting); this.updateRunning(); });
    this.intersection.observe(canvas);
    canvas.addEventListener("webglcontextlost", this.onContextLost);
  }

  private onContextLost = (e: Event) => { e.preventDefault(); this.stop(); };

  /* ------------------------------------------------------------ public API */
  start() {
    this.bootStart = performance.now();
    if (this.opts.reducedMotion) { this.t = 14; this.phase = 14; this.draw(); return; }
    this.updateRunning();
  }

  setState(s: AtlasVisualState) {
    if (s === this.state) return;
    const prev = this.state;
    this.state = s;
    if (s === "responding") { this.wave.r = 0; this.wave.amp = 1; this.shock = { r: 0, a: 1 }; }
    if (s === "thinking" && prev !== "thinking") { this.shock = { r: 0.9, a: 0.6 }; }
    if (this.opts.reducedMotion) { this.cur = { ...TARGETS[s] }; this.draw(); }
  }

  /** 0 = hero (centred), 1 = compact (core docked on the left of a short band). */
  setCompact(c: boolean) {
    this.compactTarget = c ? 1 : 0;
    if (this.opts.reducedMotion) { this.compact = this.compactTarget; this.draw(); }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.resizeObserver?.disconnect();
    this.intersection?.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("pointermove", this.onPointer);
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    const gl = this.gl;
    for (const b of this.buffers) gl.deleteBuffer(b);
    if (this.logoBuffer) gl.deleteBuffer(this.logoBuffer);
    for (const v of Object.values(this.vaos)) gl.deleteVertexArray(v);
    for (const p of Object.values(this.programs)) gl.deleteProgram(p);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  /* ------------------------------------------------------------ lifecycle */
  private updateRunning() {
    const shouldRun = !this.disposed && !this.opts.reducedMotion && !document.hidden && this.visible;
    if (shouldRun && !this.running) { this.running = true; this.last = performance.now(); this.raf = requestAnimationFrame(this.frame); }
    else if (!shouldRun) this.stop();
  }

  private stop() { this.running = false; cancelAnimationFrame(this.raf); }

  private frame = (now: number) => {
    if (!this.running) return;
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.step(dt, now);
    this.draw();
    this.adapt(dt);
    this.raf = requestAnimationFrame(this.frame);
  };

  /** Lower the detail if this device can't keep up (checked once the start-up has finished). */
  private adapt(dt: number) {
    if (this.boot < 1 || this.drawFraction <= 0.35) return;
    this.frameTimes.push(dt);
    if (this.frameTimes.length < 90) return;
    const sorted = [...this.frameTimes].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    this.frameTimes = [];
    if (median > 0.024) {
      if (this.dprCap > 1) { this.dprCap = 1; this.resize(); }
      else this.drawFraction = Math.max(0.35, this.drawFraction * 0.65);
    }
  }

  private step(dt: number, now: number) {
    this.t += dt;
    const target = TARGETS[this.state];
    const k = 1 - Math.exp(-dt * 3.2);
    for (const key of Object.keys(target) as (keyof StateTarget)[]) this.cur[key] = lerp(this.cur[key], target[key], k);
    this.phase += dt * this.cur.speed;
    for (const r of this.rings) r.phase += dt * r.speed * this.cur.ring;
    if (this.boot < 1) this.boot = clamp01((now - this.bootStart) / 2800);
    this.compact = lerp(this.compact, this.compactTarget, 1 - Math.exp(-dt * 4));
    this.pointer.x = lerp(this.pointer.x, this.pointer.tx, 1 - Math.exp(-dt * 2.5));
    this.pointer.y = lerp(this.pointer.y, this.pointer.ty, 1 - Math.exp(-dt * 2.5));

    // Cluster separation: one region drifts out and reforms; more often while thinking.
    const sp = this.split;
    if (this.t > sp.next && this.boot >= 1) { sp.cluster = Math.floor(Math.random() * 5); sp.t0 = this.t; sp.next = this.t + (this.state === "thinking" ? 3.5 : 9 + Math.random() * 6); }

    // Waves: thinking draws energy inwards; responding sends controlled waves outwards; idle has gentle neural pulses.
    const w = this.wave;
    if (this.state === "thinking") { w.r -= dt * 1.6; if (w.r < 0) w.r += 2.2; w.amp = lerp(w.amp, 0.7, k); }
    else if (this.state === "responding") { w.r += dt * 1.9; if (w.r > 2.4) w.r = 0; w.amp = lerp(w.amp, 0.95, k); }
    else {
      w.r += dt * 0.9;
      if (this.t > w.ambientNext) { w.r = 0; w.ambientNext = this.t + 6 + Math.random() * 4; }
      w.amp = lerp(w.amp, w.r < 2.4 ? 0.28 : 0, k);
    }
    this.shock.r += dt * (this.state === "thinking" ? -0.6 : 0.9);
    this.shock.a = Math.max(0, this.shock.a - dt * 0.8);
    if (this.state === "thinking" && this.shock.a <= 0.01) this.shock = { r: 0.9, a: 0.55 };
  }

  /* ------------------------------------------------------------ geometry */
  private buildGeometry(n: number, nodeCount: number) {
    const gl = this.gl;
    const rand = rng(0x41544c53);
    const home = new Float32Array(n * 3), seed = new Float32Array(n * 4), meta = new Float32Array(n * 2), logo = new Float32Array(n * 3);
    const dirCluster = (x: number, y: number, z: number) => {
      // nearest of five cluster directions (must match clusterDir in GLSL)
      let best = 0, bd = -2;
      for (let c = 0; c < 5; c++) {
        const a = c * 1.2566 + 0.4, cy = Math.sin(c * 2.1) * 0.55, cx = Math.cos(a), cz = Math.sin(a), l = Math.hypot(cx, cy, cz);
        const d = (x * cx + y * cy + z * cz) / (l * (Math.hypot(x, y, z) || 1));
        if (d > bd) { bd = d; best = c; }
      }
      return best;
    };
    for (let i = 0; i < n; i++) {
      const u = rand();
      let layer: number, x: number, y: number, z: number;
      if (u < 0.52) {
        // shell: fibonacci-like sphere with a little thickness
        layer = 0;
        const th = Math.acos(1 - 2 * rand()), phi = rand() * Math.PI * 2, rr = 1 + (rand() - 0.5) * 0.12;
        x = Math.sin(th) * Math.cos(phi) * rr; y = Math.cos(th) * rr; z = Math.sin(th) * Math.sin(phi) * rr;
      } else if (u < 0.68) {
        // inner volume, denser towards the centre
        layer = 1;
        const rr = Math.pow(rand(), 1.8) * 0.72, th = Math.acos(1 - 2 * rand()), phi = rand() * Math.PI * 2;
        x = Math.sin(th) * Math.cos(phi) * rr; y = Math.cos(th) * rr; z = Math.sin(th) * Math.sin(phi) * rr;
      } else if (u < 0.92) {
        // three orbital bands, each in the plane perpendicular to its axis
        layer = 2 + Math.floor(rand() * 3);
        const radius = [1.38, 1.62, 1.88][layer - 2] + (rand() - 0.5) * 0.07;
        const a = rand() * Math.PI * 2;
        const ax = layer === 2 ? [0.25, 1, 0.18] : layer === 3 ? [-0.55, 0.85, 0.3] : [0.7, 0.45, -0.55];
        const l = Math.hypot(ax[0], ax[1], ax[2]); const A = [ax[0] / l, ax[1] / l, ax[2] / l];
        // orthonormal basis (u, v) of the band's plane
        const t0 = Math.abs(A[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
        let U = [A[1] * t0[2] - A[2] * t0[1], A[2] * t0[0] - A[0] * t0[2], A[0] * t0[1] - A[1] * t0[0]];
        const ul = Math.hypot(U[0], U[1], U[2]); U = U.map((v) => v / ul);
        const V = [A[1] * U[2] - A[2] * U[1], A[2] * U[0] - A[0] * U[2], A[0] * U[1] - A[1] * U[0]];
        const h = (rand() - 0.5) * 0.05;
        x = (U[0] * Math.cos(a) + V[0] * Math.sin(a)) * radius + A[0] * h;
        y = (U[1] * Math.cos(a) + V[1] * Math.sin(a)) * radius + A[1] * h;
        z = (U[2] * Math.cos(a) + V[2] * Math.sin(a)) * radius + A[2] * h;
      } else {
        layer = 5;
        const rr = 2.3 + rand() * 1.4, th = Math.acos(1 - 2 * rand()), phi = rand() * Math.PI * 2;
        x = Math.sin(th) * Math.cos(phi) * rr; y = Math.cos(th) * rr * 0.7; z = Math.sin(th) * Math.sin(phi) * rr;
      }
      home.set([x, y, z], i * 3);
      seed.set([rand(), rand(), rand(), rand()], i * 4);
      meta.set([dirCluster(x, y, z), layer], i * 2);
      logo.set([x, y, z], i * 3);
    }
    this.homeCache = home;

    // Particles
    gl.bindVertexArray(this.vaos.particle);
    const p = this.programs.particle;
    this.attrib(p, "aHome", home, 3);
    this.attrib(p, "aSeed", seed, 4);
    this.attrib(p, "aMeta", meta, 2);
    this.logoBuffer = this.attrib(p, "aLogo", logo, 3, false);

    // Neural connections: k nearest neighbours among a bounded node subset (shell + inner), built once.
    const nodes: number[] = [];
    for (let i = 0; i < n && nodes.length < nodeCount; i++) if (meta[i * 2 + 1] < 1.5) nodes.push(i);
    const edges: [number, number][] = [];
    const maxD2 = 0.42 * 0.42;
    for (let a = 0; a < nodes.length; a++) {
      const ia = nodes[a];
      const best: [number, number][] = [];
      for (let b = 0; b < nodes.length; b++) {
        if (a === b) continue;
        const ib = nodes[b];
        const dx = home[ia * 3] - home[ib * 3], dy = home[ia * 3 + 1] - home[ib * 3 + 1], dz = home[ia * 3 + 2] - home[ib * 3 + 2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > maxD2) continue;
        if (best.length < 3) { best.push([d2, ib]); best.sort((x, y) => x[0] - y[0]); }
        else if (d2 < best[2][0]) { best[2] = [d2, ib]; best.sort((x, y) => x[0] - y[0]); }
      }
      for (const [, ib] of best) if (ia < ib) edges.push([ia, ib]);
    }
    const ev = edges.length * 2;
    const lHome = new Float32Array(ev * 3), lSeed = new Float32Array(ev * 4), lMeta = new Float32Array(ev * 2), lEdge = new Float32Array(ev * 2);
    edges.forEach(([a, b], e) => {
      const es = rand();
      [a, b].forEach((idx, end) => {
        const v = e * 2 + end;
        lHome.set(home.subarray(idx * 3, idx * 3 + 3), v * 3);
        lSeed.set(seed.subarray(idx * 4, idx * 4 + 4), v * 4);
        lMeta.set(meta.subarray(idx * 2, idx * 2 + 2), v * 2);
        lEdge.set([es, end], v * 2);
      });
    });
    gl.bindVertexArray(this.vaos.line);
    const l = this.programs.line;
    this.attrib(l, "aHome", lHome, 3);
    this.attrib(l, "aSeed", lSeed, 4);
    this.attrib(l, "aMeta", lMeta, 2);
    this.attrib(l, "aEdge", lEdge, 2);
    this.edgeVertexCount = ev;

    // Rings: unit circle, transformed per ring.
    const ang = new Float32Array(this.ringSegments + 1);
    for (let i = 0; i <= this.ringSegments; i++) ang[i] = (i / this.ringSegments) * Math.PI * 2;
    gl.bindVertexArray(this.vaos.ring);
    this.attrib(this.programs.ring, "aAngle", ang, 1);
    const cyan: [number, number, number] = [0, 0.85, 1], blue: [number, number, number] = [0.09, 0.48, 1], ice: [number, number, number] = [0.6, 0.96, 1];
    this.rings = [
      { radius: 1.22, tilt: mul(rotX(1.32), rotZ(0.1)), speed: 0.22, phase: 0, alpha: 0.22, dash: 0, arc: 0.18, color: cyan },
      { radius: 1.5, tilt: mul(rotX(1.1), rotY(0.5)), speed: -0.14, phase: 1, alpha: 0.14, dash: 96, arc: 0, color: blue },
      { radius: 1.75, tilt: mul(rotX(1.45), rotY(-0.35)), speed: 0.09, phase: 2, alpha: 0.16, dash: 0, arc: 0.32, color: ice },
      { radius: 2.05, tilt: mul(rotX(0.35), rotZ(0.6)), speed: -0.06, phase: 3, alpha: 0.1, dash: 180, arc: 0, color: cyan },
      { radius: 2.35, tilt: mul(rotX(1.57), rotZ(0)), speed: 0.035, phase: 0.5, alpha: 0.08, dash: 0, arc: 0.08, color: blue },
    ];

    // Central glow quad.
    gl.bindVertexArray(this.vaos.glow);
    this.attrib(this.programs.glow, "aCorner", new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), 2);
    gl.bindVertexArray(null);
  }

  private homeCache: Float32Array | null = null;

  /** 0..1 while the particles hold the Nexai mark during the start-up. */
  private logoPhase() { return this.hasLogo ? smooth(0.26, 0.4, this.boot) * (1 - smooth(0.6, 0.78, this.boot)) : 0; }

  /** Sample the mark's alpha into formation targets for the start-up (best effort). */
  private loadLogo(url: string) {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (this.disposed || this.boot > 0.1 || !this.homeCache) return;
      const w = img.naturalWidth, h = img.naturalHeight;
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, w, h).data;
      const pts: number[] = [];
      for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (data[(y * w + x) * 4 + 3] > 120) pts.push(x, y);
      if (pts.length < 200) return;
      const n = this.particleCount, out = new Float32Array(n * 3), rand = rng(7), s = 2.9 / h;
      for (let i = 0; i < n; i++) {
        const k = Math.floor(rand() * (pts.length / 2)) * 2;
        out[i * 3] = (pts[k] - w / 2 + (rand() - 0.5) * 0.6) * s;
        out[i * 3 + 1] = -(pts[k + 1] - h / 2 + (rand() - 0.5) * 0.6) * s;
        out[i * 3 + 2] = (rand() - 0.5) * 0.08;
      }
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.logoBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, out);
      this.hasLogo = 1;
    };
    img.src = url;
  }

  /* ------------------------------------------------------------ GL helpers */
  private program(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`Shader: ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const p = gl.createProgram()!;
    const a = compile(gl.VERTEX_SHADER, vs), b = compile(gl.FRAGMENT_SHADER, fs);
    gl.attachShader(p, a); gl.attachShader(p, b);
    gl.linkProgram(p);
    gl.deleteShader(a); gl.deleteShader(b);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Program: ${gl.getProgramInfoLog(p)}`);
    return p;
  }

  private attrib(p: WebGLProgram, name: string, data: Float32Array, size: number, track = true): WebGLBuffer {
    const gl = this.gl;
    const b = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(p, name);
    if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); }
    if (track) this.buffers.push(b);
    return b;
  }

  private u(p: WebGLProgram, name: string) {
    let m = this.uniforms.get(p);
    if (!m) { m = new Map(); this.uniforms.set(p, m); }
    if (!m.has(name)) m.set(name, this.gl.getUniformLocation(p, name));
    return m.get(name)!;
  }

  private resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, this.dprCap);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr)), h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (w !== this.canvas.width || h !== this.canvas.height) { this.canvas.width = w; this.canvas.height = h; }
    this.width = w; this.height = h;
  }

  /* ------------------------------------------------------------ drawing */
  private draw() {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const aspect = this.width / this.height;
    const fov = 0.62;
    // Fit the core (radius ~2.1) in the shorter side; compact mode docks it on the left.
    const fit = 2.25 / Math.tan(fov / 2) / Math.min(1, aspect);
    const proj = perspective(fov, aspect, 0.1, 40);
    const view = translate(0, 0, -fit);
    const boot = this.boot;
    const growth = 0.55 + 0.45 * smooth(0, 0.6, boot);
    const model = mul(mul(rotX(0.22 + this.pointer.y * 0.18), rotY(this.phase * 0.12 + this.pointer.x * 0.35)), scaleM(growth));
    const shiftX = -this.compact * Math.max(0, 1 - (1.0 / aspect) * 1.05);
    const shift = [shiftX, 0];
    const c = this.cur;
    const splitEnv = (() => { const x = this.t - this.split.t0; return x < 0 || x > 4.5 ? 0 : Math.sin(Math.PI * Math.min(1, x / 4.5)) ** 2; })();
    const px = this.height * 0.0055 * (Math.min(window.devicePixelRatio || 1, this.dprCap) > 1.4 ? 1.15 : 1);

    const common = (p: WebGLProgram) => {
      gl.useProgram(p);
      gl.uniformMatrix4fv(this.u(p, "uProj"), false, proj);
      gl.uniformMatrix4fv(this.u(p, "uView"), false, view);
      gl.uniformMatrix4fv(this.u(p, "uModel"), false, model);
      gl.uniform2fv(this.u(p, "uShift"), shift);
      gl.uniform1f(this.u(p, "uTime"), this.t);
      gl.uniform1f(this.u(p, "uPhase"), this.phase);
      gl.uniform1f(this.u(p, "uEnergy"), c.energy);
      gl.uniform1f(this.u(p, "uGather"), c.gather);
      gl.uniform1f(this.u(p, "uSplit"), splitEnv);
      gl.uniform1f(this.u(p, "uSplitCluster"), this.split.cluster);
      gl.uniform1f(this.u(p, "uBreath"), 1 + 0.028 * Math.sin(this.t * 0.85));
      gl.uniform1f(this.u(p, "uAmber"), c.amber);
    };

    // Rings (start-up: outlines expand from the centre).
    const rp = this.programs.ring;
    gl.useProgram(rp);
    gl.bindVertexArray(this.vaos.ring);
    gl.uniformMatrix4fv(this.u(rp, "uProj"), false, proj);
    gl.uniformMatrix4fv(this.u(rp, "uView"), false, view);
    gl.uniform2fv(this.u(rp, "uShift"), shift);
    gl.uniform1f(this.u(rp, "uAmber"), c.amber);
    const ringIn = smooth(0.04, 0.42, boot);
    this.rings.forEach((r, i) => {
      const expand = smooth(0.04 + i * 0.05, 0.36 + i * 0.05, boot);
      const m = mul(mul(model, r.tilt), mul(rotZ(r.phase), scaleM(r.radius * (0.15 + 0.85 * expand))));
      gl.uniformMatrix4fv(this.u(rp, "uModel"), false, m);
      gl.uniform1f(this.u(rp, "uAlpha"), r.alpha * 2.2 * ringIn * (0.8 + 0.25 * c.ring / 2.8) * (1 + c.energy * 0.6));
      gl.uniform1f(this.u(rp, "uDash"), r.dash);
      gl.uniform1f(this.u(rp, "uArc"), r.arc);
      gl.uniform1f(this.u(rp, "uArcStart"), r.phase * 0.7);
      gl.uniform3fv(this.u(rp, "uColor"), r.color);
      gl.drawArrays(gl.LINE_STRIP, 0, this.ringSegments + 1);
      gl.uniformMatrix4fv(this.u(rp, "uModel"), false, mul(m, scaleM(1.004)));
      gl.drawArrays(gl.LINE_STRIP, 0, this.ringSegments + 1);
    });
    // Screen-facing scan rings: start-up outlines and thinking/responding scanning waves.
    const scan = (radius: number, alpha: number) => {
      if (alpha <= 0.002) return;
      gl.uniformMatrix4fv(this.u(rp, "uModel"), false, scaleM(radius));
      gl.uniform1f(this.u(rp, "uAlpha"), alpha);
      gl.uniform1f(this.u(rp, "uDash"), 0);
      gl.uniform1f(this.u(rp, "uArc"), 0);
      gl.uniform3fv(this.u(rp, "uColor"), [0.6, 0.96, 1]);
      gl.drawArrays(gl.LINE_STRIP, 0, this.ringSegments + 1);
    };
    if (boot < 1) for (let i = 0; i < 3; i++) { const b = clamp01((boot - i * 0.07) / 0.45); scan(0.1 + b * 2.6, (1 - b) * 0.5 * (b > 0 ? 1 : 0)); }
    if (this.state === "thinking" || this.state === "responding") {
      const period = this.state === "thinking" ? 1.4 : 1.1;
      for (let i = 0; i < 2; i++) { const x = ((this.t / period) + i * 0.5) % 1; const rr = this.state === "thinking" ? 2.6 - x * 2.2 : 0.4 + x * 2.4; scan(rr, Math.sin(Math.PI * x) * 0.16); }
    }

    // Neural connections (fade in once the core has formed).
    const lp = this.programs.line;
    common(lp);
    gl.uniform1f(this.u(lp, "uConn"), c.conn * smooth(0.6, 0.95, boot));
    gl.bindVertexArray(this.vaos.line);
    gl.drawArrays(gl.LINES, 0, Math.floor((this.edgeVertexCount * this.drawFraction) / 2) * 2);

    // Particles.
    const pp = this.programs.particle;
    common(pp);
    gl.uniform1f(this.u(pp, "uBoot"), boot);
    gl.uniform1f(this.u(pp, "uHasLogo"), this.hasLogo);
    gl.uniform1f(this.u(pp, "uPx"), px * 6);
    gl.uniform1f(this.u(pp, "uWaveR"), this.wave.r);
    gl.uniform1f(this.u(pp, "uWaveAmp"), this.wave.amp * (boot < 1 ? 0 : 1));
    gl.uniform1f(this.u(pp, "uBright"), c.bright);
    gl.uniform1f(this.u(pp, "uLogoPhase"), this.logoPhase());
    gl.bindVertexArray(this.vaos.particle);
    gl.drawArrays(gl.POINTS, 0, Math.floor(this.particleCount * this.drawFraction));

    // Central energy source (drawn last, bloom-like).
    const gp = this.programs.glow;
    gl.useProgram(gp);
    gl.bindVertexArray(this.vaos.glow);
    const centre = mul(proj, mul(view, model));
    const cx = centre[12] / centre[15] + shiftX, cy = centre[13] / centre[15];
    const radiusPx = Math.min(this.width, this.height) * 0.62;
    gl.uniform2f(this.u(gp, "uCenter"), cx, cy);
    gl.uniform2f(this.u(gp, "uRadius"), (radiusPx / this.width) * 2, (radiusPx / this.height) * 2);
    const ignite = smooth(0, 0.08, boot) * (boot < 0.15 ? 1.6 : 1) * (1 - 0.72 * this.logoPhase());
    gl.uniform1f(this.u(gp, "uIntensity"), c.center * ignite * (1 + 0.08 * Math.sin(this.t * 1.7)));
    gl.uniform1f(this.u(gp, "uTime"), this.t);
    gl.uniform1f(this.u(gp, "uAmber"), c.amber);
    gl.uniform1f(this.u(gp, "uShock"), this.shock.a);
    gl.uniform1f(this.u(gp, "uShockR"), Math.max(0, this.shock.r) * 0.3);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }
}

export function webgl2Available(): boolean {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return !!gl;
  } catch { return false; }
}
