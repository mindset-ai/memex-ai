// spec-305 dec-7 — the connect-agent step: the one real friction cliff, so it gets
// the richest card. Pick your coding agent and follow its MCP install steps. When the
// connection lands, the card flips to a REWARD state — "your agent is now Memex-native, ask
// it anything" — which teaches get_information and proves the install in one beat. It
// auto-dismisses on the user's first tool call (or a manual Next).
//
// spec-642 dec-2: the agent picker and every agent's steps are the shared AgentInstallPicker,
// the same one Getting Started and Settings → Integrations render.
import { useEffect, useRef, useState } from 'react';
import { GlossaryTerm } from '../GlossaryTerm';
import { CodeBlock } from '../CodeBlock';
import { AgentInstallPicker } from '../AgentInstallPicker';
import type { AgentClientId } from '../../utils/mcpUrl';
import { fetchJourneyStateApi } from '../../api/journey';

// The reward prompt — proves the agent is Memex-native and teaches get_information.
const ASK_PROMPT = `Using Memex (you're connected now), answer me:

"What is Memex, and what are its core principles? Use the get_information tool, then explain it simply — like I'm new."`;

export function ConnectAgentStep({
  preview = false,
  onComplete,
  onConnected,
  onCtaClick,
}: {
  preview?: boolean;
  onComplete?: () => void;
  // Called once when the connection is first detected — lets the parent "latch" so a
  // focus-refetch can't skip the reward state.
  onConnected?: () => void;
  // spec-324 — record the step's primary CTA (copy the setup command) as home_canvas.cta_clicked.
  onCtaClick?: (target: string) => void;
} = {}) {
  const [client, setClient] = useState<AgentClientId>('claude-code');
  const [connected, setConnected] = useState(false);
  const doneRef = useRef(false);

  // Poll journey-state. On mcp.connected → flip to the reward state (and latch). On the
  // user's first tool call → auto-dismiss/advance. Operator preview is render-only.
  useEffect(() => {
    if (preview) return;
    let alive = true;
    let latched = false;
    const tick = async () => {
      try {
        const s = await fetchJourneyStateApi();
        if (!alive) return;
        if (s.journeyMilestones?.mcpToolCalled) {
          if (!doneRef.current) {
            doneRef.current = true;
            onComplete?.();
          }
          return;
        }
        if (s.journeyMilestones?.mcpConnected && !latched) {
          latched = true;
          setConnected(true);
          onConnected?.();
        }
      } catch {
        /* polling is best-effort */
      }
    };
    void tick();
    const id = setInterval(() => void tick(), 4000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [preview, onComplete, onConnected]);

  return (
    <div className="flex min-h-[70vh] items-center justify-center px-4 py-10">
      <article
        data-testid="journey-step-connect-agent"
        className="relative w-full max-w-2xl overflow-hidden rounded-3xl border border-edge bg-surface/70 p-8 shadow-2xl backdrop-blur-xl sm:p-12"
      >
        {connected ? (
          // Reward state — proves the agent is now Memex-native and teaches get_information.
          <div data-testid="connect-reward">
            <div className="mb-5 flex items-center gap-3">
              <span className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-status-success-text text-lg text-white">
                ✓
              </span>
              <span className="text-xs font-semibold uppercase tracking-[0.14em] text-status-success-text">
                Connected
              </span>
            </div>
            <h1 className="text-4xl font-black leading-[1.08] tracking-tight text-heading sm:text-5xl">
              Your agent is now Memex-native.
            </h1>
            <p className="mt-4 max-w-prose leading-relaxed text-secondary">
              It can read your Memex and answer questions about it. Try it — ask your agent:
            </p>
            <div className="mt-5" data-testid="connect-reward-prompt">
              <CodeBlock code={ASK_PROMPT} />
            </div>
            <p className="mt-3 text-xs text-muted">
              Ask it and this moves on by itself the moment it calls a Memex tool — or just continue.
            </p>
            <div className="mt-7">
              <button
                type="button"
                data-testid="connect-next"
                onClick={() => onComplete?.()}
                className="inline-flex items-center gap-2 rounded-xl bg-[linear-gradient(96deg,#8b5cf6,#6366f1)] px-5 py-3 text-sm font-bold text-white shadow-lg transition hover:brightness-110"
              >
                Next
                <span aria-hidden>→</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="mb-5 font-mono text-xs lowercase tracking-tight text-muted">
              // 01 · connect your agent
            </div>
            <h1 className="text-4xl font-black leading-[1.08] tracking-tight text-heading sm:text-5xl">
              Bring your coding agent.
            </h1>
            <p className="mt-4 text-lg font-semibold text-primary">One connection, and your agent works straight from your plan.</p>
            <p className="mt-4 max-w-prose leading-relaxed text-secondary">
              Connect your agent over MCP and it can read your <GlossaryTerm term="spec">specs</GlossaryTerm>,{' '}
              <GlossaryTerm term="standard">standards</GlossaryTerm> and{' '}
              <GlossaryTerm term="decision">decisions</GlossaryTerm>, and report progress back. From here, your
              agent does the work while you watch it land.
            </p>

            <div className="mt-6">
              <AgentInstallPicker
                clientId={client}
                onChooseClient={setClient}
                onInstall={() => onCtaClick?.('copy_install')}
                showStart={false}
                headingLevel="h3"
              />
            </div>

            <div className="mt-7 flex items-center gap-2 text-sm text-muted" data-testid="connect-waiting">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-accent" />
              Waiting for your agent to connect — this lights up the moment it does.
            </div>
          </>
        )}
      </article>
    </div>
  );
}
