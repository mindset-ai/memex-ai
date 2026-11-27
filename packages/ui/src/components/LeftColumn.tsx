// spec-578 t-10b (dec-7, ac-28) — the shell's left column can carry a page's detail.
//
// In the new Spec page's build lens the left column holds two tabs, Assistant | Detail,
// so the four-column map keeps its width. The shell (DocumentShell) owns the column and
// a DOM host for the Detail tab; a page that has a detail registers itself and renders
// it into the host with a portal — the detail stays in the page's own React tree (its
// state, callbacks and contexts), and no JSX travels through context (the render loop
// HeaderSlot had to be split for). Registration is what makes the tabs appear: a page
// that registers nothing sees the column exactly as before.
//
// There is no host while the column is collapsed or absent (the desktop client, spec-516
// dec-10): the page then keeps its detail inline. spec-588 dec-2: asking for a tab while
// the column is collapsed expands it on that tab; the shell keeps one tree (dec-1), so
// the expand does not rebuild the page and the host arrives with the page's state intact.
import { createContext, useContext, useEffect, type ReactNode } from 'react';

export type LeftTab = 'assistant' | 'detail';

interface LeftColumnApi {
  /** Where a registered page renders its detail; null when there is no column to hold it. */
  host: HTMLElement | null;
  /** Whether the shell has a column at all, open or collapsed (false in the desktop client). */
  available: boolean;
  /** Whether the column is open (false when collapsed or absent). */
  open: boolean;
  /** Bring a tab forward, expanding a collapsed column (no-op without a column). */
  showTab: (tab: LeftTab) => void;
  /** Collapse the column for this visit, without changing the stored preference
   *  (spec-645 ac-4: a Spec page opens with its assistant closed). */
  close: () => void;
  /** Declare that this page has a detail; returns the matching unregister. */
  register: () => () => void;
}

const noColumn: LeftColumnApi = {
  host: null,
  available: false,
  open: false,
  showTab: () => undefined,
  close: () => undefined,
  register: () => () => undefined,
};
const LeftColumnContext = createContext<LeftColumnApi>(noColumn);

export function LeftColumnProvider({ value, children }: { value: LeftColumnApi; children: ReactNode }) {
  return <LeftColumnContext.Provider value={value}>{children}</LeftColumnContext.Provider>;
}

/** Switch the left column's tab — e.g. "Focus chat" bringing the Assistant forward. */
export function useLeftColumn(): Pick<LeftColumnApi, 'available' | 'showTab' | 'close'> {
  const { available, showTab, close } = useContext(LeftColumnContext);
  return { available, showTab, close };
}

/** For a page that has a detail to show: registers it while mounted, and returns the
 *  host to portal it into (null → render it inline) plus the tab switch. */
export function useLeftColumnDetail(): Pick<LeftColumnApi, 'host' | 'available' | 'open' | 'showTab'> {
  const { host, available, open, showTab, register } = useContext(LeftColumnContext);
  useEffect(() => register(), [register]);
  return { host, available, open, showTab };
}
