// spec-589 t-9 — what happens to focus and to a screen reader when a pause or an
// unpause made on the Spec page lands.
//
// The control a person used is REPLACED by the act: Pause… (byline) gives way to the
// paused banner's Unpause…, and Unpause… gives way to Pause…. Left alone, focus would
// fall to <body> when the page refetches and the swap happens, and nothing would say
// the act worked. So:
//   - FOCUS: the act records a one-shot hand-off for its document; the control that
//     replaces the trigger takes focus when it mounts. A plain page load records
//     nothing, so a banner on load never steals focus. A hand-off nobody takes (a
//     failed refetch) expires instead of firing on some later visit.
//   - ANNOUNCEMENT: an always-mounted polite live region on the page says "Spec
//     paused" / "Spec unpaused". It exists before the swap, which is what makes the
//     announcement reliable — a region inserted with its text is often not read.

import { useEffect, useState, type RefObject } from 'react';

export type PauseAct = 'paused' | 'unpaused';

const ACT_EVENT = 'memex:spec-pause-act';
const HANDOFF_TTL_MS = 10_000;

interface Handoff {
  readonly docId: string;
  readonly act: PauseAct;
  readonly at: number;
}

// One pending hand-off for the whole page: only one act is ever in flight from it.
let pending: Handoff | null = null;

/** Record that `act` just succeeded on `docId`, from this page. */
export function notePauseAct(docId: string, act: PauseAct): void {
  pending = { docId, act, at: Date.now() };
  window.dispatchEvent(new CustomEvent<Handoff>(ACT_EVENT, { detail: pending }));
}

function takeHandoff(docId: string, act: PauseAct): boolean {
  const h = pending;
  if (!h || h.docId !== docId || h.act !== act) return false;
  pending = null;
  return Date.now() - h.at <= HANDOFF_TTL_MS;
}

/** On mount, focus `ref` when the act that just happened on `docId` hands focus here:
 *  `paused` to the banner's Unpause…, `unpaused` to the byline's Pause…. */
export function usePauseFocusOnMount(docId: string, act: PauseAct, ref: RefObject<HTMLElement | null>): void {
  // Mount only, by design: the hand-off belongs to the render that replaced the trigger.
  useEffect(
    () => {
      if (ref.current && takeHandoff(docId, act)) ref.current.focus();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
}

const MESSAGE: Record<PauseAct, string> = { paused: 'Spec paused', unpaused: 'Spec unpaused' };

/** The page's polite live region for pause acts on `docId`. Visually hidden. */
export function PauseAnnouncer({ docId }: { docId: string }) {
  const [message, setMessage] = useState('');
  useEffect(() => {
    function onAct(e: Event) {
      const { detail } = e as CustomEvent<Handoff>;
      if (detail?.docId === docId) setMessage(MESSAGE[detail.act]);
    }
    window.addEventListener(ACT_EVENT, onAct);
    return () => window.removeEventListener(ACT_EVENT, onAct);
  }, [docId]);
  return (
    <div role="status" aria-live="polite" className="sr-only" data-testid="spec-pause-announcer">
      {message}
    </div>
  );
}
