// spec-643 (t-3): the facts the next-step resolver needs, for the signed-in user in ONE Memex.
//
// The route B agent reads them through the `onboarding_state` host read, and the route B page
// through GET …/agent-tools/onboarding-state, so the conversation and the page relay one
// answer. Every query names this Memex's id explicitly, on top of the request's RLS context
// [per std-36]; a spec outside the Memex is simply not a fact here (std-7).
//
// Bounded [per std-39]: at most MAX_SPECS of the person's own specs, then one query each for
// their decisions, active ACs, tasks, the latest test result per AC and their QA reports.
//
// Whether a spec is ready for its next phase is the spec page's own gate (phaseGate in
// @memex/shared), fed the same facts, so Getting Started never says "ready" while the spec
// page refuses (spec-643 issue-2).
import { and, desc, eq, inArray, isNull, like, ne, sql } from "drizzle-orm";
import {
  countUnresolvedDecisions,
  isSpecNarrativeStale,
  nextOnboardingStep,
  ONBOARDING_COPY,
  phaseGate,
  type OnboardingFacts,
  type OnboardingSpecFact,
  type OnboardingStep,
  type SpecPhase,
} from "@memex/shared";
import { db } from "../db/connection.js";
import {
  acs,
  decisions,
  docSections,
  documents,
  memexes,
  namespaces,
  orgMemberships,
  tasks,
  testEventLatest,
  userJourneyMilestones,
  users,
} from "../db/schema.js";

/** The specs a later visit looks across. A person with more sees their most recent. */
const MAX_SPECS = 10;

const PHASES: ReadonlySet<string> = new Set(["draft", "specify", "build", "verify", "done"]);

export interface OnboardingState {
  facts: OnboardingFacts;
  step: OnboardingStep;
}

/** The facts and the resolver's answer for `userId` in the Memex `memexId` (`memex` is `<ns>/<mx>`). */
export async function readOnboardingState(opts: { memexId: string; memex: string; userId: string }): Promise<OnboardingState> {
  const facts = await readOnboardingFacts(opts);
  return { facts, step: nextOnboardingStep(facts) };
}

async function readOnboardingFacts({
  memexId,
  memex,
  userId,
}: {
  memexId: string;
  memex: string;
  userId: string;
}): Promise<OnboardingFacts> {
  const [rungs, memexRow, specRows] = await Promise.all([
    db
      .select({ milestone: userJourneyMilestones.milestone })
      .from(userJourneyMilestones)
      .where(
        and(
          eq(userJourneyMilestones.userId, userId),
          inArray(userJourneyMilestones.milestone, ["first_connection", "first_tool_call"]),
        ),
      ),
    db
      .select({ featureState: memexes.featureState, kind: namespaces.kind, ownerOrgId: namespaces.ownerOrgId })
      .from(memexes)
      .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
      .where(eq(memexes.id, memexId))
      .limit(1),
    db
      .select({
        id: documents.id,
        handle: documents.handle,
        title: documents.title,
        status: documents.status,
        narrativeLastConsolidatedAt: documents.narrativeLastConsolidatedAt,
      })
      .from(documents)
      .where(
        and(
          eq(documents.memexId, memexId),
          eq(documents.docType, "spec"),
          eq(documents.createdByUserId, userId),
          eq(documents.isDemo, false),
          isNull(documents.archivedAt),
        ),
      )
      // Open work first, then the most recently moved.
      .orderBy(sql`(${documents.status} = 'done')`, desc(documents.statusChangedAt))
      .limit(MAX_SPECS),
  ]);

  const milestones = new Set(rungs.map((r) => r.milestone));
  const row = memexRow[0];
  const firstAgentResultAt = (row?.featureState as { firstAgentResultAt?: string } | null)?.firstAgentResultAt ?? null;
  const [specs, hasTeammates] = await Promise.all([
    specFacts(memexId, memex, specRows),
    row?.kind === "org" && row.ownerOrgId ? hasOtherActiveMember(row.ownerOrgId, userId) : Promise.resolve(false),
  ]);

  return {
    mcpConnected: milestones.has("first_connection"),
    mcpToolCalled: milestones.has("first_tool_call"),
    firstAgentResultAt,
    specs,
    hasTeammates,
  };
}

async function hasOtherActiveMember(orgId: string, userId: string): Promise<boolean> {
  const rows = await db
    .select({ userId: orgMemberships.userId })
    .from(orgMemberships)
    .innerJoin(users, eq(users.id, orgMemberships.userId))
    .where(
      and(
        eq(orgMemberships.orgId, orgId),
        eq(orgMemberships.status, "active"),
        eq(users.status, "active"),
        ne(orgMemberships.userId, userId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

async function specFacts(
  memexId: string,
  memex: string,
  rows: { id: string; handle: string; title: string; status: string; narrativeLastConsolidatedAt: Date | null }[],
): Promise<OnboardingSpecFact[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [allDecisions, activeAcs, qaReports, taskRows] = await Promise.all([
    db
      .select({
        id: decisions.id,
        docId: decisions.docId,
        seq: decisions.seq,
        status: decisions.status,
        createdAt: decisions.createdAt,
        resolvedAt: decisions.resolvedAt,
      })
      .from(decisions)
      .where(and(eq(decisions.memexId, memexId), inArray(decisions.docId, ids)))
      .orderBy(decisions.seq),
    db
      .select({ docId: acs.briefId, seq: acs.seq, acceptedAt: acs.acceptedAt })
      .from(acs)
      .where(and(eq(acs.memexId, memexId), inArray(acs.briefId, ids), eq(acs.status, "active"))),
    db
      .selectDistinct({ docId: docSections.docId })
      .from(docSections)
      .where(and(eq(docSections.memexId, memexId), inArray(docSections.docId, ids), like(docSections.sectionType, "qa_report%"))),
    db
      .select({ docId: tasks.docId, status: tasks.status })
      .from(tasks)
      .where(and(eq(tasks.memexId, memexId), inArray(tasks.docId, ids))),
  ]);
  const openDecisions = allDecisions.filter((d) => d.status === "open");

  const handleOf = new Map(rows.map((r) => [r.id, r.handle]));
  const acRef = (docId: string, seq: number) => `${memex}/specs/${handleOf.get(docId)}/acs/ac-${seq}`;
  const acRefs = activeAcs.map((a) => acRef(a.docId, a.seq));
  // An AC passes when its latest results include a pass and no failure.
  const results =
    acRefs.length === 0
      ? []
      : await db
          .select({ ref: testEventLatest.subjectRef, status: testEventLatest.latestStatus })
          .from(testEventLatest)
          .where(and(eq(testEventLatest.memexId, memexId), inArray(testEventLatest.subjectRef, acRefs)));
  const passed = new Set<string>();
  const failed = new Set<string>();
  for (const r of results) (r.status === "pass" ? passed : failed).add(r.ref);
  const withQa = new Set(qaReports.map((q) => q.docId));
  const acceptedRefs = new Set(activeAcs.filter((a) => a.acceptedAt !== null).map((a) => acRef(a.docId, a.seq)));

  return rows.map((r): OnboardingSpecFact => {
    const ref = `${memex}/specs/${r.handle}`;
    const phase = (PHASES.has(r.status) ? r.status : "draft") as SpecPhase;
    const waitingDecisionRefs = openDecisions.filter((d) => d.docId === r.id).map((d) => `${ref}/decisions/dec-${d.seq}`);
    const mine = activeAcs.filter((a) => a.docId === r.id).map((a) => acRef(a.docId, a.seq));
    const acsPassing = mine.filter((a) => passed.has(a) && !failed.has(a)).length;
    const hasQaReport = withQa.has(r.id);
    // The spec page's own gate, from the same facts it reads. A draft has no gate: the spec
    // page offers the move to specify at once. "Unverified" is what the spec page counts: an
    // active criterion with no passing latest result and no human acceptance (spec-188).
    const specDecisions = allDecisions
      .filter((d) => d.docId === r.id)
      .map((d) => ({
        id: d.id,
        createdAt: d.createdAt,
        resolvedAt: d.resolvedAt,
        status: d.status as "open" | "resolved" | "candidate" | "rejected",
      }));
    const specTasks = taskRows.filter((t) => t.docId === r.id);
    const gate = phaseGate({
      phase,
      decisionCount: specDecisions.length,
      openDecisionCount: countUnresolvedDecisions(specDecisions),
      narrativeStaleFromDecisions: isSpecNarrativeStale(r.narrativeLastConsolidatedAt, specDecisions, []),
      activeAcCount: mine.length,
      unverifiedAcCount: mine.filter((a) => !(passed.has(a) && !failed.has(a)) && !acceptedRefs.has(a)).length,
      taskCount: specTasks.length,
      openTaskCount: specTasks.filter((t) => t.status !== "complete").length,
    });
    const readyForNextPhase = phase === "draft" || (phase !== "done" && gate === null);
    return {
      ref,
      title: r.title,
      phase,
      waitingDecisionRefs,
      readyForNextPhase,
      acsPassing,
      acsTotal: mine.length,
      hasQaReport,
      tasksDone: specTasks.filter((t) => t.status === "complete").length,
      tasksTotal: specTasks.length,
    };
  });
}

/** A decision waiting on the person, as the page's decision card shows it. */
export interface WaitingDecision {
  ref: string;
  specRef: string;
  title: string;
  options: string[];
}

/** The open decisions on the person's specs (already read as facts), with their titles and
 *  option labels, so the action panel can show one. Scoped to this Memex. */
export async function readWaitingDecisions(
  memexId: string,
  memex: string,
  specs: readonly OnboardingSpecFact[],
): Promise<WaitingDecision[]> {
  const handles = specs.filter((s) => s.waitingDecisionRefs.length > 0).map((s) => s.ref.split("/").pop()!);
  if (handles.length === 0) return [];
  const rows = await db
    .select({ handle: documents.handle, seq: decisions.seq, title: decisions.title, options: decisions.options })
    .from(decisions)
    .innerJoin(documents, eq(documents.id, decisions.docId))
    .where(
      and(
        eq(decisions.memexId, memexId),
        eq(documents.memexId, memexId),
        eq(documents.docType, "spec"),
        inArray(documents.handle, handles),
        eq(decisions.status, "open"),
      ),
    )
    .orderBy(decisions.seq);
  return rows.map((r) => {
    const specRef = `${memex}/specs/${r.handle}`;
    const options = Array.isArray(r.options)
      ? (r.options as unknown[])
          .map((o) => (o && typeof o === "object" && typeof (o as { label?: unknown }).label === "string" ? (o as { label: string }).label : null))
          .filter((l): l is string => l !== null)
      : [];
    return { ref: `${specRef}/decisions/dec-${r.seq}`, specRef, title: r.title, options };
  });
}

/**
 * The answer as the agent reads it: the stage, each action with its label, kind and target
 * ref, and the facts behind it. Plain lines of data; the agent says it in its own words, and
 * the page renders what each action points at.
 */
export function formatOnboardingState({ facts, step }: OnboardingState): string {
  const lines = [
    `stage: ${step.stage} (${ONBOARDING_COPY.stages[step.stage]})`,
    `coding agent connected: ${facts.mcpConnected || facts.mcpToolCalled ? "yes" : "no"}`,
    `first result: ${facts.firstAgentResultAt ? "yes" : "no"}`,
    `teammates in this Memex: ${facts.hasTeammates ? "yes" : "no"}`,
    step.actions.length === 0 ? "next actions: none — nothing needs the person right now" : "next actions, most pressing first:",
    ...step.actions.map((a, i) => {
      const t = a.target;
      const target =
        t.type === "install_route"
          ? `install route ${t.route ?? "(not chosen yet)"}`
          : t.type === "prompt_buttons"
            ? `prompt buttons ${t.buttonIds.join(", ")}`
            : t.type === "prompt_button"
              ? `prompt button ${t.buttonId}${t.specRef ? ` for ${t.specRef}` : ""}`
              : t.type === "members"
                ? "the Memex's members"
                : t.ref;
      return `${i + 1}. ${ONBOARDING_COPY.actions[a.label]} — kind ${a.kind}, target ${target}, done when ${a.completesOn}`;
    }),
  ];
  if (facts.specs.length > 0) {
    lines.push("specs:");
    for (const s of facts.specs) {
      lines.push(
        `- ${s.ref} "${s.title}" phase ${s.phase}, ${s.waitingDecisionRefs.length} open decision(s), ACs ${s.acsPassing}/${s.acsTotal} passing, QA report ${s.hasQaReport ? "yes" : "no"}`,
      );
    }
  }
  return lines.join("\n");
}
