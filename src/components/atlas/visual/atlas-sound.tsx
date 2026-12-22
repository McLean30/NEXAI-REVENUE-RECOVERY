"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Volume1, Volume2, VolumeX } from "lucide-react";
import type { AtlasVisualState } from "./core-engine";
import { AtlasAudio, DEFAULT_VOLUME } from "./atlas-audio";
import { styles } from "./atlas-styles";

/** Sound and volume preferences, on this device only. Muted until the owner turns sound on. */
export const SOUND_PREF_KEY = "nrr.atlas.sound";
export const VOLUME_PREF_KEY = "nrr.atlas.volume";
type Status = "off" | "starting" | "on" | "blocked" | "unsupported";

function readPref(): boolean {
  try { return window.localStorage.getItem(SOUND_PREF_KEY) === "on"; } catch { return false; }
}
function writePref(on: boolean) {
  try { window.localStorage.setItem(SOUND_PREF_KEY, on ? "on" : "off"); } catch { /* storage unavailable: lasts this visit */ }
}
function readVolume(): number {
  try {
    const raw = window.localStorage.getItem(VOLUME_PREF_KEY);
    const v = Number(raw);
    return raw !== null && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : DEFAULT_VOLUME;
  } catch { return DEFAULT_VOLUME; }
}
function writeVolume(v: number) {
  try { window.localStorage.setItem(VOLUME_PREF_KEY, v.toFixed(2)); } catch { /* */ }
}
const supported = () => typeof window !== "undefined" && !!(window.AudioContext ?? (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext);
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const GESTURES = ["pointerdown", "keydown", "touchend"] as const;

/**
 * Atlas's optional sound. Plays nothing until the owner switches it on with a
 * click or tap; the audio is started synchronously inside that gesture (Safari
 * and iOS require this). On later visits, if the browser holds audio until the
 * page is interacted with, the toggle says so and the owner's next tap or key
 * press on the page starts it (the owner has already chosen sound on). Silent
 * whenever the tab is hidden or the core is off-screen; released on leaving.
 */
export function useAtlasSound(state: AtlasVisualState, stageRef: RefObject<HTMLElement | null>) {
  const audioRef = useRef<AtlasAudio | null>(null);
  const bootAtRef = useRef(-1);
  const introDoneRef = useRef(false);
  const volumeRef = useRef(DEFAULT_VOLUME);
  const [status, setStatus] = useState<Status>("off");
  const [volume, setVolumeState] = useState(DEFAULT_VOLUME);

  const engine = useCallback(() => {
    if (!audioRef.current) {
      const a = new AtlasAudio({ reducedMotion: reducedMotion() });
      a.setVolume(volumeRef.current);
      a.onRunningChange = (running) => { if (audioRef.current === a) setStatus(running ? "on" : "blocked"); };
      audioRef.current = a;
    }
    return audioRef.current;
  }, []);

  /** Running: play the start-up if Atlas was entered moments ago and the formation is still under way. */
  const afterStart = useCallback((a: AtlasAudio, running: boolean) => {
    if (audioRef.current !== a) return;
    setStatus(running ? "on" : "blocked");
    if (running && !introDoneRef.current && bootAtRef.current > 0 && performance.now() - bootAtRef.current < 900) { introDoneRef.current = true; a.intro(); }
  }, []);

  // Each visit: restore the volume; if the owner had sound on, try to resume. Release on leave.
  useEffect(() => {
    const v = readVolume(); volumeRef.current = v;
    let removeGestures = () => {};
    let cancelled = false;
    // Deferred one tick: state updates happen after this effect, not inside it.
    void Promise.resolve().then(async () => {
      if (cancelled) return;
      setVolumeState(v);
      if (!supported()) { setStatus("unsupported"); return; }
      if (!readPref()) return;
      setStatus("starting");
      const a = engine();
      const running = await a.tryResume();
      if (cancelled) return;
      afterStart(a, running);
      if (!running && audioRef.current === a) {
        // Held by the browser until the page is interacted with: start on the owner's next gesture here.
        const onGesture = () => { removeGestures(); if (audioRef.current !== a) return; void a.unlockFromGesture().then((ok) => afterStart(a, ok)); };
        for (const g of GESTURES) document.addEventListener(g, onGesture, { capture: true });
        removeGestures = () => { for (const g of GESTURES) document.removeEventListener(g, onGesture, { capture: true }); };
      }
    });
    return () => {
      cancelled = true;
      removeGestures();
      const a = audioRef.current; audioRef.current = null; bootAtRef.current = -1; introDoneRef.current = false;
      a?.dispose();
    };
  }, [engine, afterStart]);

  // Silent when the tab is hidden or the core is off-screen.
  useEffect(() => {
    const el = stageRef.current;
    let onScreen = true;
    const apply = () => audioRef.current?.setActive(onScreen && !document.hidden);
    const io = el ? new IntersectionObserver((e) => { onScreen = e.some((x) => x.isIntersecting); apply(); }) : null;
    if (el && io) io.observe(el);
    document.addEventListener("visibilitychange", apply);
    return () => { io?.disconnect(); document.removeEventListener("visibilitychange", apply); };
  }, [stageRef, status]);

  useEffect(() => { audioRef.current?.setState(state); }, [state, status]);

  /** Called by the core when Atlas is shown; boot = the start-up formation is playing. */
  const onShown = useCallback((boot: boolean) => {
    if (!boot) return;
    bootAtRef.current = performance.now();
    introDoneRef.current = false;
    const a = audioRef.current;
    if (a?.running) { introDoneRef.current = true; a.intro(); }
  }, []);

  /** Click/tap handler: everything that starts audio happens synchronously in here. */
  const toggle = useCallback(() => {
    if (status === "on" || status === "starting") {
      writePref(false);
      const a = audioRef.current; audioRef.current = null;
      setStatus("off");
      a?.dispose(true);
      return;
    }
    if (!supported()) { setStatus("unsupported"); return; }
    writePref(true);
    setStatus("starting");
    const a = engine();
    void a.unlockFromGesture().then((running) => {
      afterStart(a, running);
      if (running && audioRef.current === a) a.confirm();
    });
  }, [status, engine, afterStart]);

  const lastPreview = useRef(0);
  const setVolume = useCallback((v: number) => {
    volumeRef.current = v; setVolumeState(v); writeVolume(v);
    const a = audioRef.current;
    a?.setVolume(v);
    // A soft tick so the level can be judged (at most every 250 ms while dragging).
    const now = performance.now();
    if (a?.running && now - lastPreview.current > 250) { lastPreview.current = now; a.preview(); }
  }, []);

  return { status, toggle, onShown, volume, setVolume };
}

export function AtlasSoundToggle({ status, onToggle, volume, onVolume }: { status: Status; onToggle: () => void; volume: number; onVolume: (v: number) => void }) {
  if (status === "unsupported") return null;
  const on = status === "on";
  const label = status === "blocked" ? "Sound is waiting for the browser: tap to enable" : status === "starting" ? "Sound: starting" : on ? "Sound on" : "Sound off";
  const Icon = on || status === "starting" ? (volume < 0.4 ? Volume1 : Volume2) : VolumeX;
  return (
    <div className={styles.soundControls} data-sound={status}>
      {on ? (
        <input type="range" min={0} max={100} step={1} value={Math.round(volume * 100)} className={styles.soundVolume}
          aria-label="Atlas sound volume" aria-valuetext={`${Math.round(volume * 100)}%`}
          onChange={(e) => onVolume(Number(e.currentTarget.value) / 100)} />
      ) : null}
      <button type="button" className={styles.soundToggle} data-sound={status} aria-pressed={on} aria-label={`${label}. Atlas sound effects.`} title={label} onClick={onToggle}>
        <Icon className="size-4" aria-hidden />
        <span className={styles.soundLabel}>{status === "blocked" ? "Tap to enable sound" : on ? "Sound on" : status === "starting" ? "Sound…" : "Sound off"}</span>
      </button>
    </div>
  );
}
