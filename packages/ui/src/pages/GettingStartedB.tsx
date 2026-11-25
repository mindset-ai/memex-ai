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
  HOME_GOALS,
  ONBOARDING_STAGES,
  nextOnboardingStep,
  onboardingStepKey,
  type HomeGoalId,
  type OnboardingFacts,
} from '@memex/shared';
import { useAuth } from '../components/AuthContext';
import type { ExternalAgent } from '../components/ChatContext';
import { useMemexFeatures } from '../components/features/MemexFeatures';
import type { GettingStartedVariant } from '../components/features/useFirstRun';
import { ActionPanel, panelItemFor, panelItemForAction, type PanelItem } from '../components/onboarding/ActionPanel';
import {
  reportedStepStorageKey,
  useOnboardingEvents,
  type OnboardingSnapshot,
} from '../components/onboarding/onboardingEvents';
import { installRoute, installRoutes } from '../components/AgentInstallPicker';
import { PageHeader } from '../components/PageHeader';
import { useAgentConnection } from '../hooks/useAgentConnection';
import { useBoardChangeStream } from '../hooks/useListChangeStream';
import { useTelemetry } from '../hooks/useTelemetry';
import { MindsetAgentHost } from '../mindset/MindsetAgentHost';
import { NextPromptCard, nextPromptFor } from '../components/onboarding/NextPromptCard';
import { specHandoffContext } from '../components/PhaseHandoffLines';
import { buildTenantUrl } from '../utils/tenantUrl';
import { fetchOnboardingState, type OnboardingStateResponse } from '../mindset/api';
import { useMindsetConfig } from '../mindset/useMindsetConfig';
import type { AgentClientId } from '../utils/mcpUrl';

const SURFACE = 'home';
const RAIL_STAGES = ONBOARDING_STAGES.filter((stage) => stage !== 'welcome');
/** How long after the person acts through the agent a step change counts as the agent's own. */
const AGENT_ACTION_WINDOW_MS = 120_000;

// The person's choices on this page, remembered per Memex in this browser (a convenience:
// unavailable storage only means the defaults show again on reload).
function readStored<T extends string>(key: string | null, valid: (v: string) => v is T): T | null {
  if (!key) return null;
  try {
    const value = window.localStorage.getItem(key);
    return value && valid(value) ? value : null;
  } catch {
    return null;
  }
}

function writeStored(key: string | null, value: string): void {
  if (!key) return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage unavailable: nothing worse than the defaults on reload.
  }
}

const isClientId = (v: string): v is AgentClientId => installRoutes().some((r) => r.id === v);
const isGoalId = (v: string): v is HomeGoalId => HOME_GOALS.some((g) => g.id === v);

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

  // The picker opens on a sensible default (Claude Code), and that default counts as the
  // choice: the person changes it if it is wrong rather than being asked to pick first. The
  // choice is remembered per Memex in this browser, so a reload does not ask again.
  const choiceKey = namespace && memex ? `memex:getting-started-b:agent:${namespace}/${memex}` : null;
  const [clientId, setClientId] = useState<AgentClientId>(() => readStored(choiceKey, isClientId) ?? 'claude-code');
  const agentChosen: AgentClientId = clientId;
  const goalKey = choiceKey ? `${choiceKey}:goal` : null;
  const [goalChosen, setGoalChosen] = useState<HomeGoalId | null>(() => readStored(goalKey, isGoalId));
  // What the agent last drew, for the step it drew it on.
  const [agentPanel, setAgentPanel] = useState<{ key: string | null; item: PanelItem } | null>(null);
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
  // The rail starts at connecting: "welcome" has nothing to do in it, and choosing a coding
  // agent is part of connecting one, so the resolver's welcome stage reads as connect here.
  const railStage = step?.stage === 'welcome' ? 'connect' : (step?.stage ?? null);
  const currentIndex = railStage ? RAIL_STAGES.indexOf(railStage) : -1;
  const agentLabel = agentChosen ? installRoute(agentChosen).label : null;
  // The panel shows the resolver's next step at once, so it never waits on the model. What
  // the agent draws replaces it until the step moves on; then the next step shows again.
  const stepKey = step ? onboardingStepKey(step) : null;
  const panel: PanelItem | null =
    agentPanel && agentPanel.key === stepKey ? agentPanel.item : panelItemForAction(step?.actions[0]);
  const stepKeyRef = useRef(stepKey);
  stepKeyRef.current = stepKey;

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
  // A decision answered through the agent is the agent's own write: it narrates it, so the
  // page does not report the step that follows as news (that read as the agent repeating).
  const agentActedAt = useRef(0);
  useOnboardingEvents(snapshot, send, agentLabel, {
    agentCaused: () => Date.now() - agentActedAt.current < AGENT_ACTION_WINDOW_MS,
    resumed: agent?.resumed ?? false,
    storageKey: namespace && memex ? reportedStepStorageKey(`${namespace}/${memex}`) : null,
  });

  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current) return;
    viewed.current = true;
    track('home.viewed');
  }, [track]);

  const chooseClient = useCallback(
    (id: AgentClientId) => {
      setClientId(id);
      writeStored(choiceKey, id);
      track('connect.client_selected', { client: id, surface: SURFACE });
    },
    [track, choiceKey],
  );

  const onPanelTool = useCallback((toolName: string, args: Record<string, unknown>) => {
    const item = panelItemFor(toolName, args, serverRef.current);
    if (typeof item === 'string') return item;
    if (item.kind === 'install' && item.client) setClientId(item.client);
    setAgentPanel({ key: stepKeyRef.current, item });
    return 'shown';
  }, []);

  const orgName =
    session?.memberships?.find((m) => m.slug === namespace && m.memexSlug === memex && m.kind !== 'personal')?.name ?? null;

  const promptCopied = (_buttonId: string | null, goal: HomeGoalId | null) => {
    if (goal) {
      setGoalChosen(goal);
      writeStored(goalKey, goal);
      track('home.goal_selected', { goal_category: goal });
    }
    track('connect.prompt_copied', { client: clientId, surface: SURFACE });
  };

  // The one thing to paste next, docked under the conversation.
  const nextPrompt =
    namespace && memex
      ? nextPromptFor(step?.actions[0], {
          clientId,
          memexContext: { memexRef: `${namespace}/${memex}`, memexUrl: buildTenantUrl(namespace, memex) },
          specContext: (ref) => {
            const spec = server?.facts.specs.find((s) => s.ref === ref);
            return spec ? { ...specHandoffContext({ handle: ref.split('/').pop()!, title: spec.title }) } : null;
          },
        })
      : null;

  if (!namespace || !memex) return null;

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col px-4 py-6 sm:px-8" data-testid="getting-started-b">
      <PageHeader title="Getting Started" />
      <div className="mt-2 grid gap-8 lg:grid-cols-[minmax(0,1fr)_26rem] xl:gap-12">
        <div className="flex min-h-[32rem] flex-col lg:h-[calc(100vh-11rem)]">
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
          {nextPrompt && (
            <NextPromptCard
              prompt={nextPrompt}
              onCopied={(p) => {
                if (p.buttonId) promptCopied(p.buttonId, HOME_GOALS.find((g) => g.buttonId === p.buttonId)?.id ?? null);
                else track('connect.install_action', { client: clientId, action: 'copy_command', surface: SURFACE });
              }}
            />
          )}
        </div>
        {/* The rail and the next step stay in view while the conversation scrolls. */}
        <div className="space-y-4 lg:sticky lg:top-6 lg:self-start">
          <nav aria-label="Where you are" data-testid="onboarding-rail" className="rounded-lg border border-edge-subtle bg-surface/40 p-4">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Where you are</h2>
            <ol className="space-y-1">
              {RAIL_STAGES.map((stage, index) => {
                const current = railStage === stage;
                // Stages run in order, so every stage before the current one is done.
                const done = currentIndex > index;
                return (
                  <li
                    key={stage}
                    aria-current={current ? 'step' : undefined}
                    data-stage={stage}
                    data-done={done ? 'true' : undefined}
                    className={`flex items-center gap-2 rounded-sm px-2 py-1 text-sm ${
                      current ? 'bg-accent/10 font-medium text-heading' : done ? 'text-primary' : 'text-secondary'
                    }`}
                  >
                    <span className="flex h-4 w-4 flex-none items-center justify-center">
                      {done ? (
                        <svg
                          role="img"
                          aria-label="done"
                          viewBox="0 0 16 16"
                          className="h-4 w-4 text-status-success-text"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M3.5 8.5l3 3 6-7" />
                        </svg>
                      ) : current ? (
                        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-accent" />
                      ) : (
                        <span aria-hidden="true" className="h-2 w-2 rounded-full border border-edge" />
                      )}
                    </span>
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
            onPromptCopied={promptCopied}
            onAnswer={(ref, answer) => {
              agentActedAt.current = Date.now();
              agent?.send(`For ${ref.split('/').pop()}, my answer is: ${answer}`);
            }}
            connected={snapshot ? snapshot.facts.mcpConnected || snapshot.facts.mcpToolCalled : null}
            goalChosen={goalChosen}
            heading={step?.actions[0] ? ONBOARDING_COPY.actions[step.actions[0].label] : null}
            actionLabel={step?.actions[0]?.label ?? null}
          />
        </div>
      </div>
    </div>
  );
}
