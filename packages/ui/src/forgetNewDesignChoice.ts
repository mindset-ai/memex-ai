// spec-645 dec-3 — the new-design switch is gone (one Spec page for everyone), so the
// choice it stored in this browser is removed on load, with no notice. Blocked storage
// (private mode, site data disabled) has nothing to remove and must not break the boot.
const RETIRED_KEY = 'memex.newDesign';

export function forgetNewDesignChoice(): void {
  try {
    localStorage.removeItem(RETIRED_KEY);
  } catch {
    // Storage blocked: nothing was stored, so there is nothing to forget.
  }
}
