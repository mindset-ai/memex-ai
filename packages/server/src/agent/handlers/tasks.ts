// spec-366 (sol-1): per-domain tool handlers extracted from agent/tool-specs.ts.
// Each module owns one domain's ToolSpec entries (schema + handler);
// agent/tool-specs.ts composes them into the single `toolSpecs` catalogue.
// Infra (ToolCtx, helpers, guidance envelope) lives in ./shared.js (std-12).

import {
  z,
} from "zod";
import {
  buildChildRef,
  buildDocRef,
} from "../../mcp/refs.js";
import {
  resolveServedAcIds,
  servedAcHandles,
  servesLine,
  specHasActiveAcs,
} from "../../services/task-ac-links.js";

/**
 * spec-579: the create_task response line about what the new task serves. Given
 * servesAcs → echo the stored set (dec-2). Omitted on a Spec with active ACs → the
 * dec-4 nudge. Omitted on a Spec with none → nothing. Post-commit and advisory, so a
 * failed read yields no line (std-53).
 */
async function describeServedSet(
  taskId: string,
  given: boolean,
  memexId: string,
  docId: string,
): Promise<string> {
  if (given) {
    const echoed = await afterCommit("create_task served-ACs echo", () => servedAcHandles(taskId));
    return echoed.ok ? ` — ${servesLine(echoed.value)}` : "";
  }
  const hasAcs = await afterCommit("create_task servesAcs nudge", () => specHasActiveAcs(memexId, docId));
  return hasAcs.ok && hasAcs.value
    ? " — serves no acceptance criterion: name them with servesAcs (update_task can still add them)."
    : "";
}

/** spec-579: " — serves ac-1, ac-2" on a linked task's list line; nothing otherwise. */
function servesTag(seqs: number[]): string {
  return seqs.length > 0 ? ` — serves ${seqs.map((n) => `ac-${n}`).join(", ")}` : "";
}
import {
  createTask,
  listTasks,
  getTask,
  updateTaskStatus,
  updateTask,
  deleteTask,
  getReadyTasks,
} from "../../services/tasks.js";
import {
  addBlocker,
  removeBlocker,
} from "../../services/shared/blockers.js";
// spec-423 dec-5 — the forced facet ballot + payoff readout. Vocab is read via
// facet-ballot.ts → facet-vocab.ts (NO-LLM); the classifier engine is never imported
// on this request path (the facet-classifier-no-request-path regression guard).
import {
  requireBallotForMemex,
  validateBallotForMemex,
  taskBallotTrueFacets,
  facetKeysByTask,
} from "../../services/facet-ballot.js";
import { parseBallotArg, storeRouteAndReadout, routeAndReadout } from "../../services/facet-consume.js";
import { afterCommit } from "../../services/after-commit.js";
import {
  ValidationError,
} from "../../types/errors.js";
import {
  formatReadyTasks,
  formatDocStatusHeader,
} from "../../formatting/formatters.js";
import {
  formatState,
  fullDocState,
} from "./doc-state.js";
import {
  VERBOSE_FIELD,
  isDocLikeKind,
  reqCtx,
  resolveRefArg,
  type ToolSpec,
  contentOptionalsOf,
} from "./tool-contract.js";
import { eq } from "drizzle-orm";
import { db } from "../../db/connection.js";
import { taskDeps } from "../../db/schema.js";

// ── Moved here from shared.ts by spec-546 t-2: this file is the symbol's only
// consumer, so it lives with its consumer and is private [per std-51].
const TASK_STATUS = ["not_started", "in_progress", "complete"] as const;

// Per dec-1 of doc-20: terse update_task on addBlocker/removeBlocker reports
// the resulting [READY] / [BLOCKED-by-...] marker so the agent doesn't need a
// follow-up `list_tasks` call to learn the new state.
function formatTaskReadyMarker(t: {
  blockedByDecisions: { seq: number }[];
  blockedByTasks: { seq: number }[];
}): string {
  const handles = [
    ...t.blockedByDecisions.map((d) => `D-${d.seq}`),
    ...t.blockedByTasks.map((bt) => `T-${bt.seq}`),
  ];
  return handles.length === 0 ? "[READY]" : `[BLOCKED-by-${handles.join(",")}]`;
}

// Per dec-1 of doc-20: terse update_task(status='complete') reports
// dependents that JUST became unblocked by this completion. Returns the
// fresh blocker state (`getTask`) for each dependent and filters to the
// ones whose blocker set is now empty.
async function findNewlyUnblockedDependents(
  memexId: string,
  completedTaskId: string,
): Promise<{ id: string; seq: number }[]> {
  const dependentRows = await db
    .select({ taskId: taskDeps.taskId })
    .from(taskDeps)
    .where(eq(taskDeps.dependsOnId, completedTaskId));
  if (dependentRows.length === 0) return [];
  const fresh = await Promise.all(
    dependentRows.map((row) => getTask(memexId, row.taskId).catch(() => null)),
  );
  return fresh
    .filter((t): t is NonNullable<typeof t> => t !== null && !t.blocked)
    .map((t) => ({ id: t.id, seq: t.seq }));
}


export const tasksTools: ToolSpec[] = [
  {
    name: "list_tasks",
    annotations: { title: "List tasks", readOnlyHint: true, destructiveHint: false },
    description:
      "List tasks on a document, with optional filters. " +
      "`readyOnly: true` returns only unblocked, not_started tasks (replaces get_ready_tasks) — the response includes a pre-task reminder. " +
      "Without filters, behaves like the task subset of get_doc.",
    schema: {
      ref: z
        .string()
        .describe(
          "Canonical ref to the parent document, e.g. `mindset/main/specs/spec-N`.",
        ),
      readyOnly: z
        .boolean()
        .optional()
        .describe("Only return tasks with status='not_started' and no open blockers."),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      const readyOnly = input.readyOnly as boolean | undefined;

      const resolved = await resolveRefArg(ctx, ref);
      if (!isDocLikeKind(resolved.entity.kind)) {
        throw new ValidationError(
          `list_tasks expects a doc-level ref; got ${resolved.entity.kind}.`,
        );
      }
      const { memexId, doc, slugs } = resolved;

      if (ctx.verbose) {
        if (readyOnly) {
          const ready = await getReadyTasks(memexId, doc.id);
          return `${formatDocStatusHeader(doc)}\n\n${formatReadyTasks(ready, doc.handle)}`;
        }
        const all = await listTasks(memexId, doc.id);
        if (all.length === 0) {
          return `${formatDocStatusHeader(doc)}\n\nNo tasks on this doc.`;
        }
        // spec-445 dec-2 — surface each task's stored facets as context.
        const vFacets = await facetKeysByTask(memexId, all.map((t) => t.id));
        const lines = all.map((t) => {
          const f = vFacets.get(t.id) ?? [];
          return `- t-${t.seq} [${t.status}] "${t.title}"${servesTag(t.servesAcSeqs)}${f.length > 0 ? ` {facets: ${f.join(", ")}}` : ""}`;
        });
        return `${formatDocStatusHeader(doc)}\n\n${lines.join("\n")}`;
      }

      // Terse path. Per dec-4: include the canonical task ref + READY|BLOCKED
      // marker so a follow-up `update_task` call has everything it needs
      // without another round-trip.
      if (readyOnly) {
        const ready = await getReadyTasks(memexId, doc.id);
        if (ready.length === 0) return "No ready tasks.";
        return ready
          .map((t) => {
            const taskRef = buildChildRef(slugs, doc, { type: "tasks", seq: t.seq });
            return `- ref: ${taskRef} [not_started, READY] "${t.title}"`;
          })
          .join("\n");
      }
      const all = await listTasks(memexId, doc.id);
      if (all.length === 0) return "No tasks on this doc.";
      // spec-445 dec-2 — surface each task's stored facets as context.
      const listFacets = await facetKeysByTask(memexId, all.map((t) => t.id));
      return all
        .map((t) => {
          const blockerHandles = [
            ...t.blockedByDecisions.map((d) => `dec-${d.seq}`),
            ...t.blockedByTasks.map((bt) => `t-${bt.seq}`),
          ];
          const marker =
            blockerHandles.length > 0
              ? `BLOCKED-by-${blockerHandles.join(",")}`
              : "READY";
          const taskRef = buildChildRef(slugs, doc, { type: "tasks", seq: t.seq });
          const f = listFacets.get(t.id) ?? [];
          return `- ref: ${taskRef} [${t.status}, ${marker}] "${t.title}"${servesTag(t.servesAcSeqs)}${f.length > 0 ? ` {facets: ${f.join(", ")}}` : ""}`;
        })
        .join("\n");
    },
  },
  {
    name: "create_task",
    annotations: { title: "Create task", readOnlyHint: false, destructiveHint: false },
    description:
      "Create a task. Build-phase only — see the two non-negotiable rules in the MCP instructions (tasks only in 'build', resolve open decisions first; a 'decide/choose/figure out/pick' title is a decision-in-disguise → use create_decision instead). Include acceptance criteria.",
    schema: {
      ref: z
        .string()
        .describe(
          "Canonical ref to the parent document, e.g. `mindset/main/specs/spec-N`.",
        ),
      title: z.string().describe("Concrete unit of work — outcome, not a research/decide verb."),
      description: z.string().describe("What the task delivers and any constraints the implementer needs."),
      acceptanceCriteria: z
        .array(z.object({ description: z.string(), done: z.boolean().default(false) }))
        .optional()
        .describe("Checklist items that gate completion. Each {description, done?:false}."),
      sectionRef: z.string().optional().describe("Section type this task delivers against."),
      servesAcs: z
        .array(z.string())
        .optional()
        .describe(
          "The Spec's acceptance criteria this task makes true, as canonical AC refs (e.g. `mindset/main/specs/spec-N/acs/ac-M`). Only this Spec's active ACs are accepted; anything else is refused before writing. Not the same as acceptanceCriteria (the task's own checklist).",
        ),
      // spec-423 dec-5 — the forced facet ballot. A COMPLETE verdict over the Memex's
      // facet vocabulary: an explicit true/false for each facet, or none:true for
      // honest no-facet work. REQUIRED where the Memex has a vocabulary (create_task
      // FAILS without it); an empty, contradictory, incomplete, or unknown-key ballot is
      // rejected with the vocabulary re-handed (call the `facets` tool, verb 'list').
      facetBallot: z
        .object({
          verdict: z.record(z.string(), z.boolean()).describe("Complete map: facet slug → true/false."),
          none: z.boolean().describe("true = this work governs no facet (every verdict false)."),
        })
        .optional()
        .describe(
          "REQUIRED where this Memex has a facet vocabulary: create_task FAILS without a complete ballot. The facets this work touches, which surface the standards governing it. First call the `facets` tool (verb:'list') to read the vocabulary, then pass a true/false verdict for EVERY facet, or none:true for honest no-facet work.",
        ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      const title = input.title as string;
      const description = input.description as string;
      const acceptanceCriteria = input.acceptanceCriteria as
        | Array<{ description: string; done: boolean }>
        | undefined;
      const sectionRef = input.sectionRef as string | undefined;

      const resolved = await resolveRefArg(ctx, ref);
      if (!isDocLikeKind(resolved.entity.kind)) {
        throw new ValidationError(
          `create_task expects a doc-level ref; got ${resolved.entity.kind}.`,
        );
      }
      const { memexId, doc, slugs } = resolved;
      // spec-579 dec-3 — validate servesAcs BEFORE any write (std-53): a refused ref
      // must leave no task behind.
      const servesAcRefs = input.servesAcs as string[] | undefined;
      const servesAcIds =
        servesAcRefs !== undefined
          ? await resolveServedAcIds(memexId, doc.id, buildDocRef(slugs, doc), servesAcRefs)
          : undefined;
      // FACET BALLOT — REQUIRED where the Memex has a facet vocabulary (re-tightened from
      // the spec-423 dec-5 optional relaxation). ABSENT ballot + non-empty vocab → hard
      // fail with a re-handing remediation error (BEFORE creating, so no orphan task);
      // PROVIDED ballot → validate strictly (re-hand on an invalid one). An empty-vocab
      // Memex (bare test fixtures) needs no ballot. The channel tailors the error: only a
      // non-in-app caller gets the "reload your MCP server" branch.
      const hasBallot = input.facetBallot !== undefined;
      const ballot = parseBallotArg(input.facetBallot);
      const vocab = await requireBallotForMemex(
        memexId,
        // spec-499 dec-2 — see the matching call in handlers/decisions.ts: argument
        // NAMES only, so an absent ballot can be diagnosed rather than merely reported.
        { provided: hasBallot, ballot, receivedArgNames: Object.keys(input) },
        {
          noun: "task",
          channel: ctx.channel,
          // spec-565 ac-4 — DERIVED from create_task's own schema (below), never hand-listed:
          // a literal here goes stale the day the verb gains an optional, and the
          // refusal would then describe a contract that no longer exists.
          declaredOptionals: CREATE_TASK_OPTIONALS,
        },
      );
      const task = await createTask(
        memexId,
        doc.id,
        title,
        description,
        acceptanceCriteria,
        sectionRef,
        reqCtx(ctx),
        { servesAcIds },
      );
      const taskRef = buildChildRef(slugs, doc, { type: "tasks", seq: task.seq });
      // spec-579: the task is committed; what follows only describes it, so a failed read
      // degrades to no line rather than reporting the create as failed (std-53).
      const servesSuffix = await describeServedSet(task.id, servesAcIds !== undefined, memexId, doc.id);
      // Store + route the ballot only when one was provided (the top-K governing-standards
      // readout is its payoff); an absent ballot contributes no facet routing.
      const readout = hasBallot
        ? await storeRouteAndReadout({
            memexId,
            specDocId: doc.id,
            noun: "task",
            rowId: task.id,
            ownerRef: taskRef,
            queryText: `${title}\n${description}`,
            ballot,
            vocab,
            ctx: reqCtx(ctx),
            // spec-560 dec-3: declared, never defaulted (std-50).
            writeKind: "create",
          })
        : "";
      if (ctx.verbose) {
        const state = await fullDocState(memexId, doc.id);
        const url = await ctx.workspaceUrl(memexId);
        return (await formatState(url, state, ctx)) + readout;
      }
      return `Task created: ref: ${taskRef} "${task.title}"${servesSuffix}${readout}`;
    },
  },
  {
    name: "update_task",
    annotations: { title: "Update task", readOnlyHint: false, destructiveHint: false },
    description:
      "Update a task. Pass only the fields you want to change. Replaces update_task_status, add_blocker, remove_blocker.\n" +
      "  - **status**: 'not_started' | 'in_progress' | 'complete'. Completing may unblock dependents.\n" +
      "  - **addBlockerRef**: canonical ref to a decision or task in the same parent doc.\n" +
      "  - **removeBlockerRef**: canonical ref to a decision or task in the same parent doc.\n" +
      "  - **title / description / acceptanceCriteria / sectionRef**: in-place edits.\n" +
      "Multiple fields can be set in one call (e.g. status + acceptanceCriteria for verification).\n" +
      "When transitioning to `status: 'in_progress'` on a Spec in build, MUST call `get_information(topic='ac-emission')` first if you haven't already this session — that's the moment you're about to write code + tests, and the AC tagging mechanic is non-obvious.",
    schema: {
      ref: z
        .string()
        .describe(
          "Canonical ref to the task, e.g. `mindset/main/specs/spec-N/tasks/t-N`.",
        ),
      status: z.enum(TASK_STATUS).optional().describe("'not_started' | 'in_progress' | 'complete'. Completing may unblock dependents."),
      title: z.string().optional().describe("Replace the task title."),
      description: z.string().optional().describe("Replace the task description."),
      acceptanceCriteria: z
        .array(z.object({ description: z.string(), done: z.boolean().default(false) }))
        .optional()
        .describe("Replace the acceptance-criteria checklist (each item: {description, done?:false})."),
      sectionRef: z.string().nullable().optional().describe("Section type this task delivers against. Pass null to clear."),
      servesAcs: z
        .array(z.string())
        .optional()
        .describe(
          "The Spec's acceptance criteria this task makes true — REPLACES the current set; [] clears it; omit to leave it unchanged —, as canonical AC refs (e.g. `mindset/main/specs/spec-N/acs/ac-M`). Only this Spec's active ACs are accepted; anything else is refused before writing. Not the same as acceptanceCriteria (the task's own checklist).",
        ),
      addBlockerRef: z
        .string()
        .optional()
        .describe(
          "Canonical ref to a decision or task in the same parent doc, e.g. `mindset/main/specs/spec-N/decisions/dec-N`.",
        ),
      removeBlockerRef: z
        .string()
        .optional()
        .describe(
          "Canonical ref to a decision or task in the same parent doc, e.g. `mindset/main/specs/spec-N/decisions/dec-N`.",
        ),
      // spec-445 dec-1 — edit a task's facet classification through this existing tool
      // (no bespoke facet tool). A COMPLETE verdict REPLACES the stored ballot and
      // re-surfaces the governing standards; omit to leave facets unchanged.
      facetBallot: z
        .object({
          verdict: z.record(z.string(), z.boolean()).describe("Complete map: facet slug → true/false."),
          none: z.boolean().describe("true = this work governs no facet (every verdict false)."),
        })
        .optional()
        .describe(
          "OPTIONAL. Re-cast this task's facet classification: a COMPLETE verdict over the Memex's facet vocabulary (a true/false for EVERY facet, or none:true) that REPLACES the stored ballot and re-surfaces the governing standards. Omit to leave facets unchanged. Call the `facets` tool (verb:'list') first to read the vocabulary.",
        ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      const status = input.status as string | undefined;
      const title = input.title as string | undefined;
      const description = input.description as string | undefined;
      const acceptanceCriteria = input.acceptanceCriteria as
        | Array<{ description: string; done: boolean }>
        | undefined;
      const sectionRef = input.sectionRef as string | null | undefined;
      const addBRef = input.addBlockerRef as string | undefined;
      const rmBRef = input.removeBlockerRef as string | undefined;

      const resolved = await resolveRefArg(ctx, ref);
      if (resolved.entity.kind !== "task") {
        throw new ValidationError(
          `update_task expects a task ref; got ${resolved.entity.kind}.`,
        );
      }
      const { memexId, doc, slugs, entity } = resolved;
      const taskUuid = entity.row.id;
      // spec-579 dec-3 — validate servesAcs BEFORE any write (std-53).
      const servesAcRefs = input.servesAcs as string[] | undefined;
      const servesAcIds =
        servesAcRefs !== undefined
          ? await resolveServedAcIds(memexId, doc.id, buildDocRef(slugs, doc), servesAcRefs)
          : undefined;

      // Resolve a blocker ref → service-layer handle string. The blocker must
      // live in the same parent doc as the task; the service rejects cross-doc
      // blockers via its `getDecision/getTask(docId)` lookup, but we double-
      // check here so the error surfaces at the boundary.
      const resolveBlockerRef = async (
        blockerRef: string,
        argName: string,
      ): Promise<string> => {
        const br = await resolveRefArg(ctx, blockerRef, argName);
        if (br.doc.id !== doc.id) {
          throw new ValidationError(
            `${argName} must point to an entity in the same parent doc.`,
          );
        }
        if (br.entity.kind === "decision") {
          return `D-${br.entity.row.seq}`;
        }
        if (br.entity.kind === "task") {
          return `T-${br.entity.row.seq}`;
        }
        throw new ValidationError(
          `${argName} must resolve to a decision or task; got ${br.entity.kind}.`,
        );
      };

      const messages: string[] = [];
      // dec-10: the routed-standards footer re-surfaced when a task goes in_progress,
      // and again (retrospective-audit framing) when it completes. Mutually exclusive —
      // `status` is a single value — so at most one is non-empty per call.
      let inProgressReadout = "";
      let completedReadout = "";
      // spec-445 dec-1 — the facet-edit readout, re-surfaced when the ballot is re-cast.
      let facetEditReadout = "";
      // spec-560 dec-5 — VALIDATE BEFORE THE WRITE. This used to sit below the field
      // update, so `update_task({title, facetBallot: <invalid>})` committed the title
      // and THEN threw: the caller was told the call failed over an edit that landed.
      // The fix is the ordering, never a guard — wrapping validation would make an
      // invalid ballot silently accepted, which is spec-499's contract inverted.
      // `add_clause` (sections.ts) already had this right and said so; its sibling
      // `edit_clause` did not, and neither did this.
      const editBallot =
        input.facetBallot !== undefined ? parseBallotArg(input.facetBallot) : undefined;
      const editVocab =
        editBallot !== undefined
          // spec-565 dec-1: guarded on the ballot being present, so the absent-ballot
          // diagnosis is unreachable here and `declaredOptionals` would be a value this
          // site could never use. Validate-only entry point.
          ? await validateBallotForMemex(memexId, editBallot)
          : undefined;
      if (
        title !== undefined ||
        description !== undefined ||
        acceptanceCriteria !== undefined ||
        sectionRef !== undefined ||
        servesAcIds !== undefined
      ) {
        const updated = await updateTask(memexId, taskUuid, {
          title,
          description,
          acceptanceCriteria,
          sectionRef,
          servesAcIds,
        }, reqCtx(ctx));
        const taskRef = buildChildRef(slugs, doc, { type: "tasks", seq: updated.seq });
        const echoed =
          servesAcIds !== undefined
            ? await afterCommit("update_task served-ACs echo", () => servedAcHandles(taskUuid))
            : undefined;
        const servesSuffix = echoed?.ok ? ` Task ${servesLine(echoed.value)}.` : "";
        messages.push(`Task ref: ${taskRef} fields updated.${servesSuffix}`);
      }
      // spec-445 dec-1 — edit the task's facet classification through this existing tool:
      // a COMPLETE verdict REPLACES the stored ballot (task_facet_ballots upserts one per
      // task) and re-surfaces the governing standards — the same validate+store+route path
      // create_task takes. Omitted → facets unchanged; a vocab-less Memex is a no-op.
      if (editBallot !== undefined) {
        const ballot = editBallot;
        const vocab = editVocab ?? [];
        if (vocab.length > 0) {
          const fresh = await getTask(memexId, taskUuid);
          const taskRef = buildChildRef(slugs, doc, { type: "tasks", seq: fresh.seq });
          facetEditReadout = await storeRouteAndReadout({
            memexId,
            specDocId: doc.id,
            noun: "task",
            rowId: taskUuid,
            ownerRef: taskRef,
            queryText: `${fresh.title}\n${fresh.description}`,
            ballot,
            vocab,
            ctx: reqCtx(ctx),
            // spec-560 dec-3: declared, never defaulted (std-50).
            writeKind: "recast",
          });
          messages.push(`Task ref: ${taskRef} facets updated.`);
        }
      }
      if (status !== undefined) {
        const updated = await updateTaskStatus(memexId, taskUuid, status, reqCtx(ctx));
        // dec-10: at the moment execution begins, re-surface the governing standards —
        // re-derived from the task's STORED ballot over the CURRENT standards corpus
        // (no new ballot). Often a fresh session picks the task up here with none of the
        // creation context. Advisory + non-blocking: a routing failure never fails the
        // update, and a task with no ballot surfaces nothing.
        if (status === "in_progress") {
          try {
            const facetKeys = await taskBallotTrueFacets(taskUuid);
            if (facetKeys.length > 0) {
              const fresh = await getTask(memexId, taskUuid);
              const inProgRef = buildChildRef(slugs, doc, { type: "tasks", seq: fresh.seq });
              inProgressReadout = await routeAndReadout({
                memexId,
                ownerRef: inProgRef,
                noun: "task",
                queryText: `${fresh.title}\n${fresh.description}`,
                facetKeys,
                occasion: "in_progress",
              });
            }
          } catch {
            // advisory — never fail update_task on a routing hiccup.
          }
        }
        let unblockedHint = "";
        // Per dec-1: when completing a task unblocks dependents, name them so
        // the agent skips the follow-up `list_tasks(readyOnly:true)` call. This
        // is RESULT-REPORTING (a fact about what the call did), so it stays in
        // the handler. The "leave a progress comment" STEER is guidance, owned by
        // composeGuidanceEnvelope — we signal the event, not the words.
        if (status === "complete") {
          // spec-560 dec-2: the completion is already committed. This read only
          // enriches the sentence, so it must not be able to report the completion as
          // failed — worst case the agent runs list_tasks(readyOnly) itself, which is
          // exactly the call this hint exists to save.
          const unblocked = await afterCommit("update_task unblocked-dependents", () =>
            findNewlyUnblockedDependents(memexId, taskUuid),
          );
          if (unblocked.ok && unblocked.value.length > 0) {
            unblockedHint = ` Unblocked dependents: ${unblocked.value
              .map((u) => `t-${u.seq}`)
              .join(", ")}.`;
          }
          if (ctx.footerSlot) {
            // spec-219 comb-through: park the build-completion picture so the
            // footer can push toward verify the moment the last task is done
            // (the build->verify analogue of create_ac's build-push).
            // spec-560 dec-2: deferred — the read runs behind afterCommit in the seat.
            ctx.footerSlot.compute = async () => {
              const open = (await listTasks(memexId, doc.id)).filter(
                (t) => t.status !== "complete",
              ).length;
              return { kind: "task_completed", allComplete: open === 0, remaining: open };
            };
          }
          // The retrospective-audit nag (mechanism 1): re-surface the governing
          // standards at the last checkpoint before the work ships, framed as
          // "re-read your diff against these and fix drift now". Same routing as
          // in_progress — the task's STORED ballot over the CURRENT corpus, no new
          // ballot — only the occasion (and thus the preamble) differs. Advisory +
          // non-blocking: a routing failure never fails the completion.
          // KNOWN-WASTEFUL / cache-later: create → in_progress → complete each
          // re-derive the same sections (same ballot, same-ish query). A routing
          // cache is the intended fix; deliberately deferred to ship the mechanism.
          try {
            const facetKeys = await taskBallotTrueFacets(taskUuid);
            if (facetKeys.length > 0) {
              const fresh = await getTask(memexId, taskUuid);
              const doneRef = buildChildRef(slugs, doc, { type: "tasks", seq: fresh.seq });
              completedReadout = await routeAndReadout({
                memexId,
                ownerRef: doneRef,
                noun: "task",
                queryText: `${fresh.title}\n${fresh.description}`,
                facetKeys,
                occasion: "completed",
              });
            }
          } catch {
            // advisory — never fail update_task on a routing hiccup.
          }
        }
        const taskRef = buildChildRef(slugs, doc, { type: "tasks", seq: updated.seq });
        messages.push(
          `Task ref: ${taskRef} status → "${updated.status}".${unblockedHint}`,
        );
      }
      if (addBRef !== undefined) {
        const handle = await resolveBlockerRef(addBRef, "addBlockerRef");
        await addBlocker(memexId, taskUuid, handle);
        const fresh = await getTask(memexId, taskUuid);
        const taskRef = buildChildRef(slugs, doc, { type: "tasks", seq: fresh.seq });
        messages.push(
          `Blocker ${handle} added to ref: ${taskRef} ${formatTaskReadyMarker(fresh)}.`,
        );
      }
      if (rmBRef !== undefined) {
        const handle = await resolveBlockerRef(rmBRef, "removeBlockerRef");
        await removeBlocker(memexId, taskUuid, handle);
        const fresh = await getTask(memexId, taskUuid);
        const taskRef = buildChildRef(slugs, doc, { type: "tasks", seq: fresh.seq });
        messages.push(
          `Blocker ${handle} removed from ref: ${taskRef} ${formatTaskReadyMarker(fresh)}.`,
        );
      }

      if (ctx.verbose) {
        const fresh = await getTask(memexId, taskUuid);
        const state = await fullDocState(memexId, fresh.docId);
        const url = await ctx.workspaceUrl(memexId);
        // spec-219 Phase 2 (sole-author): the completion steer is already
        // signalled above (kind:'task_completed'); composeGuidanceEnvelope owns
        // the prose for terse AND verbose. Nothing to park here.
        return (await formatState(url, state, ctx)) + inProgressReadout + completedReadout + facetEditReadout;
      }

      if (messages.length === 0) {
        return "No-op: pass at least one of status, title, description, acceptanceCriteria, sectionRef, servesAcs, facetBallot, addBlockerRef, removeBlockerRef.";
      }
      return messages.join(" ") + inProgressReadout + completedReadout + facetEditReadout;
    },
  },
  {
    name: "delete_task",
    annotations: { title: "Delete task", readOnlyHint: false, destructiveHint: true },
    description: "Delete a task. Also removes its blockers and dependencies.",
    schema: {
      ref: z
        .string()
        .describe(
          "Canonical ref to the task, e.g. `mindset/main/specs/spec-N/tasks/t-N`.",
        ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      const resolved = await resolveRefArg(ctx, ref);
      if (resolved.entity.kind !== "task") {
        throw new ValidationError(
          `delete_task expects a task ref; got ${resolved.entity.kind}.`,
        );
      }
      const { memexId, doc, slugs, entity } = resolved;
      const deleted = await deleteTask(memexId, entity.row.id);
      if (ctx.verbose) {
        const state = await fullDocState(memexId, deleted.docId);
        const url = await ctx.workspaceUrl(memexId);
        return await formatState(url, state, ctx);
      }
      const taskRef = buildChildRef(slugs, doc, { type: "tasks", seq: deleted.seq });
      return `Task ref: ${taskRef} "${deleted.title}" deleted.`;
    },
  },

  // ── Comment CRUD ─────────────────────────────────────────
];

/**
 * spec-565 ac-4 — create_task's CONTENT-bearing optionals, derived from the schema the tool
 * actually publishes rather than hand-listed beside it. Add an optional to the schema
 * above and the ballot refusal names it automatically; a literal would have gone stale
 * silently and left the message describing a contract that no longer exists.
 *
 * Declared after `tasksTools` on purpose: it reads that array's live schema object.
 * Initialised at module load, consumed inside the handler at call time, so the
 * ordering is sound. `contentOptionalsOf` owns the `verbose` exclusion (tool-contract).
 */
const CREATE_TASK_OPTIONALS: readonly string[] = contentOptionalsOf(
  tasksTools.find((s) => s.name === "create_task")!.schema,
);
