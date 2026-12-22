"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BookOpen } from "lucide-react";
import { AtlasCore } from "./visual/atlas-core";
import { AtlasSoundToggle, useAtlasSound } from "./visual/atlas-sound";
import { AtlasVisualContext, noteAtlasUnmounted, peekBoot } from "./visual/atlas-visual-context";
import type { AtlasVisualState } from "./visual/core-engine";
import { styles } from "./visual/atlas-styles";
import "./visual/atlas-visual.css";

/**
 * Atlas's own visual environment inside the normal NRR shell: a deep navy
 * atmosphere (fixed behind this page only), the intelligence-core stage and the
 * page header. The children (the existing workspace) render unchanged in
 * behaviour; the stage only reflects their real state.
 */
export function AtlasEnvironment({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  // First paint: a fresh load always boots, so the entrance is in the server HTML and
  // never flickers. Each time Atlas is shown, the core decides again (atlas-core.tsx).
  const [boot] = useState(() => (typeof window === "undefined" ? true : peekBoot()));
  const [state, setVisualState] = useState<AtlasVisualState>("idle");
  const [compact, setCompact] = useState(false);
  const controls = useMemo(() => ({ setVisualState, setCompact }), []);
  const stageRef = useRef<HTMLElement>(null);
  const sound = useAtlasSound(state, stageRef);

  useEffect(() => () => noteAtlasUnmounted(), []);

  return (
    <AtlasVisualContext value={controls}>
      <div className={styles.env} data-atlas-env="" data-boot={boot ? "1" : "0"} data-state={state}>
        <div className={styles.atmosphere} aria-hidden>
          <div className={styles.grid} />
          <div className={styles.vignette} />
        </div>

        <header className={`${styles.header} ${styles.enter}`} style={{ ["--d" as string]: "0.15s" }}>
          <div className="min-w-0">
            <p className={styles.eyebrow}>Nexai intelligence</p>
            <h1 className={styles.title}><span className="sr-only">{title}</span><span aria-hidden>Atlas <span className={styles.titleSub}>AI Revenue Manager</span></span></h1>
            <p className={styles.description}>{description}</p>
          </div>
          <Link href="/atlas/knowledge" className={styles.ghostButton}><BookOpen className="size-4" aria-hidden />Client knowledge</Link>
        </header>

        <section ref={stageRef} className={styles.stage} data-compact={compact ? "1" : "0"} aria-label="Atlas intelligence core">
          <AtlasCore state={state} compact={compact} onShown={sound.onShown} />
          <AtlasSoundToggle status={sound.status} onToggle={sound.toggle} volume={sound.volume} onVolume={sound.setVolume} />
          <div className={styles.wordmark} aria-hidden>
            <span className={styles.wordmarkText}>ATLAS</span>
            <span className={styles.wordmarkSub}>Revenue intelligence</span>
          </div>
        </section>

        <div className={`${styles.content} ${styles.enter}`} style={{ ["--d" as string]: "0.45s" }}>{children}</div>
      </div>
    </AtlasVisualContext>
  );
}

/** Dark placeholder while the workspace loads (keeps the environment, never blocks the core). */
export function AtlasWorkspaceSkeleton() {
  return (
    <div className="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]" aria-busy="true" aria-label="Loading Atlas">
      <div className={`${styles.skeleton} h-64`} />
      <div className="space-y-4"><div className={`${styles.skeleton} h-36`} /><div className={`${styles.skeleton} h-24`} /></div>
    </div>
  );
}

/**
 * A notice inside the Atlas environment (for example, Atlas's database changes
 * not applied here yet). States the situation plainly: Atlas can't answer
 * until the cause is fixed. Atlas-only styling; the shared light notice used
 * elsewhere is unchanged.
 */
export function AtlasNotice({ title, children, icon }: { title: string; children: ReactNode; icon: ReactNode }) {
  return (
    <div className={styles.notice} role="status">
      <span className={styles.noticeIcon} aria-hidden>{icon}</span>
      <div className="min-w-0">
        <h2 className={styles.noticeTitle}>{title}</h2>
        <div className={styles.noticeText}>{children}</div>
      </div>
    </div>
  );
}
