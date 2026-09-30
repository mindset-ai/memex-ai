// spec-578 t-1 — the new-design switch: is this browser on the new design?
//
// Browser-only, like the light/dark theme (dec-9): no server write, no schema, and
// one user's choice never reaches another's view. A module-level store with
// subscribe rather than React state, so every reader (the settings toggle, the
// typography root, the Spec page) agrees on one value — the mcpPillPrefs pattern.
//
// What is stored is the explicit choice ('on' / 'off'); nothing stored means
// NEW_DESIGN_DEFAULT. So moving from the opt-in beta to default-on (dec-11 step 2)
// changes that one constant, and someone who turned it off stays off.
import { useSyncExternalStore } from 'react';

/** dec-11: off during the opt-in beta. The ONLY place the default is defined. */
export const NEW_DESIGN_DEFAULT = false;

const STORAGE_KEY = 'memex.newDesign';
const listeners = new Set<() => void>();
// Set only when storage refused the write, so the choice still holds for this tab.
let sessionChoice: boolean | null = null;

/** Whether this browser shows the new design. Blocked or garbage storage reads as the default. */
export function isNewDesignOn(): boolean {
  if (sessionChoice !== null) return sessionChoice;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'on') return true;
    if (stored === 'off') return false;
  } catch {
    // Storage blocked (private mode, site data disabled): show the default.
  }
  return NEW_DESIGN_DEFAULT;
}

/** Record the choice in this browser and notify every reader. */
export function setNewDesignOn(on: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off');
    sessionChoice = null;
  } catch (err) {
    // The choice then lasts only until reload; the toggle must still respond.
    console.warn('[new-design] could not store the choice', err);
    sessionChoice = on;
  }
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** React reader: re-renders when the choice changes anywhere in this tab. */
export function useNewDesign(): boolean {
  return useSyncExternalStore(subscribe, isNewDesignOn, () => NEW_DESIGN_DEFAULT);
}

/**
 * Keep `<html data-design="new">` in step with the switch — the attribute the new
 * typography (index.css) is scoped under. Called once in main.tsx before the first
 * render, so the page never paints in the wrong face. Returns an unsubscribe.
 */
export function syncRootWithNewDesign(): () => void {
  const apply = () => {
    if (isNewDesignOn()) document.documentElement.dataset.design = 'new';
    else delete document.documentElement.dataset.design;
  };
  apply();
  return subscribe(apply);
}
