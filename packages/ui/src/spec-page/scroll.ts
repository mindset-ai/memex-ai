// spec-page redesign — scrolling within the Spec page.

/** Scroll the page's own scroll area to an element — never scrollIntoView, which also
 *  scrolls the app frame's overflow-hidden boxes and shifts the whole app. The fixed
 *  control bar is allowed for, and a comment is centred. */
export function scrollToId(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  // An item inside a closed fold (rejected decisions, retired criteria, closed issues)
  // opens its fold first, so a link to it lands somewhere visible.
  for (let p = el.parentElement; p; p = p.parentElement) if (p instanceof HTMLDetailsElement && !p.open) p.open = true;
  const scroller = scrollParent(el);
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const barHeight = document.querySelector<HTMLElement>('[data-testid="spec-control-bar"]')?.offsetHeight ?? 0;
  const elTop = el.getBoundingClientRect().top;
  const boxTop = scroller ? scroller.getBoundingClientRect().top : 0;
  const current = scroller ? scroller.scrollTop : window.scrollY;
  const offset = id.startsWith('comment-') ? (scroller?.clientHeight ?? window.innerHeight) / 2 - el.offsetHeight / 2 : barHeight + 16;
  const top = Math.max(0, current + elTop - boxTop - offset);
  (scroller ?? window).scrollTo({ top, behavior: reduce ? 'auto' : 'smooth' });
  el.classList.remove('spec-flash');
  void el.offsetWidth;
  el.classList.add('spec-flash');
}

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if ((y === 'auto' || y === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}
