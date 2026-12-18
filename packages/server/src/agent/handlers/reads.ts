// spec-511 t-15 (dec-11): `get(ref, view)` — one read for every ref, folded from
// get_ac, get_issue, get_test_matrix, export_doc, get_prompt and get_spec_roles
// (now retired aliases). Each (view, ref kind) pair delegates to the read it
// replaced, unchanged, so a view answers exactly as its old tool did; content on a
// document, section, decision or task ref is get_doc's own handler (ac-19, ac-26).
// The pair is checked against GET_VIEWS from the ref's SHAPE, before any lookup.
// get_doc, list_docs and search_memex stay named tools (s-1's hybrid).
//
// spec-511 t-15 (dec-12): `list(of)` — the rows a Spec or a Memex holds, folded from
// list_tasks, list_acs, list_issues, list_comments and list_skills (retired
// aliases). Each `of` delegates to the list it replaced, unchanged. list_memexes
// stays a named orient tool beside list_docs.
//
// spec-590 t-12 (S14): milestones are reads on these two tools, not a tool of their
// own (std-54): list(of: "milestones"), get on `…/milestones/ms-N` (its content and,
// with view "history", its paged history) and get on `…/milestones/ms-N/acs/ac-N`.
// The views live in milestone-reads.ts.
//
// spec-591 t-7 (dec-10): list(of: "milestones") takes an optional `stage`, one of the
// four keys of the shared stage list (MILESTONE_STAGES, std-50). With no stage it lists
// the milestones that are not Done and counts the Done ones; `stage: "done"` lists them,
// newest first. An argument on the existing tool, never a tool or verb (std-54).
//
// spec-592 t-6 (dec-4): `view: "burnup"` on a milestone ref — its burn-up as change points,
// pauses and each Spec's days per phase (milestone-burnup.ts) — another view on `get`, never
// a tool (std-54). It pages like `history`, so the `page` guard admits the two views.
//
// spec-598 t-7 (dec-4): `view: "prompt"` also takes a milestone ref — the page's planning
// prompt in Plan, the stage's next step otherwise (milestone-reads.ts). No tool or verb.
//
// spec-692 t-4 (dec-2; ac-8, ac-11): `view: "measures"` on a milestone ref — the Outcome's
// measured behaviours with their counts of people and events, targets, daily series, last
// event times and recent refusals, members only (services/.ee/outcomes/outcome-view.ts).
// Another view on `get`, never a tool, so the tool count stays where it is (std-54).
import { z } from "zod";
import { MILESTONE_STAGES } from "@memex/shared";
import { ValidationError } from "../../types/errors.js";
import { assertRefNotUuid } from "../../mcp/refs.js";
import { type DocType, formatRef, type ParsedRef, parseRef } from "../../services/refs.js";
import { COMMENT_TYPES } from "../../types/roles.js";
import { acsListView, testsView } from "./acs.js";
import { commentsListView } from "./comments.js";
import { docsTools, exportView, promptView } from "./docs.js";
import { issuesListView } from "./issues.js";
import { skillsListView } from "./skills.js";
import { driftListView } from "./drift-reads.js";
import { DRIFT_INBOX_KINDS } from "../../services/drift-inbox.js";
import { tasksListView } from "./tasks.js";
import {
  milestoneContentView,
  milestoneHistoryView,
  milestonePromptView,
  milestonesListView,
} from "./milestone-reads.js";
import { milestoneBurnupView } from "./milestone-burnup.js";
import { outcomeMeasuresView } from "../../services/.ee/outcomes/outcome-view.js";
import { ITEM_CONTENT_VIEWS, kindOf, type RefKind } from "./item-content-views.js";
import { MEMEX_DESC, type ReadView, type ToolSpec, VERBOSE_FIELD } from "./tool-contract.js";

const VIEWS = ["content", "tests", "export", "prompt", "history", "burnup", "measures"] as const;
type View = (typeof VIEWS)[number];
/** The views that read a page at a time; `page` on any other view is refused. */
const PAGED_VIEWS: readonly View[] = ["history", "burnup"];

const getDoc: ReadView = (() => {
  const spec = docsTools.find((t) => t.name === "get_doc");
  if (!spec) throw new Error("get_doc is missing from docsTools");
  return spec;
})();

// spec-590: a milestone exports like any document; its content and history are its own.
const DOC_KINDS: readonly DocType[] = ["specs", "docs", "standards", "execution-plans", "milestones"];
const GET_DOC_KINDS: readonly DocType[] = ["specs", "docs", "standards", "execution-plans"];

/** The read each (view, ref kind) pair delegates to. A pair absent here is refused. */
const GET_VIEWS: Readonly<Record<View, Partial<Record<RefKind, ReadView>>>> = {
  content: {
    ...Object.fromEntries(GET_DOC_KINDS.map((kind) => [kind, getDoc])),
    milestones: milestoneContentView,
    sections: getDoc,
    decisions: getDoc,
    tasks: getDoc,
    // spec-625: AC, Issue, comment and milestone-AC refs — the table get_doc reads too.
    ...ITEM_CONTENT_VIEWS,
  },
  tests: { acs: testsView },
  export: Object.fromEntries(DOC_KINDS.map((kind) => [kind, exportView])),
  prompt: { specs: promptView, milestones: milestonePromptView },
  history: { milestones: milestoneHistoryView },
  burnup: { milestones: milestoneBurnupView },
  measures: { milestones: outcomeMeasuresView },
};

/** How a refusal names each ref kind, article included. */
const KIND_LABEL: Readonly<Record<RefKind, string>> = {
  specs: "a Spec",
  docs: "a document",
  standards: "a Standard",
  "execution-plans": "an execution plan",
  milestones: "a milestone",
  "milestone-acs": "a milestone AC",
  sections: "a section",
  decisions: "a decision",
  tasks: "a task",
  comments: "a comment",
  acs: "an AC",
  issues: "an Issue",
  assets: "an asset",
  clauses: "a clause",
};

function viewsFor(kind: RefKind): View[] {
  return VIEWS.filter((view) => GET_VIEWS[view][kind] !== undefined);
}

/** spec-598 dec-7: the views `get` takes on a milestone ref, read from the table
 *  itself, so the generated milestones topic names exactly what is served. */
export function milestoneGetViews(): readonly string[] {
  return viewsFor("milestones");
}

function parsedRefOf(ref: string): ParsedRef {
  assertRefNotUuid(ref); // std-10: the UUID refusal every ref-taking read gives
  const parsed = parseRef(ref);
  if (!parsed.ok) throw new ValidationError(`Invalid ref "${ref}": ${parsed.reason}`);
  return parsed.ref;
}

function refKindOf(ref: string): RefKind {
  return kindOf(parsedRefOf(ref));
}

const LIST_OFS = ["tasks", "acs", "issues", "comments", "skills", "milestones", "drift"] as const;
type ListOf = (typeof LIST_OFS)[number];

const LIST_VIEWS: Readonly<Record<ListOf, ReadView>> = {
  tasks: tasksListView,
  acs: acsListView,
  issues: issuesListView,
  comments: commentsListView,
  skills: skillsListView,
  milestones: milestonesListView,
  drift: driftListView,
};

/** The arguments each `of` reads. Another `of`'s argument is refused, not dropped. */
const LIST_ARGS: Readonly<Record<ListOf, readonly string[]>> = {
  tasks: ["ref", "readyOnly"],
  acs: ["ref", "kind", "status"],
  issues: ["ref", "type", "status"],
  comments: ["ref", "types", "mode"],
  skills: ["memex", "all_memexes"],
  milestones: ["memex", "stage", "archived"],
  drift: ["memex", "doc", "kind", "assignee", "cursor", "limit"],
};

/** The ofs that list a Memex's rows, not a document's: they take `memex`, never a ref. */
const MEMEX_OFS: ReadonlySet<ListOf> = new Set<ListOf>(["skills", "milestones", "drift"]);

/** Each filter's vocabulary, per `of` (`status` has two). The schema declares these
 *  arguments as plain strings and the vocabulary is checked here, because the MCP SDK
 *  validates the zod shape BEFORE the handler: as enums, a value valid for no `of`
 *  ("done" on tasks) was refused by the SDK listing the AC and Issue statuses, and
 *  never reached the refusal naming the `of` that owns the filter. */
const LIST_VALUES: Readonly<Record<string, { label: string; of: Partial<Record<ListOf, readonly string[]>> }>> = {
  kind: { label: "Kinds", of: { acs: ["scope", "implementation"], drift: DRIFT_INBOX_KINDS } },
  status: {
    label: "Statuses",
    of: { acs: ["proposed", "active", "rejected", "superseded"], issues: ["open", "converted", "resolved", "wont_fix"] },
  },
  type: { label: "Types", of: { issues: ["bug", "todo"] } },
  mode: { label: "Modes", of: { comments: ["default", "review", "task_notes"] } },
  types: { label: "Types", of: { comments: COMMENT_TYPES } },
  stage: { label: "Stages", of: { milestones: MILESTONE_STAGES.map((s) => s.key) } },
};

/** The child refs that list their parent document's rows (dec-12). */
const PARENT_LISTED: ReadonlySet<RefKind> = new Set<RefKind>(["sections", "decisions", "tasks"]);
const PARENT_LISTED_OFS: ReadonlySet<ListOf> = new Set<ListOf>(["tasks", "acs", "issues"]);

/** `memex` on an `of` that takes a ref is ignored, as the old tools ignored it: the
 *  ref already names the Memex, and prod carried it on 27 succeeding calls in 30 days
 *  (spec511-list-forbids, 2026-10-13). A filter another `of` owns is still refused,
 *  because dropping it returned the whole list to an agent that believed it filtered. */
const IGNORED_WITH_REF: ReadonlySet<string> = new Set(["memex"]);

function ofTaking(key: string): ListOf[] {
  return LIST_OFS.filter((of) => LIST_ARGS[of].includes(key));
}

/** Refuses what `of` cannot take, before any lookup: another `of`'s argument, a
 *  missing ref, a filter value outside the `of`'s vocabulary. */
function assertListArgs(of: ListOf, input: Record<string, unknown>): void {
  for (const key of Object.keys(LIST_SCHEMA)) {
    if (key === "of" || key === "verbose" || input[key] === undefined) continue;
    if (LIST_ARGS[of].includes("ref") && IGNORED_WITH_REF.has(key)) continue;
    if (!LIST_ARGS[of].includes(key)) {
      throw new ValidationError(
        `\`list(of: "${of}")\` does not take \`${key}\`; it belongs to of: ${ofTaking(key).join(" | ")}.`,
      );
    }
  }
  if (LIST_ARGS[of].includes("ref") && typeof input.ref !== "string") {
    throw new ValidationError(`\`list(of: "${of}")\` needs \`ref\`.`);
  }
  for (const [key, { label, of: vocabularies }] of Object.entries(LIST_VALUES)) {
    const vocabulary = vocabularies[of];
    if (!vocabulary || input[key] === undefined) continue;
    const values = key === "types" ? (input.types as unknown[]) : [input[key]];
    const bad = values.find((value) => !vocabulary.includes(value as string));
    if (bad === undefined) continue;
    const name = key === "types" ? "type" : key;
    const where = key === "types" ? " in `types`" : "";
    throw new ValidationError(
      `\`list(of: "${of}")\` has no ${name} "${String(bad)}"${where}. ${label}: ${vocabulary.join(", ")}.`,
    );
  }
}

const LIST_SCHEMA = {
  of: z.enum(LIST_OFS).describe("tasks | acs | issues | comments | skills | milestones | drift."),
  ref: z
    .string()
    .optional()
    .describe(
      "Canonical ref, NOT a UUID. tasks / acs / issues: the Spec (or doc), e.g. `<ns>/<mx>/specs/spec-N`; a section, decision or task ref lists its parent document. comments: a doc, section, decision or task ref. Not used by skills, milestones or drift.",
    ),
  readyOnly: z
    .boolean()
    .optional()
    .describe("tasks: only not_started tasks with no open blockers."),
  kind: z
    .string()
    .optional()
    .describe(`acs: filter by AC flavour — scope | implementation. drift: one kind of item — ${DRIFT_INBOX_KINDS.join(" | ")}.`),
  status: z
    .string()
    .optional()
    .describe("acs: proposed | active | rejected | superseded. issues: open | converted | resolved | wont_fix."),
  type: z.string().optional().describe("issues: filter by Issue type — bug | todo."),
  types: z
    .array(z.string())
    .optional()
    .describe(`comments: comment-type filter, e.g. ['question'] or ['drift', 'plan_revision']. One of: ${COMMENT_TYPES.join(", ")}.`),
  mode: z
    .string()
    .optional()
    .describe("comments: default | review | task_notes. 'review' is doc-scoped review output (excludes agent `progress` notes); 'task_notes' is a task's agent notes."),
  memex: z.string().optional().describe(`skills, milestones, drift: ${MEMEX_DESC} Ignored by the ofs that take a ref.`),
  all_memexes: z
    .boolean()
    .optional()
    .describe("skills: true lists your Skills across EVERY Memex you can access, grouped by Memex — the way to locate a skill named without a Memex. Ignores `memex`. On a name in more than one Memex, ASK which to use."),
  stage: z
    .string()
    .optional()
    .describe(
      `milestones: only the milestones in this stage — ${MILESTONE_STAGES.map((s) => s.key).join(" | ")}. Without it, every milestone not Done, in priority order, then a count of the Done ones; "done" lists those, newest first.`,
    ),
  archived: z
    .boolean()
    .optional()
    .describe(
      "milestones: true lists only the archived milestones, newest first, each with who archived it, when and why; without it they are left out. Not with stage.",
    ),
  doc: z
    .string()
    .optional()
    .describe(
      "drift: narrow to one document by its handle or its canonical ref: a Standard (`std-N`), or a Spec (`spec-N`), which also brings in the proposals that Spec filed on other Specs' criteria. An unknown handle is an empty page; a ref to another Memex is refused.",
    ),
  assignee: z
    .array(z.string())
    .optional()
    .describe(
      "drift: only the items assigned to any of these people: 'me', a member's email or user id, or 'none' for unassigned items. ['me'] answers \"which of the open items are mine\".",
    ),
  cursor: z
    .string()
    .optional()
    .describe("drift: continue from the `cursor` the previous page's last line gave. Omit for the first page, which states the total."),
  limit: z
    .number()
    .int()
    .optional()
    .describe("drift: rows per page, default 50, clamped to 1..200."),
  verbose: VERBOSE_FIELD,
};

export const readsTools: ToolSpec[] = [
  {
    name: "get",
    annotations: { title: "Get", readOnlyHint: true, destructiveHint: false },
    description:
      "Read anything by canonical ref; `view` chooses what comes back.\n" +
      "  - **content** (default): a document ref returns the whole document; a section, decision or task ref returns that child in full (exactly what `get_doc` returns); an AC or Issue ref returns that AC or Issue; a comment ref returns that comment in full and the ref of what it is on.\n" +
      "  - **tests** (AC ref): the per-test_identifier digest — latest status, emission count, PINNING/retired flags. It shows which identifier holds an AC red before an orphan is retired.\n" +
      "  - **export** (document ref): the document as lossless markdown with every comment thread expanded inline at its anchor, for pasting into an external LLM or editor.\n" +
      "  - **prompt** (Spec or milestone ref): the full procedure behind the web UI's copy-prompt buttons, which copy only a one-line request — a Spec's procedure for its current phase (typically read after orienting, right after a phase transition, or when a pasted line names the Spec), or, in Plan only, a milestone's procedure for planning its Specs; then any instructions the Org added to that page's buttons.\n" +
      "  - **history** (milestone ref): the milestone's history, newest first, a page at a time (`page`, from 1). A milestone ref's content carries only the latest 10 events.\n" +
      "  - **burnup** (started milestone ref): how the milestone got where it is: scope, Reached Verify and Done over time as change points with the Specs and reasons behind them, its pauses, and each Spec's days in each phase; a page at a time (`page`, from 1). The only read of Spec phase changes.\n" +
      "  - **measures** (milestone ref): for members, each measured behaviour's people and events in its window, target, counts by day, last event and recent refusals.\n" +
      "A view that does not apply to the ref is refused, naming the views that do.",
    schema: {
      ref: z
        .string()
        .describe(
          "Canonical ref, e.g. `<ns>/<mx>/specs/spec-N`, `…/specs/spec-N/decisions/dec-M`, `…/acs/ac-M`, `…/issues/issue-M`, `…/comments/c-M`. NOT a UUID.",
        ),
      view: z
        .enum(VIEWS)
        .optional()
        .describe("content (default) | tests | export | prompt | history | burnup | measures."),
      page: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("history, burnup: the page to read, from 1. Only the history and burnup views take it."),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const view = (input.view ?? "content") as View;
      if (!(VIEWS as readonly string[]).includes(view)) {
        throw new ValidationError(`\`get\` has no view "${String(view)}". Views: ${VIEWS.join(", ")}.`);
      }
      if (input.page !== undefined && !PAGED_VIEWS.includes(view)) {
        throw new ValidationError(`\`get(view: "${view}")\` does not take \`page\`; only the history and burnup views page.`);
      }
      const kind = refKindOf(input.ref as string);
      const read = GET_VIEWS[view][kind];
      if (!read) {
        const valid = viewsFor(kind);
        throw new ValidationError(
          `\`get(view: "${view}")\` does not apply to ${KIND_LABEL[kind]} ref. ` +
            (valid.length > 0
              ? `For ${KIND_LABEL[kind]} ref, the views are: ${valid.join(", ")}.`
              : `No view reads ${KIND_LABEL[kind]} ref; read its parent document with get({ ref }).`),
        );
      }
      // Delegating to get_doc's handler, the response is get_doc's — the envelope
      // gives it get_doc's orient overview, and nothing else (ac-18, ac-26).
      if (read === getDoc) ctx.readAs = "get_doc";
      return read.handler({ ref: input.ref, verbose: input.verbose, page: input.page }, ctx);
    },
  },
  {
    name: "list",
    annotations: { title: "List", readOnlyHint: true, destructiveHint: false },
    description:
      "List rows; `of` chooses which.\n" +
      "  - **tasks** (Spec or doc ref): the tasks; `readyOnly: true` returns only unblocked, not_started tasks.\n" +
      "  - **acs** (Spec ref): the acceptance criteria, filtered by `kind` or `status`, each with its verification state from `test_events` (verified / failing / stale / untested); the header shows coverage % and verification %.\n" +
      "  - **issues** (Spec ref): the Issues, filtered by `type` or `status`, by `issue-N`.\n" +
      "  - **comments**: by target (a section, decision or task ref) or by document (a doc ref); `types` filters, `mode: 'review'` (doc ref) excludes agent progress notes, `mode: 'task_notes'` (task ref) returns a task's agent notes.\n" +
      "  - **skills**: the active Skills of `memex`, metadata only (get_skill reads one); `all_memexes: true` searches every Memex you can access.\n" +
      "  - **milestones**: the milestones of `memex` that are not Done, in priority order, with stage, Specs done, target and status, then how many are Done; `stage` lists one stage only, and `stage: 'done'` the Done ones, newest first; `archived: true` the archived ones. Read one with get on its ref.\n" +
      "  - **drift**: the open Drift Inbox of `memex`, newest first, a page at a time (`cursor`, `limit`); the first page states the total. Each row is a drift observation, a rule-change proposal or a criterion-rewrite proposal, with the comment ref the deciding verb takes and what would change. `doc` narrows to one Standard or Spec, `kind` to one kind, `assignee` to the items assigned to the listed people ('me', an email, a user id, or 'none'); the first page also says how many items are yours.\n" +
      "For tasks, acs and issues, a section, decision or task ref lists its parent document's rows. An argument another `of` takes is refused; `memex` is ignored when a ref names the Memex.",
    schema: LIST_SCHEMA,
    async handler(input, ctx) {
      const of = input.of as ListOf;
      if (!(LIST_OFS as readonly string[]).includes(of)) {
        throw new ValidationError(`\`list\` has no of "${String(of)}". Of: ${LIST_OFS.join(", ")}.`);
      }
      assertListArgs(of, input);
      const args = Object.fromEntries(
        [...LIST_ARGS[of], "verbose"].filter((key) => input[key] !== undefined).map((key) => [key, input[key]]),
      );
      if (MEMEX_OFS.has(of)) return LIST_VIEWS[of].handler(args, ctx);

      const parsed = parsedRefOf(input.ref as string);
      const kind: RefKind = kindOf(parsed);
      if (of === "comments" && (kind === "acs" || kind === "milestone-acs" || kind === "issues")) {
        // dec-10 (ac-27): a comment targets a section, decision or task, never an AC
        // or an Issue — refused from the shape, before any lookup.
        const parent = formatRef({ ...parsed, child: undefined });
        throw new ValidationError(
          `\`list(of: "comments")\` does not take ${KIND_LABEL[kind]} ref: comments target a document, section, decision or task. ` +
            `List the Spec's comments with list({ of: "comments", ref: "${parent}" }).`,
        );
      }
      if (PARENT_LISTED_OFS.has(of) && PARENT_LISTED.has(kind)) {
        // dec-12 (ac-30): a sub-ref lists its parent document's rows, saying so.
        const parent = formatRef({ ...parsed, child: undefined });
        const rows = await LIST_VIEWS[of].handler({ ...args, ref: parent }, ctx);
        return `Listing the ${of} of ${parent} — the ref you passed names ${KIND_LABEL[kind]} in it.\n\n${rows}`;
      }
      return LIST_VIEWS[of].handler(args, ctx);
    },
  },
];
