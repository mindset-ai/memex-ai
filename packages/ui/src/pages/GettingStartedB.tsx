// spec-643: Getting Started B, the agent-first route (`?route=b` with the prototype switch on).
//
// A full-page placement of the ONE shared Mindset host (MindsetAgentHost, mode onboarding):
// no second embed (std-38 cl-5). Beside the conversation sit a "Where you are" rail, read from
// the next-step resolver's stages, and the action panel the agent draws into with its render
// page tools. Everything the person is told comes from the sources route A uses: install steps
// from agentInstallRoutes (spec-642's picker), prompts from the Scaffold (std-23), and what's
// next from nextOnboardingStep.
//
// The page watches the same signals as route A (the agent connection, first-run state) plus
// spec and decision changes on the bus, and tells the agent when the resolver's answer moves
// (dec-2, onboardingEvents.ts).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ONBOARDING_COPY,
  ONBOARDING_STAGES,
  nextOnboardingStep,
  type HomeGoalId,
  type OnboardingFacts,
} from '@memex/shared';
import { useAuth } from '../components/AuthContext';
import type { ExternalAgent } from '../components/ChatContext';
import { useMemexFeatures } from '../components/features/MemexFeatures';
import type { GettingStartedVariant } from '../components/features/useFirstRun';
import { ActionPanel, panelItemFor, type PanelItem } from '../components/onboarding/ActionPanel';
import { useOnboardingEvents, type OnboardingSnapshot } from '../components/onboarding/onboardingEvents';
import { installRoute } from '../components/AgentInstallPicker';
import { PageHeader } from '../components/PageHeader';
import { useAgentConnection } from '../hooks/useAgentConnection';
import { useBoardChangeStream } from '../hooks/useListChangeStream';
import { useTelemetry } from '../hooks/useTelemetry';
import { MindsetAgentHost } from '../mindset/MindsetAgentHost';
import { fetchOnboardingState, type OnboardingStateResponse } from '../mindset/api';
import { useMindsetConfig } from '../mindset/useMindsetConfig';
import type { AgentClientId } from '../utils/mcpUrl';

const SURFACE = 'home';

export function GettingStartedB({ variant = 'full' }: { variant?: GettingStartedVariant }) {
  const config = useMindsetConfig();
  const { session } = useAuth();
  const { namespace, memex, state: featureState } = useMemexFeatures();
  const { track } = useTelemetry(true);
  const invited = variant === 'invited';

  const [server, setServer] = useState<OnboardingStateResponse | null>(null);
  const serverRef = useRef(server);
  serverRef.current = server;
  const refetch = useCallback(() => {
    fetchOnboardingState()
      .then(setServer)
      .catch(() => {
        // Keep the last answer; the next signal tries again.
      });
  }, []);
  // The first result lands on the Memex's feature state; the bus carries spec and decision
  // changes (std-8); the connection is polled the way route A polls it.
  useEffect(() => refetch(), [refetch, featureState?.firstAgentResultAt]);
  useBoardChangeStream(refetch);
  const connection = useAgentConnection(true);
  useEffect(() => {
    if (connection) refetch();
  }, [connection, refetch]);

  const [clientId, setClientId] = useState<AgentClientId>('claude-code');
  const [agentChosen, setAgentChosen] = useState<AgentClientId | null>(null);
  const [goalChosen, setGoalChosen] = useState<HomeGoalId | null>(null);
  const [panel, setPanel] = useState<PanelItem | null>(null);
  const [agent, setAgent] = useState<ExternalAgent | null>(null);

  const snapshot = useMemo<OnboardingSnapshot | null>(() => {
    if (!server) return null;
    const facts: OnboardingFacts = {
      ...server.facts,
      mcpConnected: server.facts.mcpConnected || connection === true,
      agentChosen,
      goalChosen,
      invited,
    };
    return { facts, step: nextOnboardingStep(facts) };
  }, [server, connection, agentChosen, goalChosen, invited]);
  const step = snapshot?.step ?? null;
  const agentLabel = agentChosen ? installRoute(agentChosen).label : null;

  // Situational awareness: what the page knows that the agent's read cannot (choices made in
  // this browser), and the resolver's answer as it stands.
  const pageContext = useMemo(() => {
    const ctx: Record<string, string> = {};
    if (agentChosen) ctx.codingAgent = agentChosen;
    if (goalChosen) ctx.goalChosen = goalChosen;
    if (invited) ctx.invited = 'true';
    if (step) {
      ctx.onboardingStage = step.stage;
      const first = step.actions[0];
      if (first) ctx.nextAction = ONBOARDING_COPY.actions[first.label];
    }
    return ctx;
  }, [agentChosen, goalChosen, invited, step]);

  const send = useMemo(() => (agent ? agent.send : null), [agent]);
  useOnboardingEvents(snapshot, send, agentLabel);

  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current) return;
    viewed.current = true;
    track('home.viewed');
  }, [track]);

  const chooseClient = useCallback(
    (id: AgentClientId) => {
      setClientId(id);
      setAgentChosen(id);
      track('connect.client_selected', { client: id, surface: SURFACE });
    },
    [track],
  );

  const onPanelTool = useCallback((toolName: string, args: Record<string, unknown>) => {
    const item = panelItemFor(toolName, args, serverRef.current);
    if (typeof item === 'string') return item;
    if (item.kind === 'install' && item.client) {
      setClientId(item.client);
      setAgentChosen(item.client);
    }
    setPanel(item);
    return 'shown';
  }, []);

  const orgName =
    session?.memberships?.find((m) => m.slug === namespace && m.memexSlug === memex && m.kind !== 'personal')?.name ?? null;

  if (!namespace || !memex) return null;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col px-4 py-6 sm:px-6" data-testid="getting-started-b">
      <PageHeader title="Getting Started" />
      <div className="mt-2 grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-h-[28rem] flex-col overflow-hidden rounded-lg border border-edge bg-panel lg:h-[70vh]">
          {config ? (
            <MindsetAgentHost
              config={config}
              mode="onboarding"
              subject="getting-started"
              bridge={false}
              pageContext={pageContext}
              onReady={setAgent}
              onPanelTool={onPanelTool}
            />
          ) : (
            <p className="px-4 py-3 text-sm text-muted">Starting the assistant…</p>
          )}
        </div>
        <div className="space-y-4">
          <nav aria-label="Where you are" data-testid="onboarding-rail" className="rounded-lg border border-edge-subtle bg-surface/40 p-4">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Where you are</h2>
            <ol className="space-y-1">
              {ONBOARDING_STAGES.map((stage) => {
                const current = step?.stage === stage;
                return (
                  <li
                    key={stage}
                    aria-current={current ? 'step' : undefined}
                    data-stage={stage}
                    className={`rounded-sm px-2 py-1 text-sm ${current ? 'bg-accent/10 font-medium text-heading' : 'text-secondary'}`}
                  >
                    {ONBOARDING_COPY.stages[stage]}
                  </li>
                );
              })}
            </ol>
          </nav>
          <ActionPanel
            item={panel}
            state={server}
            namespace={namespace}
            memex={memex}
            orgName={orgName}
            clientId={clientId}
            onChooseClient={chooseClient}
            onInstall={(route, action) => track('connect.install_action', { client: route.id, action, surface: SURFACE })}
            onPromptCopied={(_buttonId, goal) => {
              if (goal) {
                setGoalChosen(goal);
                track('home.goal_selected', { goal_category: goal });
              }
              track('connect.prompt_copied', { client: clientId, surface: SURFACE });
            }}
            onAnswer={(ref, answer) => agent?.send(`For ${ref.split('/').pop()}, my answer is: ${answer}`)}
          />
        </div>
      </div>
    </div>
  );
}
