// spec-591 t-11 — what happens to focus and to a screen reader when Mark done lands.
//
// Mark done replaces the whole Sign off view with the Done view, so neither the button
// that opened the dialog nor this view's own announcer survives it. So, as spec-589's
// pause hand-off does on the Spec page:
//   - ANNOUNCEMENT: a polite live region on the milestone page itself (the shell's
//     `milestone-page` element, which stays mounted across the stage change), created
//     when the Sign off view mounts, so it exists before the swap (a region inserted with
//     its text is often not read). Mark done says "<ms-N> is marked done." there.
//     It sits inside the page's positioned scroller, so its `.sr-only` box never grows
//     the document (t-18).
//   - FOCUS: the page's h1, the milestone's title in the header, which the stage change
//     does not remount. It is made programmatically focusable (tabindex -1) if it is not.
// Outside the shell (a view rendered on its own) there is no page element: nothing here
// then does anything.

const PAGE = '[data-testid="milestone-page"]';
const REGION_TESTID = 'milestone-done-announcer';

function pageOf(from: Element | null): Element | null {
  return from?.closest(PAGE) ?? null;
}

function regionIn(page: Element): HTMLElement {
  const found = page.querySelector<HTMLElement>(`[data-testid="${REGION_TESTID}"]`);
  if (found) return found;
  const region = document.createElement('p');
  region.setAttribute('role', 'status');
  region.setAttribute('aria-live', 'polite');
  region.setAttribute('data-testid', REGION_TESTID);
  region.className = 'sr-only';
  page.appendChild(region);
  return region;
}

/** Make sure the page's Mark done announcer exists, before anything is announced in it. */
export function ensureMarkDoneAnnouncer(from: Element | null): void {
  const page = pageOf(from);
  if (page) regionIn(page);
}

/** Mark done committed: announce it on the page and put focus on the page's h1. */
export function handOffMarkedDone(from: Element | null, handle: string): void {
  const page = pageOf(from);
  if (!page) return;
  regionIn(page).textContent = `${handle} is marked done.`;
  const title = page.querySelector<HTMLElement>('h1');
  if (!title) return;
  if (!title.hasAttribute('tabindex')) title.setAttribute('tabindex', '-1');
  title.focus();
}
