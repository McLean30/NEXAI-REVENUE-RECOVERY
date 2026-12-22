"use client";

import { createContext, use } from "react";
import type { AtlasVisualState } from "./core-engine";

/**
 * Lets the Atlas workspace tell the visual stage what is really happening
 * (typing, waiting for Atlas, answer received, request failed) and whether a
 * conversation is on screen. Purely presentational: no data flows through it.
 */
export interface AtlasVisualControls {
  setVisualState: (s: AtlasVisualState) => void;
  setCompact: (c: boolean) => void;
}

const noop: AtlasVisualControls = { setVisualState: () => {}, setCompact: () => {} };
export const AtlasVisualContext = createContext<AtlasVisualControls>(noop);
export const useAtlasVisual = () => use(AtlasVisualContext);

/* Start-up is shown when Atlas is entered from another part of the dashboard
   (or on a fresh page load), never for re-renders or moves between Atlas
   conversations. Module state survives client-side navigation. */
let enteredFromElsewhere = true;
export function peekBoot(): boolean { return enteredFromElsewhere; }
export function consumeBoot(): boolean {
  const b = enteredFromElsewhere;
  enteredFromElsewhere = false;
  return b;
}
/** Give the start-up back if the core was torn down straight away (e.g. React's development double mount). */
export function restoreBoot() { enteredFromElsewhere = true; }
export function noteAtlasUnmounted() {
  window.setTimeout(() => { if (!window.location.pathname.startsWith("/atlas")) enteredFromElsewhere = true; }, 150);
}
