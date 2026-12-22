"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Volume2, VolumeX } from "lucide-react";
import type { AtlasVisualState } from "./core-engine";
import type { AtlasAudio } from "./atlas-audio";
import { styles } from "./atlas-styles";

/** Sound preference on this device only. Muted until the owner turns it on. */
export const SOUND_PREF_KEY = "nrr.atlas.sound";
type Status = "off" | "starting" | "on" | "blocked" | "unsupported";

function readPref(): boolean {
  try { return window.localStorage.getItem(SOUND_PREF_KEY) === "on"; } catch { return false; }
}
function writePref(on: boolean) {
  try { window.localStorage.setItem(SOUND_PREF_KEY, on ? "on" : "off"); } catch { /* storage unavailable: preference lasts this visit */ }
}

/**
 * Atlas's optional sound. Never plays until the owner has switched it on with a
 * click or tap (browsers require that, and nothing here tries to get round it).
 * If the browser blocks audio on a later visit, the toggle says so and one tap
 * enables it. Silent and suspended whenever the tab is hidden or the core is
 * scrolled off-screen; fully released when Atlas is left.
 */
export function useAtlasSound(state: AtlasVisualState, stageRef: RefObject<HTMLElement | null>) {
  const audioRef = useRef<AtlasAudio | null>(null);
  const bootAtRef = useRef<number>(-1);
  const [status, setStatus] = useState<Status>("off");

  const create = useCallback(async () => {
    const { AtlasAudio } = await import("./atlas-audio");
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    audioRef.current ??= new AtlasAudio({ reducedMotion });
    return audioRef.current;
  }, []);

  /** Start (or retry) audio. From a click this is a user gesture; on entry it only succeeds if the browser allows it. */
  const start = useCallback(async () => {
    if (!(window.AudioContext ?? (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext)) { setStatus("unsupported"); return; }
    setStatus("starting");
    const a = await create();
    const running = await a.unlock();
    if (audioRef.current !== a) return;
    setStatus(running ? "on" : "blocked");
    // Entered moments ago and the browser allowed sound: play the start-up with the formation.
    if (running && bootAtRef.current > 0 && performance.now() - bootAtRef.current < 400) a.intro();
  }, [create]);

  // On each visit: if the owner had sound on, try to resume (may be blocked until a tap). Release on leave.
  useEffect(() => {
    // Deferred one tick: the status update happens after this effect, not inside it.
    if (readPref()) void Promise.resolve().then(start);
    return () => {
      const a = audioRef.current; audioRef.current = null; bootAtRef.current = -1;
      void a?.dispose();
      setStatus(readPref() ? "starting" : "off");
    };
  }, [start]);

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

  /** Called by the core when Atlas is shown; boot = the start-up is playing. */
  const onShown = useCallback((boot: boolean) => {
    if (!boot) return;
    bootAtRef.current = performance.now();
    const a = audioRef.current;
    if (a && a.contextState === "running") a.intro();
  }, []);

  const toggle = useCallback(async () => {
    if (status === "on" || status === "starting") {
      writePref(false);
      const a = audioRef.current; audioRef.current = null;
      setStatus("off");
      await a?.dispose();
      return;
    }
    writePref(true);
    await start();
  }, [status, start]);

  return { status, toggle, onShown };
}

export function AtlasSoundToggle({ status, onToggle }: { status: Status; onToggle: () => void }) {
  if (status === "unsupported") return null;
  const on = status === "on";
  const label = status === "blocked" ? "Sound blocked by the browser: tap to enable" : status === "starting" ? "Sound: starting" : on ? "Sound on" : "Sound off";
  return (
    <button type="button" className={styles.soundToggle} data-sound={status} aria-pressed={on} aria-label={`${label}. Atlas sound effects.`} title={label} onClick={onToggle}>
      {on || status === "starting" ? <Volume2 className="size-4" aria-hidden /> : <VolumeX className="size-4" aria-hidden />}
      <span className={styles.soundLabel}>{status === "blocked" ? "Tap to enable sound" : on ? "Sound on" : status === "starting" ? "Sound…" : "Sound off"}</span>
    </button>
  );
}
