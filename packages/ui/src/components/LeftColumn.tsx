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
// dec-10): the page then keeps its detail inline. Expanding would remount the page (the
// shell renders a different tree when collapsed), so nothing here expands the column.
import { createContext, useContext, useEffect, type ReactNode } from 'react';

export type LeftTab = 'assistant' | 'detail';

interface LeftColumnApi {
  /** Where a registered page renders its detail; null when there is no column to hold it. */
  host: HTMLElement | null;
  /** Bring a tab forward (no-op without a column). */
  showTab: (tab: LeftTab) => void;
  /** Declare that this page has a detail; returns the matching unregister. */
  register: () => () => void;
}

const noColumn: LeftColumnApi = { host: null, showTab: () => undefined, register: () => () => undefined };
const LeftColumnContext = createContext<LeftColumnApi>(noColumn);

export function LeftColumnProvider({ value, children }: { value: LeftColumnApi; children: ReactNode }) {
  return <LeftColumnContext.Provider value={value}>{children}</LeftColumnContext.Provider>;
}

/** Switch the left column's tab — e.g. "Focus chat" bringing the Assistant forward. */
export function useLeftColumn(): Pick<LeftColumnApi, 'showTab'> {
  return { showTab: useContext(LeftColumnContext).showTab };
}

/** For a page that has a detail to show: registers it while mounted, and returns the
 *  host to portal it into (null → render it inline) plus the tab switch. */
export function useLeftColumnDetail(): Pick<LeftColumnApi, 'host' | 'showTab'> {
  const { host, showTab, register } = useContext(LeftColumnContext);
  useEffect(() => register(), [register]);
  return { host, showTab };
}
