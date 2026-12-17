import { PhaseDirective } from './PhaseDirective';
import { useState, useRef, useEffect, useMemo, type KeyboardEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { Alert } from './ui/Alert';
import { toButtonProcedure, BASE_SCAFFOLD } from '@memex/shared';
import { useChat } from './ChatContext';
import { useOrgScaffoldBlocks } from '../hooks/useOrgScaffoldBlocks';
import { useMcpToolCalled } from '../hooks/useMcpToolCalled';
import { useTelemetry } from '../hooks/useTelemetry';
import { ChatMarkdown } from './chat/ChatMarkdown';
import { ContextChipBar } from './chat/ContextChipBar';
import { UiToolRenderer } from './chat/ui-tools';
import { AgentIntro } from './chat/AgentIntro';
import { useChatCollapse } from './chat/ChatCollapseContext';
import { TextArea } from './ui/TextArea';
import { Button } from './ui';
import { PublicAuthButtons } from './PublicAccessControls';
import { MindsetAgentHost } from '../mindset/MindsetAgentHost';
import { orgGuidanceText, useMindsetConfig } from '../mindset/useMindsetConfig';

// spec-283: the four Spec review actions, re-homed from the Spec page into the
// agent's idle/empty state (dec-1…dec-4). The prompts are STATIC scaffold text
// (no `{placeholder}` interpolation — see `opening-review-*` in
// scaffold-data.ts), so the agent fires them with `context: {}` and no doc
// context beyond the Org appends, mirroring DocDocument's `sendReviewPrompt`
// direct-injection path. Labels/ids match the page's old REVIEW_ACTIONS.
// spec-482 (t-7): the agent-facing seed for the post-creation landing opening
// turn. It never shows as a user bubble (startCreationLandingTurn streams only
// the assistant recap); the server keys the landing recap off the request's
// `creationLanding: true` flag, so this is just the trigger text.
const CREATION_LANDING_SEED =
  "I've just created this Spec. Give me a short recap of what we captured and what the best next step is.";

const REVIEW_ACTIONS: { label: string; buttonId: string }[] = [
  { label: 'Summarise Spec', buttonId: 'opening-review-summarise' },
  { label: 'Security review', buttonId: 'opening-review-security' },
  { label: 'Design review', buttonId: 'opening-review-design' },
  { label: 'Architecture review', buttonId: 'opening-review-architecture' },
];

/**
 * spec-111 t-9 — agent panel access states (dec-2):
 *   - anonymous visitor (`isAuthenticated === false`) → "Sign in to chat"
 *     placeholder, no agent access.
 *   - signed-in non-member (`readOnly === true`) → agent active in read-only
 *     mode (a banner makes the limitation explicit; server-side the MCP gate
 *     blocks mutating tools — t-4).
 *   - org member (defaults) → full read+write agent, unchanged.
 *
 * Both props default so existing org-member call sites stay byte-for-byte the
 * same. The parent (t-8 DocumentShell) passes the real auth/membership values.
 */
export interface ChatPanelProps {
  /** False → anonymous visitor; render the sign-in placeholder. Default true. */
  isAuthenticated?: boolean;
  /** True → signed-in non-member; agent runs read-only. Default false. */
  readOnly?: boolean;
}

// spec-247 dec-3 (ac-11): the panel header. "Spec assistant" names the job;
// the "private chat" qualifier keeps the old name's privacy connotation.
function AssistantHeading() {
  return (
    <h3 className="chat-heading text-sm font-medium text-secondary">
      Spec assistant{' '}
      <span className="text-xs font-normal text-muted">· private chat</span>
    </h3>
  );
}

// spec-389: the right-aligned header controls shared by every agent — Clear (only
// once a conversation exists) and Collapse (only when the docking shell supports
// it, via ChatCollapseContext). One component so the scoped and default headers
// stay identical.
function HeaderControls({
  showClear,
  onClear,
  onCollapse,
}: {
  showClear: boolean;
  onClear: () => void;
  onCollapse?: () => void;
}) {
  if (!showClear && !onCollapse) return null;
  return (
    <div className="flex items-center gap-3">
      {showClear && (
        <button
          onClick={onClear}
          className="text-xs text-muted hover:text-primary transition-colors"
        >
          Clear
        </button>
      )}
      {onCollapse && (
        <button
          type="button"
          onClick={onCollapse}
          data-testid="chat-collapse"
          aria-label="Collapse agent panel"
          title="Collapse panel"
          className="chat-iconbtn flex-none text-muted hover:text-primary transition-colors"
        >
          {/* Double chevron-left — collapse toward the left edge it lives on. */}
          <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M11 19l-7-7 7-7M19 19l-7-7 7-7" />
          </svg>
        </button>
      )}
    </div>
  );
}

// spec-247 dec-3 (ac-12): the permanent grounding line — visible without any
// interaction, under the header. Discloses GROUNDING, not capability (the web
// agent shares the MCP tool catalog per spec-14 dec-4): it works on this spec
// and has not read the user's code; code-grounded answers come from a
// connected coding agent (the spec-201 setup surface).
function GroundingLine() {
  return (
    <div
      data-testid="chat-grounding-line"
      className="flex-none px-4 py-1.5 border-b border-edge text-[11px] leading-snug text-muted"
    >
      {/* The link to connect a coding agent moved out of the panel: the Spec page's bar
          offers "Connect your agent" (spec-page redesign; spec-247 ac-12 to be revised). */}
      Works on this spec. Hasn't read your code.
    </div>
  );
}

// spec-247 dec-3 (ac-13): detect code-shaped claims in assistant output so the
// grounding disclosure can sit ADJACENT to exactly the messages that make
// them. Deliberately conservative: fenced code blocks, file-extension paths,
// or talk of implementation ACs — the moments a reader might take a code claim
// on authority.
export function makesCodeShapedClaims(content: string): boolean {
  if (/```/.test(content)) return true;
  // A path-like token ending in a code-file extension (src/foo/bar.ts, a.py).
  if (/\b[\w.-]+(?:\/[\w.-]+)+\.[a-z]{1,8}\b/i.test(content)) return true;
  if (/\b[\w-]+\.(ts|tsx|js|jsx|mjs|cjs|py|go|rb|java|rs|c|cpp|cs|php|swift|kt|sql|sh|yml|yaml|toml)\b/.test(content)) return true;
  if (/implementation ac/i.test(content)) return true;
  return false;
}

export function ChatPanel({ isAuthenticated = true, readOnly = false }: ChatPanelProps = {}) {
  const { messages, isStreaming, error, sendMessage, stopStreaming, clearChat, respondedToolIds, respondToUiTool, docId, doc, nextStep, contextChips, isDriftMode, isScaffoldMode, isStandardsMode, isIssuesMode, isSkillsMode, startCreationLandingTurn, specMapNavigation } = useChat();
  // spec-389: the docking shell (ResizableChatRail / DocumentShell) injects a
  // collapse handler when the panel can close to its strip; absent → no control.
  const { onCollapse } = useChatCollapse();
  // spec-389 (dec-1/dec-2): the memex-scoped agents (drift, scaffold, standards,
  // issues) share one panel shape — a simple heading + Clear and a static intro
  // card, no doc-grounding line. `scopedMode` picks the heading + intro registry key.
  const scopedMode = isDriftMode
    ? 'drift'
    : isScaffoldMode
    ? 'scaffold'
    : isStandardsMode
    ? 'standards'
    : isIssuesMode
    ? 'issues'
    : isSkillsMode
    ? 'skills'
    : null;
  const SCOPED_HEADINGS: Record<string, string> = {
    drift: 'Drift agent',
    scaffold: 'Scaffold assistant',
    standards: 'Standards agent',
    issues: 'Issues agent',
    skills: 'Skills agent',
  };
  // spec-283 dec-1: the review buttons are POSTURE-INDEPENDENT — gated solely on
  // the Spec's phase (`doc.status==='specify'`, already exposed by useChat) and
  // an idle conversation (`messages.length===0`). Nothing about the viewer is
  // threaded in; ChatContext stays untouched.
  const orgBlocks = useOrgScaffoldBlocks();
  const showReviewActions = doc?.status === 'specify' && messages.length === 0;

  const sendReviewPrompt = (buttonId: string) => {
    // The four review prompts carry no `{placeholder}` tokens, so an empty
    // context resolves them fully; orgBlocks splice in any Org appends. They seed
    // the in-app agent, so they take the agent's projection (spec-697 dec-3).
    const prompt = toButtonProcedure({ dataset: BASE_SCAFFOLD, buttonId, context: {}, orgBlocks });
    if (prompt === null) {
      const message = `ChatPanel: no PromptButtonNode found for buttonId="${buttonId}"`;
      if (import.meta.env.DEV) throw new Error(message);
      // eslint-disable-next-line no-console
      console.error(message);
      return;
    }
    sendMessage(prompt);
  };
  // spec-143 t-4 (dec-6) / spec-360 t-1: in drift / scaffold mode the agent is
  // LIVE on arrival (no bound doc), so the input is enabled before any context chip.
  const canChat = !!docId || contextChips.length > 0 || isDriftMode || isScaffoldMode || isStandardsMode || isIssuesMode || isSkillsMode;
  const [input, setInput] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const shouldAutoScroll = useRef(true);

  // spec-482 (t-7): the observed-traffic MCP-connected signal (dec-5,
  // journeyMilestones.mcpToolCalled). Gates the grounding line (ac-22 / ac-20) — once the
  // user reads as connected, the "connect a coding agent" line is hidden. Defaults
  // false until the journey read resolves — so the not-connected surface shows first.
  const mcpToolCalled = useMcpToolCalled(isAuthenticated);
  const { track } = useTelemetry(true);

  // spec-482 (t-7): the post-creation landing seam. NewSpecModal's create-and-open
  // path tags the navigation with `state.creationLanding` (React Router). We latch
  // it against the docId it arrives with — so a normal in-app open (no flag) never
  // shows the landing, and navigating to a DIFFERENT freshly-created Spec re-latches
  // — then fire the recap opening turn + the landing telemetry ONCE per landed Spec.
  const location = useLocation();
  const landingFlag =
    (location.state as { creationLanding?: boolean } | null)?.creationLanding === true;
  const [landingDocId, setLandingDocId] = useState<string | null>(null);
  useEffect(() => {
    if (landingFlag && docId && landingDocId !== docId) setLandingDocId(docId);
  }, [landingFlag, docId, landingDocId]);
  // The landing surface only makes sense on the doc/spec agent (never a scoped
  // memex agent) and only while the bound doc is the one we landed on.
  const isCreationLanding = !!docId && docId === landingDocId && !scopedMode;

  const landingHandledRef = useRef<string | null>(null);
  // spec-585: the engine decides where the landing turn goes, so wait for it.
  const landingConfig = useMindsetConfig();
  const { expectExternalAgent } = useChat();
  useEffect(() => {
    if (landingConfig === undefined) return;
    if (!isCreationLanding || !docId) return;
    if (landingHandledRef.current === docId) return;
    landingHandledRef.current = docId;
    // On Mindset the host may still be mounting: queue the seed for it.
    expectExternalAgent(landingConfig.engines?.spec === 'mindset');
    // One flagged opening turn → the server's landing recap (no user bubble).
    startCreationLandingTurn?.(CREATION_LANDING_SEED);
    // ac-4: the landing telemetry — low-cardinality props only (phase enum + the
    // connected bool at landing), never content.
    track('spec.landing_shown', {
      phase: doc?.status,
      mcpConnected: mcpToolCalled,
    });
  }, [isCreationLanding, docId, startCreationLandingTurn, track, doc?.status, mcpToolCalled, landingConfig, expectExternalAgent]);

  // Scroll the message list itself, never scrollIntoView: that also scrolls every
  // ancestor, including the app frame's overflow-hidden boxes, and shifts the whole
  // page up under the browser's address bar (spec-page redesign).
  const scrollListToEnd = () => {
    const el = containerRef.current;
    if (!el) return;
    if (typeof el.scrollTo === 'function') el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    else el.scrollTop = el.scrollHeight;
  };

  useEffect(() => {
    if (shouldAutoScroll.current) scrollListToEnd();
  }, [messages]);

  const handleScroll = () => {
    const el = containerRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 50;
    shouldAutoScroll.current = atBottom;
  };

  // When the user responds to an in-chat UI tool, the new turn appears at the
  // BOTTOM (below the affordance they just acted on). Re-pin auto-scroll and snap
  // down so it's visibly clear the agent received the instruction — acting on a
  // UI tool shouldn't leave the response off-screen.
  const snapToBottom = () => {
    shouldAutoScroll.current = true;
    // rAF: let the click's state update flush so we scroll past the new content.
    requestAnimationFrame(scrollListToEnd);
  };
  const handleUiToolRespond = (toolId: string, result: string) => {
    snapToBottom();
    respondToUiTool(toolId, result);
  };

  const handleSend = () => {
    const text = input.trim();
    if (!text || isStreaming) return;
    setInput('');
    sendMessage(text);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  // spec-585 t-4/t-6: which engine this surface runs on — the server-owned switch.
  // While it loads, nothing renders (no legacy flash before a Mindset mount).
  const mindsetConfig = useMindsetConfig();
  const activeMode = scopedMode ?? 'spec';
  const onMindset = mindsetConfig?.engines?.[activeMode] === 'mindset' && (!!scopedMode || !!docId);
  // spec-648: a send made while this panel was closed (Discuss, Resolve, Refresh) opened
  // it and waits for the agent. A Mindset host takes it when it registers (ChatContext);
  // on the legacy engine there is no host, so once the engine is known it goes here.
  const { takePendingSends, attachChatPanel } = useChat();
  useEffect(() => attachChatPanel?.(), [attachChatPanel]);
  useEffect(() => {
    if (mindsetConfig === undefined || onMindset) return;
    for (const text of takePendingSends?.() ?? []) sendMessage(text);
  }, [mindsetConfig, onMindset, takePendingSends, sendMessage]);
  // The page's own situational awareness, merged over the server-derived context:
  // the focus chips (was the `[Focus: …]` prefix), the landing/return entry, and
  // Org-appended guidance (dec-7). Strings only.
  const mindsetPageContext = useMemo(() => {
    const ctx: Record<string, string> = {};
    if (contextChips.length > 0) ctx.focus = contextChips.map((c) => c.label).join('; ');
    if (!scopedMode) {
      ctx.entry = isCreationLanding ? 'landing' : 'return';
      // Only the Spec map page acts on render_navigate; on the tabbed page it is a no-op,
      // so the agent is told not to claim it showed the user something.
      ctx.canNavigate = String(specMapNavigation);
    }
    const guidance = orgGuidanceText(orgBlocks);
    if (guidance) ctx.orgGuidance = guidance;
    return ctx;
  }, [contextChips, scopedMode, isCreationLanding, orgBlocks, specMapNavigation]);

  // spec-111 t-9 / dec-2: anonymous visitors don't get agent access — show a
  // "Sign in to chat" placeholder where the chat UI would be. This is the
  // conversion funnel: visible-but-gated agent next to readable content.
  if (!isAuthenticated) {
    return (
      <div className="flex flex-col h-full bg-surface" data-testid="chat-signin-placeholder">
        <div className="flex-none px-4 py-3 border-b border-edge flex items-center justify-between">
          <AssistantHeading />
        </div>
        {/* spec-482 (t-7 / ac-22): the grounding line disappears once the user
            reads as MCP-connected (observed traffic). */}
        {!mcpToolCalled && <GroundingLine />}
        <div className="flex-1 flex flex-col items-center justify-center px-6 text-center gap-3">
          <p className="text-sm font-medium text-primary">Sign in to chat</p>
          <p className="text-sm text-muted">
            Log in or sign up to ask the agent questions about this Memex.
          </p>
          {/* Same Log in / Sign up pair as the sidebar (PublicAuthButtons). */}
          <div className="w-full max-w-[220px]">
            <PublicAuthButtons />
          </div>
        </div>
      </div>
    );
  }

  if (mindsetConfig === undefined) {
    return <div className="flex flex-col h-full bg-surface" data-testid="chat-engine-loading" />;
  }

  // spec-585 (dec-2, std-38 cl-1): on Mindset the panel keeps its header, rail and
  // placement, and Mindset's own `<mindset-agent>` renders the conversation.
  if (onMindset) {
    return (
      <div className="flex flex-col h-full bg-surface" data-testid="chat-panel-mindset">
        <div className="flex-none px-4 py-3 border-b border-edge flex items-center justify-between">
          {scopedMode ? (
            <h3 className="text-sm font-medium text-secondary">{SCOPED_HEADINGS[scopedMode]}</h3>
          ) : (
            <AssistantHeading />
          )}
          <HeaderControls showClear onClear={clearChat} onCollapse={onCollapse} />
        </div>
        {!scopedMode && !mcpToolCalled && <GroundingLine />}
        {/* spec-585: the Memex-owned openers stay Memex's — the Spec's next step (the
            gate line's own PhaseDirective, spec-578) and the four Specify review
            prompts (spec-283), which send through the same bridge as typing. */}
        {!scopedMode && nextStep && (
          <div data-testid="assistant-next-step" className="chat-bubble flex-none mx-3 mt-3 rounded-md border border-edge bg-surface px-3 pt-2">
            <p className="chat-bubble-who mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Next step</p>
            <PhaseDirective gate={nextStep} />
          </div>
        )}
        {!scopedMode && doc?.status === 'specify' && (
          <div data-testid="agent-review-actions" className="flex-none flex flex-wrap items-center gap-2 px-3 py-2 border-b border-edge">
            {REVIEW_ACTIONS.map((action) => (
              <Button key={action.buttonId} type="button" variant="secondary" size="sm" onClick={() => sendReviewPrompt(action.buttonId)}>
                {action.label}
              </Button>
            ))}
          </div>
        )}
        {scopedMode ? (
          <MindsetAgentHost config={mindsetConfig} mode={scopedMode} subject={scopedMode} pageContext={mindsetPageContext} />
        ) : (
          <MindsetSpecAgent config={mindsetConfig} docId={docId!} pageContext={mindsetPageContext} />
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-surface">
      {/* Header. In scaffold mode keep a simple "Scaffold assistant" heading + a
          Clear control (no verbose subtitle, no code-grounding disclosure — that
          doesn't apply to the scaffold assistant). */}
      {scopedMode ? (
        <div className="flex-none px-4 py-3 border-b border-edge flex items-center justify-between">
          <h3 className="text-sm font-medium text-secondary">{SCOPED_HEADINGS[scopedMode]}</h3>
          <HeaderControls showClear={messages.length > 0} onClear={clearChat} onCollapse={onCollapse} />
        </div>
      ) : (
        <>
          <div className="flex-none px-4 py-3 border-b border-edge flex items-center justify-between">
            <AssistantHeading />
            <HeaderControls showClear={messages.length > 0} onClear={clearChat} onCollapse={onCollapse} />
          </div>
          {/* spec-482 (t-7 / ac-22, ac-20): hide the "connect a coding agent"
              grounding line once observed MCP traffic says the user is connected. */}
          {!mcpToolCalled && <GroundingLine />}
        </>
      )}

      {/* Messages */}
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-4 py-4 space-y-4"
      >
        {readOnly && (
          <div
            data-testid="chat-readonly-banner"
            className="px-3 py-2 rounded-lg bg-surface/50 border border-edge-subtle text-xs text-muted"
          >
            Read-only — the agent can answer questions and search, but can't
            make changes.
          </div>
        )}

        {/* spec-482 (dec-7, revised): there is no persistent handoff card. It
            duplicated the agent's own landing recap and was oversized, so it was
            removed. The handoff is delivered conversationally by the landing agent
            (startCreationLandingTurn fires above), with every copyable piece — the
            connect command, this Spec's URL, the coding-agent paste prompt — carried
            in a render_handoff Copy-button block, never inline (ac-5, scaffold-data
            OPENING_TIER_MCP_DISCONNECTED). The grounding-line half of dec-7 still
            gates on mcpToolCalled above (ac-22 / ac-20). */}

        {/* spec-389 t-1 (dec-1): the shared STATIC intro — shown on an empty
            thread instead of a money-costing opening LLM turn. Single-sourced
            from the AGENT_INTROS registry so every agent surface shows the same
            shaped card; the first real LLM call happens only when the user types.
            (spec-360 introduced this for the scaffold mode; generalised here.) */}
        {scopedMode && messages.length === 0 && (
          <AgentIntro mode={scopedMode} />
        )}

        {/* spec-159: opening a Spec no longer auto-activates the agent. The
            page itself carries phase, readiness, the Rubicon line, and handoff
            prompts — so the chat sits idle until the user types or clicks a
            prompt.
            spec-283: in the Specify phase the idle state also offers the four
            review actions (dec-1…dec-4). They render for EVERY viewer — member
            and read-only non-member alike (dec-3) — with the same copy for all
            (dec-2). Clicking one injects that review
            prompt straight into the chat; the block disappears the moment a
            conversation starts (messages.length > 0). */}
        {/* spec-578 t-10a (ac-29): on the new Spec page, an empty thread opens on the
            Spec's next step — the gate line's own PhaseGate, rendered by the same
            component, so the two never disagree. Static: no LLM call. */}
        {messages.length === 0 && !scopedMode && nextStep && (
          <div data-testid="assistant-next-step" className="chat-bubble mx-2 mt-4 rounded-md border border-edge bg-surface px-3 pt-3">
            <p className="chat-bubble-who mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Next step</p>
            <PhaseDirective gate={nextStep} />
          </div>
        )}
        {messages.length === 0 && showReviewActions && (
          <div
            data-testid="agent-review-actions"
            className="flex flex-col items-center gap-3 py-8"
          >
            <p className="text-sm text-muted text-center">
              Ask a question, or start with a review:
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {REVIEW_ACTIONS.map((action) => (
                <Button
                  key={action.buttonId}
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => sendReviewPrompt(action.buttonId)}
                >
                  {action.label}
                </Button>
              ))}
            </div>
          </div>
        )}
        {/* t-14: when the thread opens on the next step, that IS the opening line. */}
        {messages.length === 0 && !showReviewActions && !scopedMode && !nextStep && (
          <div className="text-sm text-muted text-center py-8">
            {canChat ? 'Ask a question about this Spec...' : 'Open a Spec to start chatting'}
          </div>
        )}

        {messages.map((msg) => {
          if (msg.role === 'user') {
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="max-w-[85%] px-3 py-2 rounded-lg text-sm bg-surface/50 border border-edge-subtle text-primary">
                  {msg.content}
                </div>
              </div>
            );
          }

          if (msg.role === 'tool_status') {
            return (
              <div key={msg.id} className="text-xs text-muted pl-1">
                {msg.content}
              </div>
            );
          }

          if (msg.role === 'assistant') {
            if (!msg.content) return null;
            return (
              <div key={msg.id} className="max-w-[95%]">
                <ChatMarkdown content={msg.content} />
                {/* spec-247 dec-3 (ac-13): when the answer makes code-shaped
                    claims, the grounding disclosure sits next to THAT output,
                    not only in the header. */}
                {makesCodeShapedClaims(msg.content) && (
                  <p
                    data-testid="code-claim-disclosure"
                    className="mt-1 text-[11px] italic text-muted"
                  >
                    Doc-grounded answer — this assistant hasn't read your code.
                    Verify code specifics with your coding agent.
                  </p>
                )}
              </div>
            );
          }

          if (msg.role === 'ui_tool' && msg.toolName && msg.toolId && msg.toolInput) {
            return (
              <UiToolRenderer
                key={msg.id}
                toolName={msg.toolName}
                toolId={msg.toolId}
                input={msg.toolInput}
                disabled={respondedToolIds.has(msg.toolId)}
                onRespond={handleUiToolRespond}
              />
            );
          }

          return null;
        })}

        {isStreaming && (
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <span className="opening-status-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span role="status">Thinking…</span>
          </div>
        )}

        {error && (
          <Alert variant="danger" size="md">
            {error}
          </Alert>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Context chips */}
      <ContextChipBar />

      {/* Input */}
      <div className="flex-none p-3 border-t border-edge">
        <div className="relative">
          <TextArea
            id="chat-input"
            data-testid="chat-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={!canChat}
            placeholder={
              scopedMode === 'drift'
                ? 'Ask about the drift…'
                : scopedMode === 'scaffold'
                ? 'Ask about the scaffold…'
                : scopedMode === 'standards'
                  ? 'Ask about the Standards…'
                  : scopedMode === 'issues'
                    ? 'Ask about the Issues…'
                    : canChat
                      ? 'Ask me anything...'
                      : 'Open a Spec first'
            }
            rows={3}
            className="chat-composer pb-11"
          />
          <div className="absolute bottom-2 right-2 flex items-center gap-1.5">
            {isStreaming && (
              <button
                onClick={stopStreaming}
                className="p-1.5 rounded-md border transition-colors border-edge text-secondary hover:border-status-danger-border hover:text-status-danger-text"
                title="Stop generating"
              >
                <svg className="w-3.5 h-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <rect x="3.5" y="3.5" width="9" height="9" rx="1" />
                </svg>
              </button>
            )}
            <Button
              onClick={handleSend}
              disabled={!input.trim() || isStreaming || !canChat}
            >
              Send
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** spec-585: the Spec agent on Mindset. spec-651: the page context goes through as is —
 *  there is no per-Spec posture to add, so every member gets the same agent. */
function MindsetSpecAgent({
  config,
  docId,
  pageContext,
}: {
  config: NonNullable<ReturnType<typeof useMindsetConfig>>;
  docId: string;
  pageContext: Record<string, string>;
}) {
  return <MindsetAgentHost config={config} mode="spec" docId={docId} subject={docId} pageContext={pageContext} />;
}
