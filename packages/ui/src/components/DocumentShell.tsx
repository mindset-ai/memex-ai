import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useMatch } from 'react-router-dom';
import { Group, Panel, Separator, type PanelImperativeHandle, type PanelSize } from 'react-resizable-panels';
import { isDesktopShell } from '../desktop/bridge';
import { ChatPanel } from './ChatPanel';
import { ChatCollapseProvider } from './chat/ChatCollapseContext';
import { CollapsedChatStrip } from './chat/CollapsedChatStrip';
// spec-415 (dec-1): the drift panel honours the SAME pixel floor as the rails
// (standards/issues/scaffold) instead of a viewport percentage, so it can't shrink
// below the shared minimum on laptop/tablet widths. react-resizable-panels v4
// accepts a "<n>px" minSize. defaultSize/maxSize stay percentages — shared MINIMUM only.
import { CHAT_MIN_W } from './chat/chatPanelWidth';
import { useChat } from './ChatContext';
import { useAuth } from './AuthContext';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { LeftColumnProvider, type LeftTab } from './LeftColumn';

function ResizeHandle() {
  return (
    <Separator className="w-px transition-all cursor-col-resize hover:w-1 bg-edge hover:bg-edge-strong active:bg-edge-strong" />
  );
}

// spec-389: collapse the agent panel to its strip — same affordance as the docked
// scaffold/standards/issues rails. The closed state is PER-AGENT, not shared: this
// shell hosts two distinct agents (the doc/spec assistant and the drift agent), so
// the preference is keyed by which one is active. Persisted in localStorage.
const COLLAPSE_KEY_BASE = 'memex:doc-chat-collapsed';
// The collapsed strip's width (CollapsedChatStrip is `w-12`).
const STRIP_W = 48;
// The open column's standard width (v10's slimmer default).
const CHAT_DEFAULT_SIZE = '24%';
function readCollapsed(key: string): boolean {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem(key) === '1';
}

export function DocumentShell({ children }: { children: ReactNode }) {
  // spec-111 t-9 — feed ChatPanel the three public-access states (dec-2):
  //   - anonymous (no session) → "Sign in to chat" placeholder.
  //   - signed-in non-member on a public Memex → read-only agent.
  //   - org member → full agent (the defaults). canWrite is per-Memex, so
  //     readOnly only fires for a signed-in caller who can't write here.
  const { isAuthenticated } = useAuth();
  const location = useLocation();
  const access = useMemexAccess(location.pathname);
  const readOnly = isAuthenticated && !access.canWrite;

  // The active agent identity. This shell only ever hosts the drift agent or the
  // doc/spec assistant, so isDriftMode is the distinguishing bit. The drift route
  // flips this on after mount (OpeningDriftController), hence the re-sync below.
  const { isDriftMode } = useChat();
  const agent = isDriftMode ? 'drift' : 'spec';
  const collapseKey = `${COLLAPSE_KEY_BASE}:${agent}`;
  const label = isDriftMode ? 'Drift' : 'Assistant';
  // t-14: the new page's tab names the job, as the prototype and the panel's own head do.
  const tabLabel = isDriftMode ? 'Drift' : 'Spec assistant';

  // spec-516 dec-10: a Spec page hosted in the DESKTOP shell hides the web agent
  // entirely and gives the Spec the full width.
  //
  // The desktop client gives a Spec its own tab split into two columns — a column
  // reserved for a later coding session on the left, the Spec on the right. This
  // shell already splits a Spec into two columns of its own, so composed inside
  // that tab a Spec rendered THREE columns: reserved placeholder, this agent rail,
  // canvas. Two narrow left rails competing, one of them deliberately empty until
  // spec-322 lands — worse than the full-width page the desktop layout set out to
  // improve on.
  //
  // It is settled HERE rather than in the shell because the page must own what the
  // page draws: the alternative was the desktop injecting CSS to suppress a
  // surface we chose to render, which would be brittle against any change in here
  // and invisible to these tests. Same division of labour as spec-304 dec-19.
  //
  // SPEC PAGES ONLY. Every other document page keeps its agent in the desktop app,
  // and a plain browser is untouched (isDesktopShell() is false there).
  const specPageMatch = useMatch('/:namespace/:memex/specs/:id');
  // `/:ns/:mx/specs/:id` also matches the literal `specs/tags` manage-tags surface
  // (spec-418 t-5), which is not a Spec — exclude it, exactly as AppShell does.
  const onSpecPage = !!specPageMatch && specPageMatch.params.id !== 'tags';
  // Spec sub-pages (`specs/:id/tasks/t-1`, `…/decisions/dec-2`, …) count too: the
  // desktop's own matcher treats them as "a Spec is open" and renders two columns,
  // so if we kept the rail here a sub-page would be three columns again.
  const onSpecChildPage = !!useMatch('/:namespace/:memex/specs/:id/:childType/:childId');
  const hideAgentForDesktop = isDesktopShell() && (onSpecPage || onSpecChildPage);

  const [collapsed, setCollapsedState] = useState<boolean>(() => readCollapsed(collapseKey));
  // Mirrors `collapsed` synchronously: a page may close the column and ask for a tab in
  // the same commit (spec-645: the Spec page closes on open; a deep link then shows its
  // item's Detail), and showTab must see the close, not the render before it.
  const collapsedRef = useRef(collapsed);
  const setCollapsed = useCallback((next: boolean) => {
    collapsedRef.current = next;
    setCollapsedState(next);
  }, []);

  // Adopt the active agent's saved state whenever the agent identity changes.
  // This only READS — persistence happens in the toggle handler — so switching
  // agents can never clobber the other agent's stored preference.
  useEffect(() => {
    setCollapsed(readCollapsed(collapseKey));
  }, [collapseKey, setCollapsed]);

  const setCollapsedPersist = useCallback(
    (next: boolean) => {
      setCollapsed(next);
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(collapseKey, next ? '1' : '0');
      }
    },
    [collapseKey, setCollapsed],
  );

  // spec-578 t-10b (ac-28): a page may hand this column its detail (LeftColumn.tsx).
  // While one is registered the column shows Assistant | Detail tabs; the host for the
  // Detail tab exists only when the column is open (collapsed or desktop → no host,
  // and the page keeps its detail inline).
  const [tab, setTab] = useState<LeftTab>('assistant');
  const [detailOwners, setDetailOwners] = useState(0);
  const [detailHost, setDetailHost] = useState<HTMLDivElement | null>(null);
  const register = useCallback(() => {
    setDetailOwners((n) => n + 1);
    return () => setDetailOwners((n) => n - 1);
  }, []);
  useEffect(() => {
    if (detailOwners === 0) setTab('assistant');
  }, [detailOwners]);
  const columnOpen = !hideAgentForDesktop && !collapsed;
  // spec-588 dec-2: asking for a tab while the column is collapsed expands it on that
  // tab (an ordinary, persisted expand). The page is never rebuilt by the expand
  // (dec-1), so the tab it asked for has its content. The desktop shell has no column.
  const showTab = useCallback(
    (next: LeftTab) => {
      if (hideAgentForDesktop) return;
      if (collapsedRef.current) setCollapsedPersist(false);
      setTab(next);
    },
    [hideAgentForDesktop, setCollapsedPersist],
  );
  // spec-645 ac-4: the Spec page opens with its assistant closed. A visit-only collapse:
  // the stored preference is left alone, so other surfaces keep theirs.
  const close = useCallback(() => setCollapsed(true), [setCollapsed]);
  const leftColumn = useMemo(
    () => ({
      host: columnOpen ? detailHost : null,
      available: !hideAgentForDesktop,
      open: columnOpen,
      showTab,
      close,
      register,
    }),
    [hideAgentForDesktop, columnOpen, detailHost, showTab, close, register],
  );
  // spec-588 dec-1: collapsing only shrinks the chat panel to the strip's width; the
  // page stays where it is in the tree, so a toggle never rebuilds it. The panel's
  // size follows `collapsed`, and a drag that collapses or expands the panel updates
  // the preference in turn.
  const chatPanel = useRef<PanelImperativeHandle | null>(null);
  // The width the column last had open. The library's expand() reopens at the panel's
  // minSize, not at its previous width (measured on int after #850: 345px → 300px), so
  // the shell remembers the open width itself and restores it with resize().
  const lastOpenSize = useRef(CHAT_DEFAULT_SIZE);
  useEffect(() => {
    const panel = chatPanel.current;
    if (!panel) return;
    if (collapsed && !panel.isCollapsed()) panel.collapse();
    else if (!collapsed && panel.isCollapsed()) panel.resize(lastOpenSize.current);
  }, [collapsed, chatPanel]);
  const onChatResize = useCallback(
    (size: PanelSize) => {
      // Unmeasured (0px) is no answer: only a laid-out size moves the preference.
      if (size.inPixels === 0) return;
      const atStrip = size.inPixels <= STRIP_W + 1;
      if (!atStrip) lastOpenSize.current = `${size.asPercentage}%`;
      if (atStrip !== collapsed) setCollapsedPersist(atStrip);
    },
    [collapsed, setCollapsedPersist],
  );

  const hasDetail = detailOwners > 0;
  const showingDetail = hasDetail && tab === 'detail';

  // Desktop-hosted Spec (spec-516 dec-10): no agent at all — not the panel, and
  // not the collapsed strip either. The strip would be a second narrow rail beside
  // the desktop's reserved column, which is the very thing this avoids, so the
  // whole rail is gone rather than merely narrowed. Checked BEFORE `collapsed` so a
  // stored collapse preference cannot resurrect it as a strip.
  if (hideAgentForDesktop) {
    return (
      <LeftColumnProvider value={leftColumn}>
        <main className="flex-1 h-full overflow-y-auto">{children}</main>
      </LeftColumnProvider>
    );
  }

  return (
    // Group id is versioned: react-resizable-panels persists the layout per
    // Group id, so default-size changes only reach users on a fresh id —
    // v10 ships the slimmer 24% chat default (was 32%).
    // spec-588 dec-1: ONE tree, open or collapsed — the canvas Panel, and the page in
    // it, keep their place, so collapsing or expanding never rebuilds the page.
    <Group id="memex-shell-v10" orientation="horizontal" className="h-full">
      <Panel
        id="chat"
        panelRef={chatPanel}
        collapsible
        collapsedSize={`${STRIP_W}px`}
        defaultSize={collapsed ? `${STRIP_W}px` : CHAT_DEFAULT_SIZE}
        minSize={`${CHAT_MIN_W}px`}
        maxSize="45%"
        onResize={onChatResize}
      >
        {collapsed ? (
          // spec-588 dec-4: the host lets the new design give this strip (and only
          // this shell's) the selected tab's accent look; see index.css.
          <div className="left-strip-host flex h-full">
            <CollapsedChatStrip onExpand={() => setCollapsedPersist(false)} label={label} testId="doc-chat-collapsed" />
          </div>
        ) : (
        <aside className="flex h-full flex-col">
          {hasDetail && (
            // t-14: the prototype's segmented pair — each tab with its icon, the
            // selected one filled with the accent. spec-588 dec-3: the column's one
            // collapse control sits beside the tabs, so it works from either tab.
            <div className="flex items-center pr-2">
              <div role="tablist" aria-label="Left column" className="left-tabs min-w-0 flex-1">
                {(['assistant', 'detail'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    role="tab"
                    id={`left-tab-${t}`}
                    aria-controls={`left-panel-${t}`}
                    aria-selected={tab === t}
                    onClick={() => setTab(t)}
                    className={t === 'assistant' ? 'left-tab-assistant' : undefined}
                  >
                    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                      {t === 'assistant' ? (
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 5h16v11H9l-5 4z" />
                      ) : (
                        <path strokeLinecap="round" strokeLinejoin="round" d="M7 3h7l5 5v13H7zM10 12h6M10 16h6" />
                      )}
                    </svg>
                    {t === 'assistant' ? tabLabel : 'Detail'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setCollapsedPersist(true)}
                data-testid="left-collapse"
                aria-label="Collapse agent panel"
                title="Collapse panel"
                className="chat-iconbtn flex-none text-muted hover:text-primary transition-colors"
              >
                {/* Double chevron-left, as ChatPanel's own control. */}
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M11 19l-7-7 7-7M19 19l-7-7 7-7" />
                </svg>
              </button>
            </div>
          )}
          <div className="relative min-h-0 flex-1">
            {/* The assistant stays mounted behind the Detail tab, so a conversation
                in progress survives a look at an item. */}
            {/* Hidden by visibility, not display: the panel keeps its layout, so a
                reply streamed while Detail is shown still scrolls it to the bottom
                (#762 review L1). */}
            <div
              id="left-panel-assistant"
              role={hasDetail ? 'tabpanel' : undefined}
              aria-labelledby={hasDetail ? 'left-tab-assistant' : undefined}
              className="absolute inset-0"
              aria-hidden={showingDetail || undefined}
              style={showingDetail ? { visibility: 'hidden' } : undefined}
            >
              {/* With tabs the tab bar carries the collapse control (dec-3); the chat
                  header shows none, so there is never a second one. */}
              <ChatCollapseProvider onCollapse={hasDetail ? undefined : () => setCollapsedPersist(true)}>
                <ChatPanel isAuthenticated={isAuthenticated} readOnly={readOnly} />
              </ChatCollapseProvider>
            </div>
            <div
              ref={setDetailHost}
              id="left-panel-detail"
              role={hasDetail ? 'tabpanel' : undefined}
              aria-labelledby={hasDetail ? 'left-tab-detail' : undefined}
              data-testid="left-detail"
              hidden={!showingDetail}
              className="absolute inset-0 overflow-y-auto p-3"
            />
          </div>
        </aside>
        )}
      </Panel>

      <ResizeHandle />

      <Panel id="canvas" minSize="55%">
        <main className="h-full overflow-y-auto">
          <LeftColumnProvider value={leftColumn}>{children}</LeftColumnProvider>
        </main>
      </Panel>
    </Group>
  );
}
