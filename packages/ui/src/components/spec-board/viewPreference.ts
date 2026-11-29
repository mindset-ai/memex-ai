// spec-647 dec-3 — List or Board, per person, kept in this browser only.
//
// Every storage access is wrapped: a private window, blocked site data or a throwing
// accessor reads as "nothing remembered", which is List. Nothing here reaches the server.

export type SpecsView = 'list' | 'board';

export const SPECS_VIEW_KEY = 'memex:specs:view';

export function readSpecsView(): SpecsView {
  try {
    return window.localStorage.getItem(SPECS_VIEW_KEY) === 'board' ? 'board' : 'list';
  } catch {
    return 'list';
  }
}

export function writeSpecsView(view: SpecsView): void {
  try {
    window.localStorage.setItem(SPECS_VIEW_KEY, view);
  } catch {
    // Unavailable storage: the choice holds for this visit only.
  }
}
