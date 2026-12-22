"use client";

import { useEffect, useRef, useState } from "react";
import type { AtlasCoreEngine, AtlasVisualState } from "./core-engine";
import styles from "./atlas.module.css";

/**
 * The intelligence core. The WebGL engine is a separate chunk, loaded only
 * here (so no other page pays for it), started after mount, paused when hidden
 * and fully released on unmount. If WebGL2 is unavailable or anything fails,
 * a lightweight CSS rendition is shown; Atlas itself is unaffected.
 */
export function AtlasCore({ state, compact, boot }: { state: AtlasVisualState; compact: boolean; boot: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<AtlasCoreEngine | null>(null);
  const [mode, setMode] = useState<"loading" | "webgl" | "fallback">("loading");
  const latest = useRef({ state, compact });
  useEffect(() => { latest.current = { state, compact }; });

  useEffect(() => {
    let cancelled = false;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    import("./core-engine")
      .then(({ AtlasCoreEngine, webgl2Available }) => {
        if (cancelled) return;
        if (!webgl2Available()) { setMode("fallback"); return; }
        const engine = new AtlasCoreEngine(canvas, { boot, reducedMotion, logoUrl: "/brand/nexai-mark-large.png" });
        engineRef.current = engine;
        engine.setCompact(latest.current.compact);
        engine.setState(latest.current.state);
        engine.start();
        setMode("webgl");
      })
      .catch(() => { if (!cancelled) setMode("fallback"); });
    return () => { cancelled = true; engineRef.current?.dispose(); engineRef.current = null; };
    // The engine is created once per mount; state changes are pushed below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { engineRef.current?.setState(state); }, [state]);
  useEffect(() => { engineRef.current?.setCompact(compact); }, [compact]);

  return (
    <div className={styles.coreWrap} data-mode={mode} data-state={state} data-compact={compact ? "1" : "0"} aria-hidden>
      <canvas ref={canvasRef} className={styles.coreCanvas} />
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
