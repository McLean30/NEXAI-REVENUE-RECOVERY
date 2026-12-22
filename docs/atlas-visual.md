# Atlas cinematic visual upgrade

**Scope:** visual only. Atlas's behaviour, actions, prompts, data, API contracts, permissions and approvals are unchanged. Every button, option and message from before is still there, with the same calls and the same arguments.

## Files

| File | Role |
| --- | --- |
| `src/components/atlas/visual/core-engine.ts` | The intelligence core: a self-contained **WebGL2** renderer with custom **GLSL** shaders and no dependencies. A separate chunk (~8.5 KB gzipped), loaded only when the Atlas core mounts. |
| `src/components/atlas/visual/atlas-core.tsx` | Lazy-loads the engine; creates, pauses and disposes it; CSS fallback |
| `src/components/atlas/visual/atlas-visual-context.tsx` | Passes real workspace state to the stage; decides when the start-up plays |
| `src/components/atlas/visual/atlas-visual.css`, `atlas-styles.ts` | Atlas-only styles. Every class is prefixed `ax-`, so nothing applies to other pages, even though the stylesheet stays loaded after a visit (proven pixel-identical, below). |
| `src/components/atlas/atlas-environment.tsx` | Atmosphere, header, core stage, start-up choreography |
| `src/components/atlas/atlas-workspace.tsx`, `atlas-answer.tsx` | Restyled; logic unchanged. Reports its visual state. |
| `src/app/(app)/atlas/page.tsx` | Wraps the page in the environment (same title, description and links) |

The repository's Turbopack rule handles every `*.css` file as global CSS, so a CSS module would not have been scoped. The `ax-` prefix is what keeps the styles contained.

## The core

GPU motion runs from static buffers:
- 3,600–14,000 particles, by device tier: a shell, an inner volume, three independent orbital bands and halo dust;
- a neural web of nearest-neighbour connections, built **once**, with travelling pulses and rare sparks;
- five holographic rings (arcs and dashes) that rotate independently;
- a bloom-like central energy source;
- breathing, organic three-oscillator motion, and clusters that separate and reform;
- cursor parallax on desktop.

There are no per-frame particle-to-particle calculations.

**Start-up (~2.8 s), when Atlas is entered from another section:**
1. A deep-navy transition.
2. A bright cyan point.
3. Outlines expanding from the centre.
4. Particles streaming in to form the **Nexai scorpion** (sampled from `/brand/nexai-mark-large.png`).
5. The scorpion morphs into the core; neural connections ignite.
6. **ATLAS** resolves.
7. The panels slide in.

It shows no fictional system checks. It never delays data loading or input. It doesn't replay for messages or moves between conversations.

**States (only real application states):**

| State | When |
| --- | --- |
| Idle | nothing pending |
| Typing | the composer is focused and receiving keystrokes |
| Thinking | a question is being sent, or a long-running answer is still pending |
| Responding | a new answer has arrived |
| Error | amber tint; a real request failed (the existing toast message is unchanged) |

There is no "analysing" state, because the application doesn't expose one.

## Performance and safety

- **Lazy-loaded:** no other page loads the engine or the Atlas styles.
- **Tiers:** chosen by device capability (cores, memory, pointer type, screen size). There is a 60-frame median check: a device that can't keep up gets a lower resolution, then fewer particles.
- **DPR caps:** 2 (high), 1.75 (mid), 1.25 (phones).
- **Pauses:** the canvas stops rendering when the tab is hidden or the core is scrolled off-screen.
- **Cleanup on leaving:** the render loop, listeners, observers, buffers, programs and the WebGL context are all released.
- **Kept-alive routes:** Next keeps visited routes mounted but hidden, so a fresh canvas is made each time Atlas is shown.
- **Reduced motion:** one still frame, no start-up, no animation loop.
- **No WebGL2, or an engine error:** a light CSS core. Atlas keeps working.

## Tests

Run against a local production build with fictional data.

| Suite | Result |
| --- | --- |
| Atlas end-to-end | **50/50** |
| Existing browser regression suites | navigation 21/21, pilot 16/16, alignment 28/28, Build 3 39/39, live integration 18/18 |
| Unit tests | 1,276 passed |
| Typecheck, lint, production build | clean |

**What the Atlas end-to-end suite covers:**
- the start-up on entry, with input usable throughout;
- typing, thinking, responding, then back to idle;
- the compact stage, and a four-answer conversation readable with no overflow;
- every quick action still reachable;
- render pausing (60 frames/s while visible, 0 when off-screen or hidden);
- no start-up replay within Atlas;
- a real failure shown in amber, with the existing message;
- network: only the existing requests, including **exactly** the 7 Atlas server actions the test triggers;
- 8 exits and entries: rendering stops, the context is released, the start-up replays, and heap is flat (12.5–13.2 MB);
- iPhone and Android: no horizontal scroll, touch targets of 40 px or more, composer visible when focused;
- reduced motion: 0 frames/s;
- no WebGL: the fallback shows, and Atlas still answers.

**Other pages:** 10 pages, screenshotted before and after visiting Atlas in the same session (with the Atlas stylesheet still loaded), are **pixel-identical**.

**Frame rate:** in the headless *software* renderer the core runs at 34–60 fps. Real GPUs are expected to hold 60 fps, but this hasn't been measured on hardware.

Screenshots: `docs/screenshots/atlas-visual/`.
