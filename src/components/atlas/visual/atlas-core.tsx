"use client";

import { useEffect, useRef, useState } from "react";
import type { AtlasCoreEngine, AtlasVisualState } from "./core-engine";
import { consumeBoot, restoreBoot } from "./atlas-visual-context";
import { styles } from "./atlas-styles";

/**
 * The intelligence core. The WebGL engine is a separate chunk, loaded only
 * here (so no other page pays for it), started when Atlas is shown, paused when
 * hidden or off-screen and fully released (context, buffers, listeners) when
 * Atlas is left. A fresh canvas is made for every engine: Next keeps visited
 * pages mounted but hidden, so the same component can be shown again later.
 * If WebGL2 is unavailable or anything fails, a lightweight CSS rendition is
 * shown; Atlas itself is unaffected.
 */
export function AtlasCore({ state, compact, onShown }: { state: AtlasVisualState; compact: boolean; onShown?: (boot: boolean) => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<AtlasCoreEngine | null>(null);
  const [mode, setMode] = useState<"loading" | "webgl" | "fallback">("loading");
  const latest = useRef({ state, compact, onShown });
  useEffect(() => { latest.current = { state, compact, onShown }; });

  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return;
    // Start-up: only when Atlas is entered from elsewhere (decided each time Atlas is shown).
    const boot = consumeBoot();
    const shownAt = performance.now();
    const env = host.closest<HTMLElement>("[data-atlas-env]");
    if (env) env.dataset.boot = boot ? "1" : "0";
    host.dataset.bootPlayed = boot ? "1" : "0";
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const canvas = document.createElement("canvas");
    canvas.className = styles.coreCanvas;
    host.prepend(canvas);
    import("./core-engine")
      .then(({ AtlasCoreEngine, webgl2Available }) => {
        if (cancelled) return;
        if (!webgl2Available()) { setMode("fallback"); return; }
        const engine = new AtlasCoreEngine(canvas, { boot, reducedMotion, logoUrl: "/brand/nexai-mark-large.png" });
        engineRef.current = engine;
        engine.setCompact(latest.current.compact);
        engine.setState(latest.current.state);
        engine.start();
        latest.current.onShown?.(boot);
        setMode("webgl");
      })
      .catch(() => { if (!cancelled) setMode("fallback"); });
    return () => {
      cancelled = true;
      if (boot && performance.now() - shownAt < 50) restoreBoot();
      engineRef.current?.dispose();
      engineRef.current = null;
      canvas.remove();
    };
  }, []);

  useEffect(() => { engineRef.current?.setState(state); }, [state]);
  useEffect(() => { engineRef.current?.setCompact(compact); }, [compact]);

  return (
    <div ref={hostRef} className={styles.coreWrap} data-mode={mode} data-state={state} data-compact={compact ? "1" : "0"} aria-hidden>
      {mode === "fallback" && (
        <div className={styles.fallback}>
          <span className={styles.fbHalo} />
          <svg className={styles.fbRings} viewBox="0 0 200 200">
            <circle cx="100" cy="100" r="58" />
            <circle cx="100" cy="100" r="72" strokeDasharray="2 5" />
            <circle cx="100" cy="100" r="88" strokeDasharray="40 260" />
          </svg>
          <span className={styles.fbCore} />
        </div>
      )}
    </div>
  );
}
