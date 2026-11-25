// spec-585 t-4 (dec-2, std-38 cl-1): the ONE Memex host for a Mindset agent.
//
// Every in-app agent surface renders Mindset's `<mindset-agent>` through this
// component — never its own copy (std-38 cl-5). It owns:
//   - loading the element once per page (element.ts) and the unavailable state;
//   - configure() ONCE per (agent, subject), then incremental channel updates — a
//     re-configure drops channel state not in the new config (ac-12);
//   - the page tools, built from the server's definitions for the mode (pageTools.ts);
//   - the confirm and handoff dialogs those tools open;
//   - situational awareness = the server-derived context + the page's own (focus…);
//   - telemetry (agent.run_finished) and the bridge into ChatContext, so existing
//     callers of sendMessage / clearChat reach the agent unchanged.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { mindsetHandleForMode, type MindsetAgentMode } from '@memex/shared';
import { useChat, type ExternalAgent } from '../components/ChatContext';
import { useTheme } from '../components/ThemeContext';
import { PromptDialog } from '../components/PromptButton';
import { introText } from './intros';
import { fitSituationalAwareness } from './situationalAwareness';
import { Button } from '../components/ui';
import { useTelemetry } from '../hooks/useTelemetry';
import {
  clearConversationPointer,
  executeAgentTool,
  fetchConversationPointer,
  saveConversationPointer,
  fetchAgentContext,
  fetchAgentSession,
  fetchToolDefinitions,
  hostRead,
  type MindsetUiConfig,
} from './api';
import {
  loadMindsetElement,
  type MindsetAgentElement,
  type MindsetConversationDetail,
  type MindsetErrorDetail,
  type MindsetRuntimeEvent,
} from './element';
import { buildPageTools, type ConfirmRequest, type HandoffRequest } from './pageTools';
import type { AgentToolDefinition } from './api';
import './theme.css';

export interface MindsetAgentHostProps {
  config: MindsetUiConfig;
  mode: MindsetAgentMode;
  /** The Spec the Spec agent is bound to (its tools' docId); absent for scoped agents. */
  docId?: string | null;
  /** What the conversation is ABOUT — a Spec ref for the Spec agent, the surface name
   *  for scoped agents. A change starts a new conversation. */
  subject: string;
  /** The page's own situational awareness (focus, entry, orgGuidance…), merged over
   *  the server-derived context. Values must be strings. */
  pageContext?: Record<string, string>;
  /** Resume the user's last conversation with this agent about this subject
   *  (dec-5). Off for a one-shot surface such as the New Spec modal. */
  resume?: boolean;
  onConversation?: (detail: MindsetConversationDetail) => void;
  /** Called with every page-tool result — the creation flow navigates on create_doc. */
  onToolResult?: (toolName: string, result: string) => void;
  /** Tenant API base override (the /home creation flow pins its memex). */
  tenant?: string;
  /** Register as the page's chat agent in ChatContext (the docked panel). A modal
   *  host sets false and drives the agent through `onReady` instead, so it never
   *  steals the panel's sender. */
  bridge?: boolean;
  /** The host's send/clear handle, once the element is configured. */
  onReady?: (agent: ExternalAgent) => void;
  /** Each completed (or failed / stopped) run. */
  onRunFinished?: (outcome: 'ok' | 'aborted' | 'error') => void;
  /** spec-643: the page's action panel, for a mode whose definitions carry panel tools. */
  onPanelTool?: (toolName: string, args: Record<string, unknown>) => string;
}

type HostState = { kind: 'loading' } | { kind: 'ready' } | { kind: 'unavailable' };

interface PendingConfirm extends ConfirmRequest {
  resolve: (ok: boolean) => void;
}

export function MindsetAgentHost({
  config,
  mode,
  docId,
  subject,
  pageContext,
  resume = true,
  onConversation,
  onToolResult,
  tenant,
  bridge = true,
  onReady,
  onRunFinished,
  onPanelTool,
}: MindsetAgentHostProps) {
  const handle = mindsetHandleForMode(mode);
  const { registerExternalAgent, expectExternalAgent, navigateSurface, offerToolResult } = useChat();
  const { theme } = useTheme();
  const { track } = useTelemetry(true);
  const ref = useRef<MindsetAgentElement | null>(null);
  const [state, setState] = useState<HostState>({ kind: 'loading' });
  const [serverContext, setServerContext] = useState<Record<string, string> | null>(null);
  const [resumeId, setResumeId] = useState<string | undefined>(undefined);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [handoff, setHandoff] = useState<HandoffRequest | null>(null);
  // A turn that failed on the Mindset side (transport, credential, or the run — e.g.
  // the org has no model key). The element alone can show nothing for it, so the host
  // says so plainly (std-34); the next completed run clears it.
  const [turnFailed, setTurnFailed] = useState(false);
  // Fresh-conversation key: Clear bumps it, which re-runs configure() without an id.
  const [generation, setGeneration] = useState(0);
  // The mode's page-tool definitions, loaded with the element (step 1).
  const [toolDefs, setToolDefs] = useState<AgentToolDefinition[] | null>(null);
  // Bumped after each configure(): sends are only handed out once the element can take them.
  const [configured, setConfigured] = useState(0);

  // Latest props read by long-lived callbacks without re-configuring.
  const live = useRef({ docId, onToolResult, onConversation, offerToolResult, navigateSurface, onReady, onRunFinished, onPanelTool });
  live.current = { docId, onToolResult, onConversation, offerToolResult, navigateSurface, onReady, onRunFinished, onPanelTool };

  const situationalAwareness = useMemo(
    () => (serverContext ? { ...serverContext, ...(pageContext ?? {}) } : null),
    [serverContext, pageContext],
  );

  // 1. Load the element and the server-derived context. Unavailable on any failure —
  //    the rest of the page keeps working (std-34).
  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    setServerContext(null);
    if (config.status !== 'on') {
      setState({ kind: 'unavailable' });
      return;
    }
    // The tool definitions load here too, alongside the element and the context: they
    // depend on neither, and fetching them only once both had landed put one more round
    // trip in front of configure() on every panel (spec-585 QA, F15).
    Promise.all([
      loadMindsetElement(config),
      fetchAgentContext(mode, { docId, tenant }),
      resume ? fetchConversationPointer(handle, subject, tenant).catch(() => null) : Promise.resolve(null),
      fetchToolDefinitions(mode, { tenant }),
    ])
      .then(([, ctx, pointer, defs]) => {
        if (cancelled) return;
        setToolDefs(defs);
        setServerContext(ctx);
        setResumeId(pointer ?? undefined);
        setState({ kind: 'ready' });
      })
      .catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[mindset] agent unavailable:', err);
        if (!cancelled) setState({ kind: 'unavailable' });
      });
    return () => {
      cancelled = true;
    };
  }, [config, mode, docId, tenant, subject, handle, resume]);

  const askConfirm = useCallback(
    (req: ConfirmRequest) => new Promise<boolean>((resolve) => setConfirm({ ...req, resolve })),
    [],
  );

  // 2. configure() once per (agent, subject, generation) — never on a context change.
  const saRef = useRef(situationalAwareness);
  saRef.current = situationalAwareness;
  useEffect(() => {
    const el = ref.current;
    if (state.kind !== 'ready' || !el || !saRef.current) return;
    let cancelled = false;
    // The FULL surface for the mode, not reviewer-filtered: the posture can change while
    // the agent is mounted (Reviewing ⇄ Editing), and the server re-derives the reviewer
    // gate on every call anyway (dec-3). The live posture rides situational awareness.
    Promise.resolve(toolDefs)
      .then((defs) => {
        if (cancelled || !defs) return;
        const pageTools = buildPageTools(defs, {
          execute: async (toolName, input) => {
            const result = await executeAgentTool(mode, toolName, input, { docId: live.current.docId, tenant });
            live.current.offerToolResult(toolName, result);
            live.current.onToolResult?.(toolName, result);
            return result;
          },
          confirm: askConfirm,
          navigate: (req) => live.current.navigateSurface(req),
          handoff: (req) => setHandoff(req),
          hostRead: (toolName, section) => hostRead(mode, toolName, section, { tenant }),
          panel: (toolName, args) =>
            live.current.onPanelTool?.(toolName, args) ?? `Error: ${toolName} is not available on this page.`,
        });
        el.configure({
          getSession: () => fetchAgentSession(handle, tenant),
          pageTools,
          situationalAwareness: fitSituationalAwareness(saRef.current ?? {}),
        });
        setConfigured((c) => c + 1);
      })
      .catch(() => {
        if (!cancelled) setState({ kind: 'unavailable' });
      });
    return () => {
      cancelled = true;
    };
    // Deliberately NOT keyed on situationalAwareness: step 3 updates it in place.
  }, [state.kind, toolDefs, mode, handle, subject, generation, tenant, askConfirm]);

  // 3. A view change updates the channel; it never re-configures (ac-12).
  const configuredOnce = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (state.kind !== 'ready' || !el || !situationalAwareness) return;
    if (!configuredOnce.current) {
      configuredOnce.current = true;
      return;
    }
    try {
      el.setSituationalAwareness(fitSituationalAwareness(situationalAwareness));
    } catch {
      // before configure(): the next configure carries it
    }
  }, [situationalAwareness, state.kind]);

  // 4. Events: unavailable on a credential failure, conversation ids, telemetry.
  useEffect(() => {
    const el = ref.current;
    if (state.kind !== 'ready' || !el) return;
    let runStarted = 0;
    let toolCalls = 0;
    const onError = (e: Event) => {
      const { code } = (e as CustomEvent<MindsetErrorDetail>).detail;
      if (code === 'invalid-auth' || code === 'missing-agent') setState({ kind: 'unavailable' });
      else if (code === 'turn-failed') setTurnFailed(true);
    };
    const onConversationEvent = (e: Event) => {
      const detail = (e as CustomEvent<MindsetConversationDetail>).detail;
      // Store whatever the element announced last — a replacement overwrites (dec-5).
      if (resume && detail?.conversationId) {
        void saveConversationPointer(handle, subject, detail.conversationId, tenant).catch(() => {});
      }
      live.current.onConversation?.(detail);
    };
    const onRuntime = (e: Event) => {
      const ev = (e as CustomEvent<MindsetRuntimeEvent>).detail;
      if (ev.type === 'run_started') {
        setTurnFailed(false);
        runStarted = performance.now();
        toolCalls = 0;
      } else if (ev.type === 'tool_start') {
        toolCalls += 1;
      } else if (ev.type === 'run_finished' || ev.type === 'run_error') {
        if (ev.type === 'run_error' && ev.aborted !== true) setTurnFailed(true);
        live.current.onRunFinished?.(ev.type === 'run_finished' ? 'ok' : ev.aborted === true ? 'aborted' : 'error');
        track('agent.run_finished', {
          mode,
          agent: handle,
          toolCalls,
          durationMs: runStarted ? Math.round(performance.now() - runStarted) : 0,
          outcome: ev.type === 'run_finished' ? 'ok' : ev.aborted === true ? 'aborted' : 'error',
        });
        runStarted = 0;
      }
      // Additive vocabulary: every other type is ignored.
    };
    el.addEventListener('mindset:error', onError);
    el.addEventListener('mindset:conversation', onConversationEvent);
    el.addEventListener('mindset:runtime-event', onRuntime);
    return () => {
      el.removeEventListener('mindset:error', onError);
      el.removeEventListener('mindset:conversation', onConversationEvent);
      el.removeEventListener('mindset:runtime-event', onRuntime);
    };
  }, [state.kind, mode, handle, subject, tenant, resume, track]);

  // While this host is mounting, sends are queued for it; unavailable releases them.
  // The release lives in its own unmount-only effect: releasing on every state change
  // (loading → ready) dropped a send queued during loading — the post-creation landing
  // seed never reached the landed Spec agent (spec-585 t-7, journey-61).
  useEffect(() => {
    if (!bridge) return;
    expectExternalAgent(state.kind !== 'unavailable');
  }, [bridge, state.kind, expectExternalAgent]);
  useEffect(() => {
    if (!bridge) return;
    return () => expectExternalAgent(false);
  }, [bridge, expectExternalAgent]);

  // 5. The agent handle: into ChatContext for the docked panel (sendMessage, opening
  //    turns and Clear reach this agent), and/or to `onReady` for a modal.
  useEffect(() => {
    if (state.kind !== 'ready' || configured === 0) return;
    const agent: ExternalAgent = {
      send: (text, opts) => {
        try {
          if (opts?.silent) void ref.current?.sendMessage(text, { silent: true });
          else if (opts) ref.current?.send(text, opts);
          else ref.current?.send(text);
        } catch {
          // not configured yet — the user can resend
        }
      },
      clear: () => {
        if (resume) void clearConversationPointer(handle, subject, tenant).catch(() => {});
        setGeneration((g) => g + 1);
      },
      resumed: generation === 0 && Boolean(resumeId),
    };
    live.current.onReady?.(agent);
    return bridge ? registerExternalAgent(agent) : undefined;
  }, [state.kind, configured, bridge, registerExternalAgent, resume, handle, subject, tenant, generation, resumeId]);

  if (state.kind === 'unavailable') {
    return (
      <div data-testid="mindset-agent-unavailable" className="flex-1 flex flex-col items-center justify-center px-6 text-center gap-2">
        <p className="text-sm font-medium text-primary">The assistant is unavailable right now.</p>
        <p className="text-sm text-muted">Everything else on this page still works.</p>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col" data-testid="mindset-agent-host" data-agent={handle}>
      {state.kind === 'loading' && (
        <p className="px-4 py-3 text-sm text-muted" data-testid="mindset-agent-loading">
          Starting the assistant…
        </p>
      )}
      {turnFailed && (
        <p role="status" data-testid="mindset-turn-failed" className="flex-none px-4 py-2 text-xs text-status-warning-text bg-status-warning-bg border-b border-edge">
          The assistant couldn&apos;t answer that just now. Try again in a moment.
        </p>
      )}
      {state.kind === 'ready' && (
        <mindset-agent
          key={`${handle}:${subject}:${generation}`}
          ref={(el) => {
            ref.current = el as MindsetAgentElement | null;
          }}
          agent={handle}
          conversation-id={generation === 0 ? resumeId : undefined}
          empty-state={introText(mode)}
          className={theme === 'dark' ? 'dark' : undefined}
        />
      )}
      {confirm &&
        createPortal(
          <ConfirmDialog
            request={confirm}
            onAnswer={(ok) => {
              confirm.resolve(ok);
              setConfirm(null);
            }}
          />,
          document.body,
        )}
      {handoff && (
        <PromptDialog title={`Hand off to the ${handoff.target}`} prompt={handoff.prompt} onClose={() => setHandoff(null)} />
      )}
    </div>
  );
}

function ConfirmDialog({ request, onAnswer }: { request: ConfirmRequest; onAnswer: (ok: boolean) => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onAnswer(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onAnswer]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4" onClick={() => onAnswer(false)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Confirm the assistant's change"
        data-testid="mindset-confirm-dialog"
        className="w-full max-w-md rounded-xl border border-edge bg-panel shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-edge">
          <h2 className="text-base font-semibold text-heading">Confirm this change</h2>
        </div>
        <div className="p-6">
          <p className="text-sm text-secondary whitespace-pre-wrap">{request.message}</p>
        </div>
        <div className="px-6 py-4 border-t border-edge flex items-center justify-end gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={() => onAnswer(false)} data-testid="mindset-confirm-cancel">
            {request.cancelLabel ?? 'Cancel'}
          </Button>
          <Button type="button" size="sm" onClick={() => onAnswer(true)} data-testid="mindset-confirm-ok" autoFocus>
            {request.confirmLabel ?? 'Confirm'}
          </Button>
        </div>
      </div>
    </div>
  );
}
