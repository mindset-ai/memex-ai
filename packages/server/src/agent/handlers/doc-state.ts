// spec-546: Load a doc's full state from the database and render it for a tool response.
// The single funnel every doc-rendering tool goes through — response-budget-funnel
// (spec-538 ac-16) exists to keep it the only route to formatFullDocState.
//
// Split out of agent/handlers/shared.ts (retired) (renamed tool-contract.ts in t-3)
// [per std-51: a module is named for its contents, never for the act that made it].

import {
  getDoc,
} from "../../services/documents.js";
import {
  listCommentsForDoc,
} from "../../services/comments.js";
import {
  listDecisions,
} from "../../services/decisions.js";
import {
  listTasks,
} from "../../services/tasks.js";
import { facetKeysByTask, facetKeysByDecision } from "../../services/facet-ballot.js";
import {
  listDocTags,
} from "../../services/tags.js";
import {
  formatFullDocState,
  nudgeInputFor,
  type InjectedBlock,
} from "../../formatting/formatters.js";
import { toNudgeBlocks, type SpecPhase } from "@memex/shared";
import { peekCadence, type CadencePrediction } from "../../services/guidance-cadence.js";
import type { ToolCtx } from "./tool-contract.js";

export interface FullDocState {
  doc: Awaited<ReturnType<typeof getDoc>>;
  // spec-445 dec-2 — each decision/task carries its stored true facet keys, surfaced on
  // the read (get_doc) as context.
  decs: (Awaited<ReturnType<typeof listDecisions>>[number] & { facets?: string[] })[];
  tasks: (Awaited<ReturnType<typeof listTasks>>[number] & { facets?: string[] })[];
  comments: Awaited<ReturnType<typeof listCommentsForDoc>>;
  // spec-136 t-4: the Spec's tags, rendered inline by formatFullDocState so any
  // doc-state response (get_doc, every mutation) carries them.
  tags: Awaited<ReturnType<typeof listDocTags>>;
}

export async function fullDocState(memexId: string, docIdOrHandle: string): Promise<FullDocState> {
  const doc = await getDoc(memexId, docIdOrHandle);
  const [decs, tasksList, comments, docTags] = await Promise.all([
    listDecisions(memexId, doc.id),
    listTasks(memexId, doc.id),
    // The full state renders task comment counts only, so it does not pay for the
    // criteria read on every mutation [per std-39].
    listCommentsForDoc(memexId, doc.id, { criteria: false }),
    listDocTags(memexId, doc.id),
  ]);
  // spec-445 dec-2 — attach each decision's/task's stored true facet keys so get_doc
  // surfaces the classification as context (batched; a task/decision with no ballot gets []).
  const [decFacets, taskFacets] = await Promise.all([
    facetKeysByDecision(memexId, decs.map((d) => d.id)),
    facetKeysByTask(memexId, tasksList.map((t) => t.id)),
  ]);
  const decsWithFacets = decs.map((d) => ({ ...d, facets: decFacets.get(d.id) ?? [] }));
  const tasksWithFacets = tasksList.map((t) => ({ ...t, facets: taskFacets.get(t.id) ?? [] }));
  return { doc, decs: decsWithFacets, tasks: tasksWithFacets, comments, tags: docTags };
}

/**
 * The read-only cadence peek for the response budget — spec-538 t-16 (dec-11).
 *
 * Only on VERBOSE calls for a Spec: that is the only branch where the seat
 * composes the cadenced phase guidance, so it is the only one where the
 * prediction changes anything, and it keeps the extra primary-key read off
 * every other call [per std-39]. Peeks over the SAME projection the estimator
 * reserves for (`nudgeInputFor` with no tool context), so the ids it predicts
 * are the ids the estimator counts.
 *
 * Any doubt returns undefined, and the estimator then reserves the full
 * projection exactly as before t-16: no key, a key resolver that throws, a
 * document that is not a Spec. A wrong prediction in the other direction is
 * held by the seat's fit-or-defer gate (dec-12 A), never by this function.
 */
async function predictCadenceForBudget(
  doc: FullDocState["doc"],
  ctx: ToolCtx | undefined,
): Promise<CadencePrediction | undefined> {
  if (!ctx?.verbose || !ctx.cadenceKey || doc.docType !== "spec") return undefined;
  let key: string | undefined;
  try {
    key = await ctx.cadenceKey();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[guidance-cadence] cadence key unavailable — reserving guidance in full:", err);
    return undefined;
  }
  const blocks = toNudgeBlocks(nudgeInputFor(doc, doc.status as SpecPhase));
  return peekCadence(key, blocks);
}

/**
 * Format the full doc state for a tool response. Pass `ctx` so the
 * spec phase footer (composed by `toNudge` inside
 * `formatBriefGuidance`) picks up the per-call tool name and the
 * principal's Org-overlay blocks — both surfaces (MCP + React) thread the
 * same context here, which keeps the nudge channel a single composer per
 * b-68 dec-9 (ac-29).
 *
 * `ctx` is optional only for backwards-compatible callers (tests, ad-hoc
 * usage) — production tool dispatch ALWAYS supplies it. When absent, the
 * nudge composes against base data only (tool + orgBlocks are undefined).
 */
export async function formatState(
  baseUrl: string,
  state: FullDocState,
  ctx?: ToolCtx,
  // spec-203 dec-3 (t-3): tool-injected guidance blocks (coverage header, tag
  // summary, nudges). Tools report these instead of concatenating around the
  // call; the composer places them by zone. Absent for the many bare callers.
  blocks?: readonly InjectedBlock[],
): Promise<string> {
  // spec-203 ac-15: formatState renders only the doc BODY (+ tool-injected
  // header/footer blocks). The machine footer is no longer composed here — the
  // single seat `decideFooter` composes and attaches it at the one choke point
  // (`runToolWithSpecTraffic`) on EVERY Spec-resolving call. `ctx` is retained
  // for signature stability (callers pass it); the footer no longer reads it.
  //
  // spec-538 t-16 (dec-11): ctx IS read for one thing — the session the seat
  // will apply the guidance cadence to, so the body's budget can reserve what the
  // footer will actually cost instead of the full projection.
  const cadence = await predictCadenceForBudget(state.doc, ctx);
  return formatFullDocState(
    state.doc,
    state.decs,
    state.tasks,
    baseUrl,
    state.comments,
    undefined,
    cadence ? { cadence } : undefined,
    undefined,
    // spec-136 t-4: the Spec's tags, rendered as a one-line strip in the header.
    state.tags,
    // spec-203 dec-3 (t-3): tool-injected guidance, placed by the composer.
    blocks,
  );
}
