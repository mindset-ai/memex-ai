import {
  createContext,
  useContext,
  useState,
  useCallback,
  useRef,
  useEffect,
  type ReactNode,
} from 'react';
import { useAuth } from './AuthContext';
import { useAgentGraph } from '../agent/useAgentGraph';
import { setLlmAuthToken } from '../agent/llm-client';
import { setToolAuthToken } from '../agent/tool-client';
import {
  setConversationAuthToken,
  saveConversation,
  clearConversationRemote,
} from '../agent/conversation-client';
import type {
  ChatMessage,
  ContextChip,
  DocWithGraph,
} from '../api/types';
import type { MessageParam, ContentBlock, ToolUseBlock } from '../agent/types';
import { UI_TOOL_NAMES, DISPLAY_UI_TOOL_NAMES } from '../agent/types';
import { parseScaffoldProposal, type ScaffoldProposal, type GuidanceBlock } from '@memex/shared';

/** spec-389 t-2 (dec-4): where an in-app agent has navigated the on-screen
 *  surface, via the shared `render_navigate` tool. Generalised off spec-360's
 *  scaffold-only nav: `surface` selects which surface consumes it (defaults to
 *  'scaffold'); `ref` carries the standard-clause / spec-section / issue target;
 *  the scaffold dims (phase/tool/transition/button) come from
 *  GuidanceBlock['target']. `seq` increments on every navigation so repeating
 *  the SAME target still retriggers the effect. */
export type ScaffoldNavTarget = GuidanceBlock['target'] & {
  surface?: 'scaffold' | 'standard' | 'spec' | 'issue';
  ref?: string;
};
export interface ScaffoldNav {
  target: ScaffoldNavTarget;
  seq: number;
}
import { executeToolRemote } from '../agent/tool-client';
import { revealAgentPanel } from './chat/agentPanel';
import type { PhaseGate } from './PhaseDirective';
import type { AgentCallbacks } from '../agent/graph';

interface ChatState {
  messages: ChatMessage[];
  isStreaming: boolean;
  error: string | null;
  contextChips: ContextChip[];
  doc: DocWithGraph | null;
  docId: string | null;
  /**
   * spec-123 t-2: open (unresolved) comment count for the current Spec. Synced
   * by DocDocument alongside `setDoc` (the count is computed there from the
   * fetched comment sets, not carried on the doc). DocDocument's reviewer block
   * feeds it to computeSpecReadiness so its "Resolve Comments" helper gates
   * correctly (ac-9).
   */
  openCommentCount: number;
  /**
   * spec-578 t-10a (ac-29): the open Spec's next step — the PhaseGate the new Spec
   * page's gate line renders, handed over by that page so the assistant opens on the
   * same words. `null` when nothing blocks, or on any other page (the tabbed page
   * leaves it unset, so its chat is unchanged).
   */
  nextStep: PhaseGate | null;
  respondedToolIds: Set<string>;
  /**
   * spec-143 t-4 (dec-6): the agent mode. `'drift'` makes the agent the
   * memex-scoped drift agent (no bound doc) — the Drift Inbox sets it on mount
   * via `enterDriftMode` and clears it on unmount via `exitDriftMode`. Default
   * `'spec'` is the doc/creation agent, unchanged.
   */
  isDriftMode: boolean;
  /** Enter drift mode — the agent runs against this Memex's open Standards drift. */
  enterDriftMode: () => void;
  /** Leave drift mode — back to the default doc/creation agent. */
  exitDriftMode: () => void;
  /**
   * spec-360 t-1 (dec-1/dec-6): the scaffold assistant mode. `true` makes the
   * agent the memex-scoped scaffold assistant (no bound doc) — the Scaffold
   * Inspect surface sets it on mount via `enterScaffoldMode` and clears it on
   * unmount via `exitScaffoldMode`.
   */
  isScaffoldMode: boolean;
  enterScaffoldMode: () => void;
  exitScaffoldMode: () => void;
  /**
   * spec-389 t-5 (dec-2): the standards + issues agent modes. Each surface enters
   * its mode on mount and leaves on unmount (exitScopedMode resets to 'spec').
   * Mirror the drift / scaffold mode controls.
   */
  isStandardsMode: boolean;
  isIssuesMode: boolean;
  enterStandardsMode: () => void;
  enterIssuesMode: () => void;
  /**
   * spec-300 t-15 (dec-23): the dedicated skills authoring / curation agent mode.
   * The Skills page enters it on mount (enterSkillsMode) and leaves on unmount
   * (exitScopedMode resets to 'spec'). Mirrors the standards / issues controls.
   */
  isSkillsMode: boolean;
  enterSkillsMode: () => void;
  exitScopedMode: () => void;
  /**
   * spec-360 t-4 (dec-4): the pending propose-then-confirm change the assistant
   * has drafted, parsed from the `propose_scaffold_change` tool result. The
   * Scaffold Inspect surface renders it composed in the live preview for the
   * admin to approve/reject. `null` when there is no proposal in flight.
   */
  scaffoldProposal: ScaffoldProposal | null;
  /** Clear the pending proposal (after approve or reject). */
  clearScaffoldProposal: () => void;
  /**
   * spec-360: where the assistant has navigated the on-screen scaffold via the
   * `render_navigate` tool — the Scaffold Inspect surface selects that
   * circumstance in the right pane and pulses the timeline control that leads
   * there. `null` until the first navigation this scaffold-mode entry.
   */
  scaffoldNav: ScaffoldNav | null;
  /**
   * spec-360 t-1 (dec-6): fire the scaffold assistant's opening turn ONCE on
   * Scaffold Inspect mount — the assistant introduces itself (explain + propose).
   * The `seed` is the greet-only instruction (SCAFFOLD_OPENING_TURN_SEED). No-ops
   * outside scaffold mode and after the first fire.
   */
  startScaffoldOpeningTurn: (seed: string) => void;
  /**
   * spec-482 (t-7): fire the post-creation LANDING opening turn ONCE per Spec —
   * the single auto-sent turn when the user lands on a freshly-created Spec via
   * the creation flow. Streams the agent's landing recap (no visible user bubble,
   * like the scaffold opening turn) and flags the request with `creationLanding:
   * true` so the server produces a recap. No-ops outside spec mode, without a
   * bound docId, or after the first fire for that docId.
   */
  startCreationLandingTurn: (seed: string) => void;
  sendMessage: (text: string) => void;
  /** spec-648: the sends made while this agent's panel was closed. sendMessage opened
   *  the panel and held them; a Mindset host takes them when it registers, and a
   *  ChatPanel on the legacy engine takes them (once) here. */
  takePendingSends: () => string[];
  /** spec-648: a mounted ChatPanel announces itself (returns the withdrawal). While
   *  none is mounted, a send to a docked agent opens its panel and is held for it. */
  attachChatPanel: () => () => void;
  stopStreaming: () => void;
  respondToUiTool: (toolId: string, result: string) => void;
  addContextChip: (chip: ContextChip) => void;
  removeContextChip: (id: string) => void;
  clearChat: () => void;
  setDoc: (doc: DocWithGraph | null) => void;
  setDocId: (id: string | null) => void;
  setOpenCommentCount: (count: number) => void;
  setNextStep: (gate: PhaseGate | null) => void;
  /** spec-578 t-10c (ac-30): the open surface can bring a named Spec item forward
   *  (the new Spec page). Sent with every Spec-agent turn; the server then tells the
   *  agent to use render_navigate on items. Off by default, so the tabbed page's
   *  agent is never told to navigate a surface that ignores it. */
  setSpecMapNavigation: (on: boolean) => void;
  /** spec-585: whether the current Spec page acts on render_navigate — the Mindset Spec
   *  agent reads it as `canNavigate` (the legacy engine read the ref per turn). */
  specMapNavigation: boolean;
  /** spec-585: the active agent mode, for the Mindset host to pick its agent. */
  agentMode: 'spec' | 'drift' | 'scaffold' | 'standards' | 'issues' | 'skills';
  /** spec-585 t-4: the Mindset `<mindset-agent>` host registers itself while it is
   *  mounted, so every existing caller of sendMessage / clearChat / the opening
   *  turns (Opening*Controllers, ResolveDecisions, review buttons) reaches the
   *  Mindset agent unchanged. Returns the unregister function. */
  registerExternalAgent: (agent: ExternalAgent) => () => void;
  /** spec-585 t-4: the surface WILL mount a Mindset host (its config said so). Sends
   *  made before the host registers are queued for it rather than falling through to
   *  the legacy engine — the creation-landing turn fires on mount. */
  expectExternalAgent: (expected: boolean) => void;
  /** spec-585 t-4: render_navigate as a Mindset page tool — the same surface
   *  navigation the legacy engine lifted from its tool_use blocks. */
  navigateSurface: (target: ScaffoldNavTarget) => void;
  /** spec-585 t-4: a page-tool result the host has run — lifts a
   *  propose_scaffold_change proposal into the live preview, as onToolResult did. */
  offerToolResult: (toolName: string, result: string) => void;
}

/** spec-585 t-4: what the Mindset host offers the chat context. */
export interface ExternalAgent {
  send: (text: string) => void;
  clear: () => void;
}

const ChatContext = createContext<ChatState | null>(null);

let messageIdCounter = 0;
function nextId(): string {
  return `msg-${++messageIdCounter}`;
}

export function ChatProvider({ children }: { children: ReactNode }) {
  const { token } = useAuth();

  // Sync auth token to all clients
  setLlmAuthToken(token);
  setToolAuthToken(token);
  setConversationAuthToken(token);

  const { invoke, resume } = useAgentGraph();

  const [docId, setDocIdState] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [contextChips, setContextChips] = useState<ContextChip[]>([]);
  const [doc, setDoc] = useState<DocWithGraph | null>(null);
  const [openCommentCount, setOpenCommentCount] = useState(0);
  const [nextStep, setNextStep] = useState<PhaseGate | null>(null);
  const specMapNavigationRef = useRef(false);
  const [specMapNavigation, setSpecMapNavigationState] = useState(false);
  const setSpecMapNavigation = useCallback((on: boolean) => {
    specMapNavigationRef.current = on;
    setSpecMapNavigationState(on);
  }, []);
  const abortRef = useRef<AbortController | null>(null);
  const [respondedToolIds, setRespondedToolIds] = useState<Set<string>>(new Set());
  const docIdRef = useRef<string | null>(null);
  // spec-143 t-4 (dec-6): the agent mode. State drives the UI (ChatPanel's
  // input-enable check via isDriftMode); the ref mirrors it so the async
  // sendMessage / opening-turn closures read the current mode without
  // re-subscribing to it (same pattern as docIdRef). Default 'spec'.
  const [agentMode, setAgentModeState] = useState<'spec' | 'drift' | 'scaffold' | 'standards' | 'issues' | 'skills'>('spec');
  const agentModeRef = useRef<'spec' | 'drift' | 'scaffold' | 'standards' | 'issues' | 'skills'>('spec');
  // spec-360 t-4 (dec-4): the pending propose-then-confirm change, parsed from a
  // `propose_scaffold_change` tool result. Drives the live preview on the
  // Scaffold Inspect surface.
  const [scaffoldProposal, setScaffoldProposal] = useState<ScaffoldProposal | null>(null);
  // spec-360: where the assistant has navigated the on-screen scaffold (the
  // render_navigate UI tool). `seq` increments per navigation so a
  // repeat to the same target still drives the surface effect.
  const [scaffoldNav, setScaffoldNav] = useState<ScaffoldNav | null>(null);
  const scaffoldNavSeqRef = useRef(0);
  // spec-585 t-4: the mounted Mindset host, when the active surface runs on Mindset.
  const externalAgentRef = useRef<ExternalAgent | null>(null);
  const externalExpectedRef = useRef(false);
  const externalQueueRef = useRef<string[]>([]);
  // spec-648: sends held while the panel they are for opens (see sendMessage). A
  // Mindset host takes them when it registers; a legacy panel takes them on mount.
  const pendingSendsRef = useRef<string[]>([]);
  const takePendingSends = useCallback(() => pendingSendsRef.current.splice(0), []);
  const chatPanelsMountedRef = useRef(0);
  const attachChatPanel = useCallback(() => {
    chatPanelsMountedRef.current += 1;
    return () => {
      chatPanelsMountedRef.current -= 1;
    };
  }, []);

  const registerExternalAgent = useCallback((agent: ExternalAgent) => {
    externalAgentRef.current = agent;
    for (const text of externalQueueRef.current.splice(0)) agent.send(text);
    for (const text of pendingSendsRef.current.splice(0)) agent.send(text);
    return () => {
      if (externalAgentRef.current === agent) externalAgentRef.current = null;
    };
  }, []);
  const expectExternalAgent = useCallback((expected: boolean) => {
    externalExpectedRef.current = expected;
    if (!expected) externalQueueRef.current = [];
  }, []);
  /** Route a send to the Mindset host, or queue it for the host about to mount.
   *  False means the legacy engine handles it. */
  const sendToExternal = useCallback((text: string): boolean => {
    if (externalAgentRef.current) {
      externalAgentRef.current.send(text);
      return true;
    }
    if (externalExpectedRef.current) {
      externalQueueRef.current.push(text);
      return true;
    }
    return false;
  }, []);
  const navigateSurface = useCallback((target: ScaffoldNavTarget) => {
    scaffoldNavSeqRef.current += 1;
    setScaffoldNav({ target, seq: scaffoldNavSeqRef.current });
  }, []);
  const offerToolResult = useCallback((toolName: string, result: string) => {
    if (toolName !== 'propose_scaffold_change') return;
    const proposal = parseScaffoldProposal(result);
    if (proposal) setScaffoldProposal(proposal);
  }, []);
  // Track Anthropic-format messages for the graph
  const anthropicMessagesRef = useRef<MessageParam[]>([]);
  // Id of the placeholder assistant message for the CURRENT streaming turn.
  // Null when no turn is in-flight or the turn was just rebuilt. Cleared on
  // every onAssistantTurnComplete so each turn in a multi-turn graph run gets
  // its own placeholder.
  const streamingAssistantIdRef = useRef<string | null>(null);
  // spec-143 t-4 (dec-6) — guards the drift agent's on-mount opening turn so it
  // fires at most ONCE per drift-mode entry (the controller effect can re-run;
  // the drift agent must NOT be invoked as a side effect more than once). Reset
  // to null on docId change and on drift enter/exit. (spec-159: the Spec on-open
  // greeting that also used this ref was removed — opening a Spec no longer
  // auto-activates the agent; only the Drift Inbox uses this now.)
  const openingTurnStartedForRef = useRef<string | null>(null);
  // spec-482 (t-7): guards the post-creation landing opening turn so it fires at
  // most ONCE per landed-on Spec. Keyed by the bound docId so navigating to a
  // DIFFERENT freshly-created Spec re-arms it, but a re-render / re-mount on the
  // same Spec never re-fires the recap. Reset alongside the thread on setDocId.
  const creationLandingStartedForRef = useRef<string | null>(null);

  const setDocId = useCallback((id: string | null) => {
    if (id === docIdRef.current) return;
    docIdRef.current = id;
    setDocIdState(id);
    abortRef.current?.abort();
    setMessages([]);
    setError(null);
    setContextChips([]);
    setRespondedToolIds(new Set());
    anthropicMessagesRef.current = [];
    openingTurnStartedForRef.current = null;
    creationLandingStartedForRef.current = null;
    // spec-578 t-10c (#763 review M1): a navigation was for the Spec it was made on —
    // never replay it on another. The seq counter stays monotonic, so a later
    // navigation still reads as new to any surface that consumed an older one.
    setScaffoldNav(null);
  }, []);

  // spec-143 t-4 (dec-6): enter / leave drift mode. Entering wipes any prior
  // doc-bound thread (the drift agent is a fresh, memex-scoped conversation) and
  // unbinds docId so the gate / graph treat it as drift, not a doc chat. Leaving
  // resets to the default 'spec' agent and clears the thread again. Both update
  // the ref synchronously so the async send / opening-turn closures read the
  // current mode immediately. enterDriftMode is idempotent — re-entering doesn't
  // wipe an in-flight drift conversation.
  const enterDriftMode = useCallback(() => {
    if (agentModeRef.current === 'drift') return;
    agentModeRef.current = 'drift';
    setAgentModeState('drift');
    docIdRef.current = null;
    setDocIdState(null);
    abortRef.current?.abort();
    setMessages([]);
    setError(null);
    setContextChips([]);
    setRespondedToolIds(new Set());
    anthropicMessagesRef.current = [];
    openingTurnStartedForRef.current = null;
  }, []);

  const exitDriftMode = useCallback(() => {
    if (agentModeRef.current === 'spec') return;
    agentModeRef.current = 'spec';
    setAgentModeState('spec');
    abortRef.current?.abort();
    setMessages([]);
    setError(null);
    setContextChips([]);
    setRespondedToolIds(new Set());
    anthropicMessagesRef.current = [];
    openingTurnStartedForRef.current = null;
  }, []);

  // spec-360 t-1 (dec-1/dec-6): enter / leave scaffold mode. Mirrors drift —
  // entering wipes any prior doc-bound thread (the scaffold assistant is a
  // fresh, memex-scoped conversation) and unbinds docId; leaving resets to the
  // default 'spec' agent. Both update the ref synchronously so the async send
  // closures read the current mode immediately. Idempotent on re-entry.
  const enterScaffoldMode = useCallback(() => {
    if (agentModeRef.current === 'scaffold') return;
    agentModeRef.current = 'scaffold';
    setAgentModeState('scaffold');
    docIdRef.current = null;
    setDocIdState(null);
    abortRef.current?.abort();
    setMessages([]);
    setError(null);
    setContextChips([]);
    setRespondedToolIds(new Set());
    anthropicMessagesRef.current = [];
    openingTurnStartedForRef.current = null;
    setScaffoldProposal(null);
    setScaffoldNav(null);
    scaffoldNavSeqRef.current = 0;
  }, []);

  const exitScaffoldMode = useCallback(() => {
    if (agentModeRef.current === 'spec') return;
    agentModeRef.current = 'spec';
    setAgentModeState('spec');
    abortRef.current?.abort();
    setMessages([]);
    setError(null);
    setContextChips([]);
    setRespondedToolIds(new Set());
    anthropicMessagesRef.current = [];
    openingTurnStartedForRef.current = null;
    setScaffoldProposal(null);
    setScaffoldNav(null);
    scaffoldNavSeqRef.current = 0;
  }, []);

  const clearScaffoldProposal = useCallback(() => setScaffoldProposal(null), []);

  // spec-389 t-5 (dec-2): enter / leave the standards + issues agent modes.
  // Mirror drift — entering wipes any prior thread and unbinds docId (these are
  // fresh, memex-scoped conversations); leaving resets to the default 'spec'
  // agent. Both update the ref synchronously so the async send / opening-turn
  // closures read the current mode immediately. Idempotent on re-entry.
  const enterScopedMode = useCallback(
    (mode: 'standards' | 'issues' | 'skills') => {
      if (agentModeRef.current === mode) return;
      agentModeRef.current = mode;
      setAgentModeState(mode);
      docIdRef.current = null;
      setDocIdState(null);
      abortRef.current?.abort();
      setMessages([]);
      setError(null);
      setContextChips([]);
      setRespondedToolIds(new Set());
      anthropicMessagesRef.current = [];
      openingTurnStartedForRef.current = null;
    },
    [],
  );
  const exitScopedMode = useCallback(() => {
    if (agentModeRef.current === 'spec') return;
    agentModeRef.current = 'spec';
    setAgentModeState('spec');
    abortRef.current?.abort();
    setMessages([]);
    setError(null);
    setContextChips([]);
    setRespondedToolIds(new Set());
    anthropicMessagesRef.current = [];
    openingTurnStartedForRef.current = null;
  }, []);
  const enterStandardsMode = useCallback(
    () => enterScopedMode('standards'),
    [enterScopedMode],
  );
  const enterIssuesMode = useCallback(
    () => enterScopedMode('issues'),
    [enterScopedMode],
  );
  // spec-300 t-15 (dec-23): enter the dedicated skills authoring / curation agent.
  const enterSkillsMode = useCallback(
    () => enterScopedMode('skills'),
    [enterScopedMode],
  );

  // Hard-reset the conversation on every Spec open.
  //
  // Opening a Spec is a fresh chat: the thread is wiped and starts empty. We
  // deliberately do NOT restore the prior stored conversation. `setDocId`
  // already cleared the LOCAL state (messages, anthropicMessagesRef, etc.)
  // synchronously when docId changed; here we also clear the REMOTE store so a
  // later reopen stays clean.
  //
  // spec-159: the agent is NOT invoked on open — opening a Spec no longer
  // auto-activates the agent. The chat sits idle until the user types or clicks
  // a prompt; the page itself carries phase, readiness, handoffs, and reviewer
  // affordances.
  useEffect(() => {
    if (!docId) return;
    clearConversationRemote(docId).catch(console.error);
  }, [docId]);

  /**
   * Build AgentCallbacks that update ChatMessage[] state in real-time.
   * Placeholders for streamed text are created lazily (on the first text_delta
   * of a turn) via streamingAssistantIdRef so every turn in a multi-turn graph
   * run gets its own placeholder.
   */
  const makeCallbacks = useCallback(
    (): AgentCallbacks => ({
      onTextDelta: (text: string) => {
        // Pin the target message id at CALL time, before setMessages runs. The
        // functional updater below is queued and runs asynchronously — by the
        // time React executes it, onAssistantTurnComplete may have already
        // reset streamingAssistantIdRef.current to null (the last delta of a
        // turn lands in the same microtask batch as message_complete), and
        // reading the ref inside the updater would then spawn a new message
        // and silently drop that final token.
        let targetId = streamingAssistantIdRef.current;
        if (!targetId) {
          targetId = nextId();
          streamingAssistantIdRef.current = targetId;
        }
        setMessages((prev) => {
          if (prev.some((m) => m.id === targetId)) {
            return prev.map((m) =>
              m.id === targetId ? { ...m, content: m.content + text } : m
            );
          }
          return [
            ...prev,
            { id: targetId, role: 'assistant', content: text, timestamp: new Date() },
          ];
        });
      },
      onToolStart: (toolName: string, toolId: string) => {
        setMessages((prev) => [
          ...prev,
          {
            id: nextId(),
            role: 'tool_status',
            content: `Running ${toolName}...`,
            toolName,
            toolId,
            timestamp: new Date(),
          },
        ]);
      },
      onToolResult: (toolId: string, result: string) => {
        // spec-360 t-4 (dec-4): a `propose_scaffold_change` result carries a
        // structured proposal after a marker. Lift it into reactive state so the
        // Scaffold Inspect surface renders it composed in the live preview for
        // the admin to approve. A refusal/pushback carries no marker → no card.
        const proposal = parseScaffoldProposal(result);
        if (proposal) setScaffoldProposal(proposal);
        // Tool results are agent-facing prompts: the outcome sentence leads,
        // and nudges ("call ac({verb: "create", …})", ref dumps) start after the first
        // blank line per the tool-specs.ts convention. Show the human only
        // the leading chunk; keep errors verbatim so failures stay visible —
        // the same error contract NewSpecModal pinned. (spec-157 dec-1)
        const display = result.startsWith('Error:')
          ? result
          : result.split('\n\n', 1)[0];
        setMessages((prev) =>
          prev.map((m) =>
            m.toolId === toolId && m.role === 'tool_status'
              ? { ...m, content: display }
              : m
          )
        );
      },
      onAssistantTurnComplete: (content) => {
        const currentId = streamingAssistantIdRef.current;
        streamingAssistantIdRef.current = null;

        // spec-360: render_navigate is a pure side-effect — it drives
        // the on-screen surface, not a chat widget. Lift its target into reactive
        // state (with a bumped seq so a repeat re-navigates) and don't render it.
        for (const block of content) {
          if (block.type === 'tool_use' && block.name === 'render_navigate') {
            const t = (block.input ?? {}) as ScaffoldNavTarget;
            scaffoldNavSeqRef.current += 1;
            setScaffoldNav({ target: t, seq: scaffoldNavSeqRef.current });
          }
        }

        const hasUiTool = content.some(
          (b) =>
            b.type === 'tool_use' &&
            UI_TOOL_NAMES.has(b.name) &&
            b.name !== 'render_navigate'
        );
        if (!hasUiTool) return; // Pure-text (or nav-only) turn — placeholder already correct.

        const rebuilt: ChatMessage[] = [];
        for (const block of content) {
          if (block.type === 'text' && block.text) {
            rebuilt.push({
              id: nextId(),
              role: 'assistant',
              content: block.text,
              timestamp: new Date(),
            });
          } else if (
            block.type === 'tool_use' &&
            UI_TOOL_NAMES.has(block.name) &&
            block.name !== 'render_navigate'
          ) {
            rebuilt.push({
              id: nextId(),
              role: 'ui_tool',
              content: '',
              toolName: block.name,
              toolId: block.id,
              toolInput: block.input,
              timestamp: new Date(),
            });
          }
        }

        setMessages((prev) => {
          if (!currentId) return [...prev, ...rebuilt];
          const idx = prev.findIndex((m) => m.id === currentId);
          if (idx === -1) return [...prev, ...rebuilt];
          return [...prev.slice(0, idx), ...rebuilt, ...prev.slice(idx + 1)];
        });
      },
      onDocCreated: () => {
        // Don't set docId or navigate — let the user stay on the creation page.
        // The agent stays in creation phase until the user navigates to the doc.
      },
    }),
    []
  );

  const sendMessage = useCallback(
    async (text: string) => {
      // spec-648: agent panels start closed. An action aimed at the agent (Discuss,
      // Resolve, Refresh) opens its panel; until the panel has mounted and knows its
      // engine there is nowhere to send, so the text waits for it (takePendingSends).
      if (chatPanelsMountedRef.current === 0 && revealAgentPanel(agentModeRef.current)) {
        pendingSendsRef.current.push(text);
        return;
      }
      if (sendToExternal(text)) return;
      if (isStreaming) return;
      const currentDocId = docIdRef.current;

      setError(null);
      setMessages((prev) => [
        ...prev,
        { id: nextId(), role: 'user', content: text, timestamp: new Date() },
      ]);

      setIsStreaming(true);
      streamingAssistantIdRef.current = null;
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const result = await invoke({
          userMessage: text,
          docId: currentDocId,
          contextChips,
          existingMessages: anthropicMessagesRef.current,
          agentMode: agentModeRef.current,
          specMapNavigation: specMapNavigationRef.current || undefined,
          callbacks: makeCallbacks(),
          signal: controller.signal,
        });

        anthropicMessagesRef.current = result.messages;

        // Background save — use result.docId which may have been set during creation.
        // spec-143 t-4 (dec-6): drift mode has no bound doc, so there's nothing to
        // persist a per-doc conversation against — skip the save in that case.
        const saveDocId = result.docId ?? currentDocId;
        if (saveDocId && agentModeRef.current !== 'drift') {
          saveConversation(saveDocId, result.messages).catch(console.error);
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setIsStreaming(false);
        abortRef.current = null;
      }
    },
    [isStreaming, contextChips, invoke, makeCallbacks]
  );

  // spec-389 (dec-1): the drift agent opens with the shared STATIC AgentIntro card,
  // NOT an opening LLM turn — so there is no startDriftOpeningTurn. Its controller
  // only enters/leaves drift mode; the first LLM call happens when the user types.

  // spec-360 t-1 (dec-6): the scaffold assistant's opening turn — mirror of the
  // drift one. The memex-scoped scaffold assistant streams a greeting on Scaffold
  // Inspect mount (no bound doc, no per-doc save), so the viewer arrives to the
  // scaffold assistant introducing itself — not a cold panel that answers the
  // first question as the generic doc agent. Fires at most once per scaffold-mode
  // entry, guarded by openingTurnStartedForRef keyed 'scaffold'.
  const startScaffoldOpeningTurn = useCallback(
    async (seed: string) => {
      if (agentModeRef.current !== 'scaffold') return;
      const guardKey = 'scaffold';
      if (openingTurnStartedForRef.current === guardKey) return;
      if (sendToExternal(seed)) {
        openingTurnStartedForRef.current = guardKey;
        return;
      }
      if (isStreaming) return;
      openingTurnStartedForRef.current = guardKey;

      setError(null);
      setIsStreaming(true);
      streamingAssistantIdRef.current = null;
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const result = await invoke({
          userMessage: seed,
          docId: null,
          existingMessages: [],
          agentMode: 'scaffold',
          callbacks: makeCallbacks(),
          signal: controller.signal,
        });
        anthropicMessagesRef.current = result.messages;
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (abortRef.current === controller) {
          setIsStreaming(false);
          abortRef.current = null;
        }
      }
    },
    [isStreaming, invoke, makeCallbacks],
  );

  // spec-389 (dec-1): the standards / issues agents open with the shared STATIC
  // AgentIntro card, NOT an opening LLM turn (unlike the drift agent) — so there is
  // no startScopedOpeningTurn. Their controllers only enter/leave the scoped mode;
  // the first LLM call happens when the user types.

  // spec-482 (t-7): the post-creation LANDING opening turn. When the user lands on
  // a freshly-created Spec via the creation flow, the in-Spec chat auto-sends ONE
  // turn flagged `creationLanding: true` so the server produces a landing recap.
  // Mirrors startScaffoldOpeningTurn: it streams the assistant recap WITHOUT a
  // visible user bubble (the seed is agent-facing only). Fires at most once per
  // bound docId (guarded by creationLandingStartedForRef); no-ops outside spec
  // mode, without a docId, or while a turn is already streaming.
  const startCreationLandingTurn = useCallback(
    async (seed: string) => {
      if (agentModeRef.current !== 'spec') return;
      const currentDocId = docIdRef.current;
      if (!currentDocId) return;
      if (creationLandingStartedForRef.current === currentDocId) return;
      if (sendToExternal(seed)) {
        creationLandingStartedForRef.current = currentDocId;
        return;
      }
      if (isStreaming) return;
      creationLandingStartedForRef.current = currentDocId;

      setError(null);
      setIsStreaming(true);
      streamingAssistantIdRef.current = null;
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const result = await invoke({
          userMessage: seed,
          docId: currentDocId,
          existingMessages: anthropicMessagesRef.current,
          agentMode: 'spec',
          creationLanding: true,
          specMapNavigation: specMapNavigationRef.current || undefined,
          callbacks: makeCallbacks(),
          signal: controller.signal,
        });
        anthropicMessagesRef.current = result.messages;
        const saveDocId = result.docId ?? currentDocId;
        if (saveDocId) {
          saveConversation(saveDocId, result.messages).catch(console.error);
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (abortRef.current === controller) {
          setIsStreaming(false);
          abortRef.current = null;
        }
      }
    },
    [isStreaming, invoke, makeCallbacks],
  );

  const respondToUiTool = useCallback(
    async (toolId: string, result: string) => {
      const currentDocId = docIdRef.current;
      if (respondedToolIds.has(toolId)) return;
      setRespondedToolIds((prev) => new Set(prev).add(toolId));

      const currentMessages = anthropicMessagesRef.current;
      const lastMsg = currentMessages[currentMessages.length - 1];

      // Get ALL tool_use blocks from the last assistant message.
      // Anthropic requires a tool_result for every tool_use in one user message.
      const allToolUseBlocks = (
        Array.isArray(lastMsg?.content) ? lastMsg.content : []
      ).filter((b): b is ToolUseBlock => (b as ContentBlock).type === 'tool_use');

      const toolResultBlocks: ContentBlock[] = [];

      for (const block of allToolUseBlocks) {
        if (block.id === toolId) {
          // This is the UI tool the user responded to
          toolResultBlocks.push({
            type: 'tool_result' as const,
            tool_use_id: block.id,
            content: result,
          });
        } else if (DISPLAY_UI_TOOL_NAMES.has(block.name)) {
          // Display-only sibling: synthesise an empty result so the round-trip is valid.
          toolResultBlocks.push({
            type: 'tool_result' as const,
            tool_use_id: block.id,
            content: 'displayed',
          });
        } else if (!UI_TOOL_NAMES.has(block.name)) {
          // Server tool — execute it now (mixed server+UI case). spec-143 t-4
          // (dec-6) / spec-360 t-1: forward the mode + docId so a confirmed
          // mutation runs on the right (drift/scaffold) surface.
          const toolMode =
            agentModeRef.current === 'spec' ? undefined : agentModeRef.current;
          try {
            const serverResult = await executeToolRemote(
              block.name,
              block.input,
              undefined,
              currentDocId ?? undefined,
              toolMode,
            );
            toolResultBlocks.push({
              type: 'tool_result' as const,
              tool_use_id: block.id,
              content: serverResult,
            });
          } catch (err) {
            toolResultBlocks.push({
              type: 'tool_result' as const,
              tool_use_id: block.id,
              content: `Error: ${err instanceof Error ? err.message : String(err)}`,
              is_error: true,
            });
          }
        }
        // Other interactive UI tools (if any) are skipped — only one active at a time
      }

      const messagesWithResult: MessageParam[] = [
        ...currentMessages,
        { role: 'user' as const, content: toolResultBlocks },
      ];

      setIsStreaming(true);
      streamingAssistantIdRef.current = null;
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const result = await resume({
          docId: currentDocId,
          messages: messagesWithResult,
          agentMode: agentModeRef.current,
          specMapNavigation: specMapNavigationRef.current || undefined,
          callbacks: makeCallbacks(),
          signal: controller.signal,
        });

        anthropicMessagesRef.current = result.messages;

        // Background save — use result.docId which may have been set during creation.
        // spec-143 t-4 (dec-6): drift mode has no bound doc — skip the per-doc save.
        const saveDocId = result.docId ?? currentDocId;
        if (saveDocId && agentModeRef.current !== 'drift') {
          saveConversation(saveDocId, result.messages).catch(console.error);
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setIsStreaming(false);
        abortRef.current = null;
      }
    },
    [resume, makeCallbacks, respondedToolIds]
  );

  // Only one focus at a time. Clicking a different section/decision/task
  // replaces the previous one — the user is referring to one thing per
  // message, not building a basket of references. Clicking the same chip
  // again toggles it off.
  const addContextChip = useCallback((chip: ContextChip) => {
    // spec-648: focusing the agent on an item shows the agent (its panel starts closed).
    revealAgentPanel(agentModeRef.current);
    setContextChips((prev) => {
      if (prev.length === 1 && prev[0].id === chip.id) return [];
      return [chip];
    });
  }, []);

  const removeContextChip = useCallback((id: string) => {
    setContextChips((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const stopStreaming = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
  }, []);

  const clearChat = useCallback(() => {
    if (externalAgentRef.current) {
      externalAgentRef.current.clear();
      return;
    }
    abortRef.current?.abort();
    setMessages([]);
    setError(null);
    setContextChips([]);
    setRespondedToolIds(new Set());
    anthropicMessagesRef.current = [];
    const currentDocId = docIdRef.current;
    if (currentDocId) {
      clearConversationRemote(currentDocId).catch(console.error);
    }
  }, []);

  return (
    <ChatContext.Provider
      value={{
        messages,
        isStreaming,
        error,
        contextChips,
        doc,
        docId,
        openCommentCount,
        nextStep,
        respondedToolIds,
        isDriftMode: agentMode === 'drift',
        enterDriftMode,
        exitDriftMode,
        isScaffoldMode: agentMode === 'scaffold',
        enterScaffoldMode,
        exitScaffoldMode,
        isStandardsMode: agentMode === 'standards',
        isIssuesMode: agentMode === 'issues',
        enterStandardsMode,
        enterIssuesMode,
        isSkillsMode: agentMode === 'skills',
        enterSkillsMode,
        exitScopedMode,
        scaffoldProposal,
        clearScaffoldProposal,
        scaffoldNav,
        startScaffoldOpeningTurn,
        startCreationLandingTurn,
        sendMessage,
        takePendingSends,
        attachChatPanel,
        stopStreaming,
        respondToUiTool,
        addContextChip,
        removeContextChip,
        clearChat,
        setDoc,
        setDocId,
        setOpenCommentCount,
        setNextStep,
        setSpecMapNavigation,
        specMapNavigation,
        agentMode,
        registerExternalAgent,
        expectExternalAgent,
        navigateSurface,
        offerToolResult,
      }}
    >
      {children}
    </ChatContext.Provider>
  );
}

/** spec-585: the chat context when rendered inside a ChatProvider, else null — for a
 *  component that hands work to the docked agent when there is one. */
export function useOptionalChat(): ChatState | null {
  return useContext(ChatContext);
}

export function useChat() {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error('useChat must be used within ChatProvider');
  return ctx;
}
