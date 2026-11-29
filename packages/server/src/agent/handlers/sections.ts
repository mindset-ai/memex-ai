// spec-366 (sol-1): per-domain tool handlers extracted from agent/tool-specs.ts.
// Each module owns one domain's ToolSpec entries (schema + handler);
// agent/tool-specs.ts composes them into the single `toolSpecs` catalogue.
// Infra (ToolCtx, helpers, guidance envelope) lives in ./shared.js (std-12).

import { MILESTONE_OWN_SECTION_TYPE, MILESTONE_SUGGESTED_SECTIONS } from "@memex/shared";
import { afterCommit } from "../../services/after-commit.js";
import {
  z,
} from "zod";
import {
  buildChildRef,
} from "../../mcp/refs.js";
import {
  addSection,
  updateSection,
  retitleSection,
  deleteSection,
  restoreSection,
  resolveSectionWriteMode,
} from "../../services/sections.js";
import {
  appendQaReport,
} from "../../services/qa-reports.js";
import { applyLiteralEdit } from "../../services/section-edit.js";
import { addMilestoneSection } from "../../services/milestones/index.js";
import {
  addSectionWithClauses,
  createClause,
  updateClause,
  deleteClause,
  restoreClause,
} from "../../services/clauses.js";
// spec-423 dec-9 — authoring-time clause classification. Validation lives in the
// NO-LLM facet-vocab.ts and is imported FROM there (never facet-classifier.ts — the
// facet-classifier-no-request-path regression guard).
import { validateClauseFacets, persistClauseFacets } from "../../services/facet-vocab.js";
import {
  validateTestabilityVerdict,
  persistClauseTestability,
  TESTABILITY_ARCHETYPES,
} from "../../services/testability.js";
import {
  ValidationError,
} from "../../types/errors.js";
import {
  formatState,
  fullDocState,
} from "./doc-state.js";
import {
  VERBOSE_FIELD,
  isDocLikeKind,
  reqCtx,
  resolveRefArg,
  type ToolCtx,
  type ToolSpec,
} from "./tool-contract.js";

// spec-560 dec-3/dec-5 — what clause add / edit say back when a dependent write
// fails after the clause itself committed. Same three properties as the facet-ballot
// warning: the outcome first and plainly, an explicit NEGATIVE retry instruction, and
// the repair named as a call the agent can make. Lives beside its handler for the same
// reason formatRoutedStandards does — this is the tool's own result text, not guidance.
function facetPersistWarning(
  slugs: { namespace: string; memex: string },
  doc: { handle: string },
  seq: number,
  what: "facets" | "testability",
): string {
  const ref = buildChildRef(slugs, doc as never, { type: "clauses", seq });
  return ` \u26a0\ufe0f The ${what} for cl-${seq} could not be recorded (the standards database was briefly unavailable). The clause itself is saved \u2014 do not add it again. Re-apply with \`clause({verb: "edit", ref: "${ref}", body: <its current text>, ${what}: \u2026})\`.`;
}

type SectionVerb = (input: Record<string, unknown>, ctx: ToolCtx) => Promise<string>;

const addVerb: SectionVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const sectionType = input.sectionType as string;
  const content = input.content as string | undefined;
  const clauses = input.clauses as string[] | undefined;
  const clauseFacets = input.clauseFacets as string[][] | undefined;
  const title = input.title as string | undefined;
  const description = input.description as string | undefined;

  const resolved = await resolveRefArg(ctx, ref);
  if (!isDocLikeKind(resolved.entity.kind)) {
    throw new ValidationError(
      `section(verb: "add") expects a doc-level ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs } = resolved;

  // spec-161 doc-type gate: standards take clauses[], everything else takes content.
  const hasContent = typeof content === "string" && content.trim().length > 0;
  const hasClauses =
    Array.isArray(clauses) && clauses.some((c) => typeof c === "string" && c.trim().length > 0);
  const mode = resolveSectionWriteMode({
    isStandard: doc.docType === "standard",
    hasContent,
    hasClauses,
  });

  if (mode === "clauses") {
    // Born clause-first. spec-514 dec-1: ONE service call owns the ordering
    // (validate the whole batch → create the section → author its clauses). This
    // handler used to sequence the two primitives itself, which validated the facet
    // ballot AFTER the section row was committed — a rejected ballot then left an
    // orphaned empty section and the natural retry collided on the section type.
    const { section: sectionMut, clauses: clauseMut } = await addSectionWithClauses(
      memexId,
      doc.id,
      sectionType,
      clauses!.map((body, i) => ({ body, facets: clauseFacets?.[i] })),
      title,
      description,
      reqCtx(ctx),
    );
    if (ctx.verbose) {
      const state = await fullDocState(memexId, doc.id);
      const url = await ctx.workspaceUrl(memexId);
      return await formatState(url, state, ctx);
    }
    const sectionRef = buildChildRef(slugs, doc, { type: "sections", seq: sectionMut.seq });
    const clauseRefs = clauseMut.map((c) => `cl-${c.seq}`).join(", ");
    return `Added "${sectionMut.title ?? sectionType}" section (ref: ${sectionRef}) with ${clauseMut.length} clause(s): ${clauseRefs}.`;
  }

  // spec-603 t-8 (spec-598 issue-2): a milestone's need keeps the page's contract — only the
  // suggested keys and `custom`, a used suggested key refused by name, repeats numbered — so
  // it goes through the milestone module's addMilestoneSection, never a bare addSection. A
  // suggested key with no title takes the chip's own title.
  const section =
    doc.docType === "milestone"
      ? await addMilestoneSection(reqCtx(ctx), memexId, doc.handle, {
          sectionType,
          title: title ?? MILESTONE_SUGGESTED_SECTIONS.find((s) => s.sectionType === sectionType)?.title,
          content,
        })
      : await addSection(memexId, doc.id, sectionType, content!, title, description, reqCtx(ctx));
  if (ctx.verbose) {
    const state = await fullDocState(memexId, doc.id);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  const sectionRef = buildChildRef(slugs, doc, { type: "sections", seq: section.seq });
  return `Added "${section.title ?? section.sectionType}" section (ref: ${sectionRef}).`;
};

const updateVerb: SectionVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const content = input.content as string;
  const sectionType = input.sectionType as string | undefined;
  const description = input.description as string | undefined;

  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "section") {
    throw new ValidationError(
      `section(verb: "update") expects a section ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  // spec-161: standards are edited at the clause grain, not as prose blobs.
  if (doc.docType === "standard") {
    throw new ValidationError(
      'Standards are edited at the clause grain, with clause(verb: "add" | "edit" | "delete"), not section(verb: "update").',
    );
  }
  const section = await updateSection(memexId, entity.row.id, content, { sectionType, description }, reqCtx(ctx));
  if (ctx.verbose) {
    const state = await fullDocState(memexId, section.docId);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  const sectionRef = buildChildRef(slugs, doc, { type: "sections", seq: section.seq });
  return `Section updated (ref: ${sectionRef}).`;
};

// spec-503: the surgical sibling of update. Exact-match find/replace doubles as
// optimistic concurrency: if the section changed since the caller read it, oldText
// stops matching and the call fails loudly instead of clobbering the concurrent edit.
const editVerb: SectionVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const oldText = input.oldText as string;
  const newText = input.newText as string;
  const replaceAll = (input.replaceAll as boolean | undefined) ?? false;

  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "section") {
    throw new ValidationError(
      `section(verb: "edit") expects a section ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  if (doc.docType === "standard") {
    throw new ValidationError(
      'Standards are edited at the clause grain, with clause(verb: "add" | "edit" | "delete"), not section(verb: "edit").',
    );
  }
  const sectionRef = buildChildRef(slugs, doc, { type: "sections", seq: entity.row.seq });

  const result = applyLiteralEdit(entity.row.content, oldText, newText, replaceAll);
  if (result.kind === "invalid") {
    throw new ValidationError(
      result.reason === "empty-old"
        ? 'oldText must not be empty. The whole section body is replaced with section(verb: "update").'
        : "oldText and newText are identical; nothing to change.",
    );
  }
  if (result.kind === "zero") {
    throw new ValidationError(
      `oldText not found in ${sectionRef}. Matching is exact, including whitespace and markdown syntax; re-read the section with get_doc and copy the text verbatim.`,
    );
  }
  if (result.kind === "ambiguous") {
    throw new ValidationError(
      `oldText matches ${result.count} places in ${sectionRef}. Widen oldText with surrounding context until it is unique, or pass replaceAll: true to replace all ${result.count}.`,
    );
  }

  const section = await updateSection(memexId, entity.row.id, result.content, {}, reqCtx(ctx));
  if (ctx.verbose) {
    const state = await fullDocState(memexId, section.docId);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  return `Section edited: ${result.count} occurrence(s) replaced (ref: ${sectionRef}).`;
};

const retitleVerb: SectionVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const title = input.title as string;
  const sectionType = input.sectionType as string | undefined;

  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "section") {
    throw new ValidationError(
      `section(verb: "retitle") expects a section ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const section = await retitleSection(memexId, entity.row.id, title, sectionType, reqCtx(ctx));
  if (ctx.verbose) {
    const state = await fullDocState(memexId, section.docId);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  const sectionRef = buildChildRef(slugs, doc, { type: "sections", seq: section.seq });
  return `Section retitled to "${section.title}" (ref: ${sectionRef}).`;
};

// Soft delete (status → deleted), reversible through restore.
const deleteVerb: SectionVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "section") {
    throw new ValidationError(
      `section(verb: "delete") expects a section ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const section = await deleteSection(memexId, entity.row.id, reqCtx(ctx));
  if (ctx.verbose) {
    const state = await fullDocState(memexId, section.docId);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  const sectionRef = buildChildRef(slugs, doc, { type: "sections", seq: section.seq });
  return `Section deleted (ref: ${sectionRef}) "${section.title ?? section.sectionType}". Remaining sections resequenced.`;
};

// spec-511 t-12 (dec-3, c-15): the undo of delete. The section keeps its s-N and
// returns to the status it held, appended at the end of the display order.
const restoreVerb: SectionVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "section") {
    throw new ValidationError(
      `section(verb: "restore") expects a section ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const section = await restoreSection(memexId, entity.row.id, reqCtx(ctx));
  if (ctx.verbose) {
    const state = await fullDocState(memexId, section.docId);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  const sectionRef = buildChildRef(slugs, doc, { type: "sections", seq: section.seq });
  return `Section restored (ref: ${sectionRef}) "${section.title ?? section.sectionType}", appended at the end of the document.`;
};

// What each verb cannot do without, and what it refuses rather than ignores, checked
// before any lookup or write: the folded schema leaves each verb's arguments optional. An
// argument meant for another verb is refused: a `title` dropped by update, or a `content` dropped by
// edit, would let an agent report a change that never landed. `add` takes the
// DOCUMENT's ref; every other verb takes a SECTION's ref, checked by kind in its body.
const OTHER_THAN_REF = [
  "sectionType", "content", "clauses", "clauseFacets", "title", "description",
  "oldText", "newText", "replaceAll",
] as const;
const SECTION_VERBS: Readonly<
  Record<string, { run: SectionVerb; needs: readonly string[]; forbids: readonly string[] }>
> = {
  add: { run: addVerb, needs: ["ref", "sectionType"], forbids: ["oldText", "newText", "replaceAll"] },
  update: {
    run: updateVerb,
    needs: ["ref"],
    forbids: ["clauses", "clauseFacets", "title", "oldText", "newText", "replaceAll"],
  },
  edit: {
    run: editVerb,
    needs: ["ref"],
    forbids: ["sectionType", "content", "clauses", "clauseFacets", "title", "description"],
  },
  retitle: {
    run: retitleVerb,
    needs: ["ref", "title"],
    forbids: ["content", "clauses", "clauseFacets", "description", "oldText", "newText", "replaceAll"],
  },
  delete: { run: deleteVerb, needs: ["ref"], forbids: OTHER_THAN_REF },
  restore: { run: restoreVerb, needs: ["ref"], forbids: OTHER_THAN_REF },
};

/** The hint a refusal carries when the stray argument belongs to a sibling verb. */
function siblingHint(verb: string, supplied: readonly string[]): string {
  if (verb === "update" && supplied.includes("title")) {
    return ' The heading is changed with section(verb: "retitle").';
  }
  if (verb === "update" && (supplied.includes("oldText") || supplied.includes("newText"))) {
    return ' A find/replace is section(verb: "edit").';
  }
  if (verb === "edit" && supplied.includes("content")) {
    return ' The whole body is replaced with section(verb: "update").';
  }
  return "";
}

// ── clause: a Standard's clauses, by verb (spec-511 t-12) ──────────────
// add_clause, edit_clause and delete_clause fold into one tool, which also gains
// restore (dec-3, c-15). The bodies below are those tools' handlers, moved.

const TESTABILITY_SCHEMA = z.object({
  isObligation: z.boolean(),
  testable: z.boolean(),
  archetype: z.enum(TESTABILITY_ARCHETYPES).nullable().optional(),
});

type TestabilityInput = { isObligation: unknown; testable: unknown; archetype?: unknown };

/** A clause verb takes the clause's own cl-N ref; `add` takes its section's. */
async function resolveClauseRef(ctx: ToolCtx, ref: string, verb: string) {
  const resolved = await resolveRefArg(ctx, ref);
  const { entity } = resolved;
  if (entity.kind !== "clause") {
    throw new ValidationError(
      `clause(verb: "${verb}") expects a clause ref (cl-N); got ${entity.kind}.`,
    );
  }
  return { ...resolved, entity };
}

const addClauseVerb: SectionVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const body = input.body as string;
  const position = input.position as number | undefined;

  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "section") {
    throw new ValidationError(
      `clause(verb: "add") expects a standard section ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  if (doc.docType !== "standard") {
    throw new ValidationError(
      "Only standards have clauses. This document's section body is edited with section(verb: \"update\").",
    );
  }
  // Validate the facet verdict BEFORE creating the clause, so a rejected verdict
  // (re-handing the vocabulary) leaves no orphan clause (dec-9). Returns null when
  // the Memex has no vocabulary (no verdict required).
  const facetIds = await validateClauseFacets(memexId, input.facets as string[] | undefined);
  // spec-530 t-3: thread identity so the regenerated section row carries WHO +
  // HOW [per std-32]. Editing a clause IS editing the Standard's rule text.
  // spec-151 dec-6: an agent-supplied testability verdict, validated at authoring
  // time (deterministic, no server-side LLM) BEFORE the write so a malformed
  // verdict never half-classifies the clause.
  const addVerdict =
    input.testability !== undefined
      ? validateTestabilityVerdict(input.testability as TestabilityInput)
      : undefined;

  const clause = await createClause(memexId, entity.row.id, body, position, reqCtx(ctx));
  // spec-560 dec-5 — the clause is committed. These two writes depend on its FK so
  // they cannot be hoisted; they take the ballot's treatment (succeed, warn, name
  // the repair) rather than reporting a created clause as a failure. This is the
  // same two-writes-with-nothing-spanning-them shape as create_task's ballot — the
  // defect that started this Spec, still live in a second place.
  let clauseWarning = "";
  if (facetIds !== null) {
    const stored = await afterCommit("clause facets (create)", () =>
      persistClauseFacets(memexId, doc.id, clause.id, facetIds, reqCtx(ctx)),
    );
    if (!stored.ok) clauseWarning += facetPersistWarning(slugs, doc, clause.seq, "facets");
  }
  if (addVerdict !== undefined) {
    const stored = await afterCommit("clause testability (create)", () =>
      persistClauseTestability(memexId, doc.id, clause.id, addVerdict, reqCtx(ctx)),
    );
    if (!stored.ok) clauseWarning += facetPersistWarning(slugs, doc, clause.seq, "testability");
  }
  if (ctx.verbose) {
    const state = await fullDocState(memexId, doc.id);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  const clauseRef = buildChildRef(slugs, doc, { type: "clauses", seq: clause.seq });
  return `Added clause cl-${clause.seq} (ref: ${clauseRef}).` + clauseWarning;
};

const editClauseVerb: SectionVerb = async (input, ctx) => {
  const body = input.body as string;
  const { memexId, doc, slugs, entity } = await resolveClauseRef(ctx, input.ref as string, "edit");
  // spec-560 dec-5 — VALIDATE BEFORE THE WRITE, matching add above, which already
  // hoists its verdict "so a rejected verdict leaves no orphan clause (dec-9)". This
  // verb did not: it committed the body edit and then validated, so a malformed
  // verdict failed the call over a body change that had landed. Hoisted, never
  // guarded — a wrapped validation is an accepted invalid input.
  const editFacetIds =
    input.facets !== undefined
      ? await validateClauseFacets(memexId, input.facets as string[])
      : undefined;
  const editVerdict =
    input.testability !== undefined
      ? validateTestabilityVerdict(input.testability as TestabilityInput)
      : undefined;

  const clause = await updateClause(memexId, entity.row.id, body, reqCtx(ctx));
  // spec-560 dec-5 — dependent writes: the FK needs the clause row, so these cannot
  // be hoisted and take the ballot's treatment instead — succeed, warn, name the
  // repair. The body edit is saved either way.
  let clauseWarning = "";
  if (editFacetIds !== null && editFacetIds !== undefined) {
    const stored = await afterCommit("clause facets (edit)", () =>
      persistClauseFacets(memexId, doc.id, entity.row.id, editFacetIds, reqCtx(ctx)),
    );
    if (!stored.ok) clauseWarning += facetPersistWarning(slugs, doc, entity.row.seq, "facets");
  }
  if (editVerdict !== undefined) {
    const stored = await afterCommit("clause testability (edit)", () =>
      persistClauseTestability(memexId, doc.id, entity.row.id, editVerdict, reqCtx(ctx)),
    );
    if (!stored.ok)
      clauseWarning += facetPersistWarning(slugs, doc, entity.row.seq, "testability");
  }
  if (ctx.verbose) {
    const state = await fullDocState(memexId, doc.id);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  const clauseRef = buildChildRef(slugs, doc, { type: "clauses", seq: clause.seq });
  return `Clause cl-${clause.seq} updated (ref: ${clauseRef}).` + clauseWarning;
};

const deleteClauseVerb: SectionVerb = async (input, ctx) => {
  const { memexId, doc, slugs, entity } = await resolveClauseRef(ctx, input.ref as string, "delete");
  const clause = await deleteClause(memexId, entity.row.id, reqCtx(ctx));
  if (ctx.verbose) {
    const state = await fullDocState(memexId, doc.id);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  // spec-511 t-12: the ref the restore takes, as every other clause verb answers with.
  const clauseRef = buildChildRef(slugs, doc, { type: "clauses", seq: clause.seq });
  return `Clause cl-${clause.seq} deleted (ref: ${clauseRef}). clause(verb: "restore") brings it back.`;
};

// spec-511 t-12 (dec-3, c-15): the undo of delete. The clause keeps its cl-N and
// returns to its status and its place; the section content regenerates with it.
const restoreClauseVerb: SectionVerb = async (input, ctx) => {
  const { memexId, doc, slugs, entity } = await resolveClauseRef(ctx, input.ref as string, "restore");
  const clause = await restoreClause(memexId, entity.row.id, reqCtx(ctx));
  if (ctx.verbose) {
    const state = await fullDocState(memexId, doc.id);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  const clauseRef = buildChildRef(slugs, doc, { type: "clauses", seq: clause.seq });
  return `Clause cl-${clause.seq} restored (ref: ${clauseRef}), back in its place in the section.`;
};

// As for section: what each verb cannot do without, and what it refuses rather
// than ignores, checked before any lookup or write. `body` must be present on add
// and edit but may be empty, as add_clause and edit_clause accepted. `position`
// is add's alone: edit_clause never took it, so it used to be dropped in silence.
const CLAUSE_VERBS: Readonly<
  Record<string, { run: SectionVerb; needs: readonly string[]; forbids: readonly string[] }>
> = {
  add: { run: addClauseVerb, needs: ["ref"], forbids: [] },
  edit: { run: editClauseVerb, needs: ["ref"], forbids: ["position"] },
  delete: { run: deleteClauseVerb, needs: ["ref"], forbids: ["body", "position", "facets", "testability"] },
  restore: { run: restoreClauseVerb, needs: ["ref"], forbids: ["body", "position", "facets", "testability"] },
};

// spec-656 (ac-5): the section types a milestone accepts, read from the one list
// (milestones.ts) so the tool description cannot drift from the service's rule.
const MILESTONE_SECTION_TYPES = MILESTONE_SUGGESTED_SECTIONS.map((s) => `'${s.sectionType}'`).join(", ");

export const sectionsTools: ToolSpec[] = [
  {
    name: "section",
    annotations: { title: "Section", readOnlyHint: false, destructiveHint: false },
    description:
      "A document's sections, by verb.\n" +
      "add: a new section on the document named by `ref` (a doc ref). The pair (doc, sectionType) is unique within the document, so pick a descriptive identifier on the first attempt ('design', 'risks', 'issue-1'). " +
      `A MILESTONE accepts only ${MILESTONE_SECTION_TYPES}, each once, plus '${MILESTONE_OWN_SECTION_TYPE}' (repeats are numbered). ` +
      "STANDARDS are authored as clauses: pass `clauses` (one self-contained aspect each) plus `clauseFacets`, NOT `content`; every other doc type passes `content`. The wrong field fails with guidance.\n" +
      "update: replace the ENTIRE body of a non-standard section (`content`), optionally with a new `sectionType` / `description`. For a targeted change, edit is the narrower verb.\n" +
      "edit: one literal find/replace inside a non-standard section (`oldText` → `newText`, `replaceAll?`). Matching is exact; zero or multiple hits fail with the remedy named and nothing written.\n" +
      "retitle: change the heading (`title`) and optionally the machine key (`sectionType`); the body is untouched.\n" +
      "delete: soft delete. The section is hidden from get_doc, lists and search but keeps its s-N; the remaining sections renumber so the display stays contiguous.\n" +
      "restore: bring a deleted section back to the status it held, appended at the end of the document.\n" +
      "Every verb but add takes a SECTION ref. Standards are edited at the clause grain (the clause tool). A sectionType collision fails with a readable error.",
    schema: {
      verb: z
        .enum(["add", "update", "edit", "retitle", "delete", "restore"])
        .describe("add | update | edit | retitle | delete | restore."),
      ref: z
        .string()
        .describe(
          "add: the parent document's canonical ref, e.g. `mindset/main/specs/spec-N`. Every other verb: the section's ref, e.g. `mindset/main/specs/spec-N/sections/s-M`.",
        ),
      sectionType: z
        .string()
        .optional()
        .describe("add (required): unique section identifier within the document. update / retitle: a new machine key; omit to keep the existing one."),
      content: z
        .string()
        .optional()
        .describe("add (non-standard documents) / update (required): the markdown body. Mutually exclusive with `clauses`."),
      clauses: z
        .array(z.string())
        .optional()
        .describe(
          "add, STANDARDS only: the section's clauses, one self-contained aspect each, in order. A clause is a single granular rule/definition/example, not a compound paragraph. Each gets an addressable `cl-N` handle returned in the response. Mutually exclusive with `content`.",
        ),
      clauseFacets: z
        .array(z.array(z.string()))
        .optional()
        .describe(
          "add, STANDARDS only: the per-clause facet verdict, parallel to `clauses` (one entry per clause). Each entry is an array of facet keys, or [] for \"governs nothing\". Required where the Memex has a vocabulary; an absent verdict is rejected. Call the `facets` tool (verb 'list') to read the vocabulary.",
        ),
      title: z
        .string()
        .optional()
        .describe("add: optional heading, falls back to sectionType. retitle (required): the new heading. Do NOT prefix the section number; the renderer adds `${seq}. `. Pass 'Grammar', not '2. Grammar'."),
      description: z
        .string()
        .optional()
        .describe("add / update: optional free-text metadata describing the section's purpose. Travels with the section everywhere."),
      oldText: z
        .string()
        .optional()
        .describe("edit (required): exact literal text to find. Case- and whitespace-sensitive; regex metacharacters are plain text. Copy it verbatim from get_doc output. Must not be empty."),
      newText: z
        .string()
        .optional()
        .describe("edit (required): replacement text. May be empty (deletes oldText). Must differ from oldText."),
      replaceAll: z
        .boolean()
        .optional()
        .describe("edit: replace every occurrence. Default false: exactly one match required."),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      // Own keys only: "constructor" / "__proto__" must refuse, not reach Object.prototype.
      const verb =
        typeof input.verb === "string" && Object.hasOwn(SECTION_VERBS, input.verb)
          ? SECTION_VERBS[input.verb]
          : undefined;
      if (!verb) {
        throw new ValidationError(
          `Unknown verb ${JSON.stringify(input.verb)} for \`section\` — use one of add, update, edit, retitle, delete, restore.`,
        );
      }
      const name = input.verb as string;
      const missing = verb.needs.filter((arg) => input[arg] === undefined || input[arg] === "");
      // Present, but may be empty: update's empty `content` clears the body, as
      // update_section did; edit's empty oldText gets its own remedy in the body
      // (spec-503), and an empty newText deletes the match.
      const presentOnly = name === "update" ? ["content"] : name === "edit" ? ["oldText", "newText"] : [];
      for (const arg of presentOnly) if (input[arg] === undefined) missing.push(arg);
      if (missing.length > 0) {
        throw new ValidationError(
          `\`section(verb: "${name}")\` needs ${missing.map((a) => `\`${a}\``).join(" and ")}.`,
        );
      }
      const supplied = verb.forbids.filter((arg) => input[arg] !== undefined);
      if (supplied.length > 0) {
        throw new ValidationError(
          `\`section(verb: "${name}")\` does not take ${supplied.map((a) => `\`${a}\``).join(", ")}.${siblingHint(name, supplied)}`,
        );
      }
      return verb.run(input, ctx);
    },
  },
  {
    name: "write_qa_report",
    annotations: { title: "Write QA report", readOnlyHint: false, destructiveHint: false },
    description:
      "Persist a QA Report on a Spec at the build→verify hand-off — a human-readable record of what THIS build session actually changed, written for a reviewer who was not in the session (including a non-developer owner). Organise it so each audience finds its part: (1) Front-end / user-affecting changes in plain language, (2) Back-end changes (routes, schema/migrations, services, auth/tenancy, agent behaviour), (3) Testing created and run (which tests, which suites, what passed, what was skipped or left red — tie back to the Spec's ACs), (4) Known gaps & follow-ups (also captured via issue(verb: 'register') todos), (5) Deviations from the plan, (6) Dependencies & integration points, (7) Migration/deployment notes, (8) Open questions. The report covers the changes actually made and the tests actually run in the session, not the plan. Each call APPENDS a new dated version (qa_report, qa_report-2, …); it never overwrites a prior session's report. Read-only once written.",
    schema: {
      ref: z
        .string()
        .describe("Canonical ref to the Spec the report is for, e.g. `mindset/main/specs/spec-N`."),
      content: z
        .string()
        .describe(
          "Markdown body of the report, structured into the front-end / back-end / testing / gaps / deviations / dependencies / deploy-notes / open-questions sections described above. Grounded in this session's actual changes — not a restatement of the plan.",
        ),
      title: z
        .string()
        .optional()
        .describe("Optional heading for the report row. Defaults to 'QA Report'."),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      const content = input.content as string;
      const title = input.title as string | undefined;

      const resolved = await resolveRefArg(ctx, ref);
      if (!isDocLikeKind(resolved.entity.kind)) {
        throw new ValidationError(
          `write_qa_report expects a Spec ref; got ${resolved.entity.kind}.`,
        );
      }
      const { memexId, doc, slugs } = resolved;
      if (doc.docType !== "spec") {
        throw new ValidationError(
          "QA Reports attach to Specs only — pass a `spec-N` ref.",
        );
      }

      const section = await appendQaReport(memexId, doc.id, content, title, reqCtx(ctx));
      if (ctx.verbose) {
        const state = await fullDocState(memexId, doc.id);
        const url = await ctx.workspaceUrl(memexId);
        return await formatState(url, state, ctx);
      }
      const sectionRef = buildChildRef(slugs, doc, { type: "sections", seq: section.seq });
      return `Wrote QA Report "${section.sectionType}" (ref: ${sectionRef}) for ${doc.handle}. Each build session appends a new version — prior reports are preserved.`;
    },
  },
  // ── clause: a Standard's clauses, by verb (standards only) ──────────
  {
    name: "clause",
    annotations: { title: "Clause", readOnlyHint: false, destructiveHint: false },
    description:
      "A STANDARD's clauses, by verb. A clause is one self-contained aspect — a single rule, definition, or example, not a compound paragraph. Standards only: for other doc types edit the section body with section(verb: 'update').\n" +
      "add: append a clause to the standard SECTION named by `ref` (or insert it at `position`). It gets an allocate-once cl-N handle, returned in the response. `facets` is required where the Memex has a vocabulary.\n" +
      "edit: replace the body of the clause named by `ref` (its cl-N ref). The section's content (the join of its clauses) is regenerated; the clause keeps its cl-N identity and its place.\n" +
      "delete: soft delete. The cl-N is frozen (never reused) and siblings are NOT resequenced; the section content is regenerated without it.\n" +
      "restore: bring a deleted clause back to the status and the place it held. Refused while its section is deleted.",
    schema: {
      verb: z.enum(["add", "edit", "delete", "restore"]).describe("add | edit | delete | restore."),
      ref: z
        .string()
        .describe(
          "add: the standard SECTION's canonical ref, e.g. `mindset/main/standards/std-N/sections/s-N`. Every other verb: the clause's ref, e.g. `mindset/main/standards/std-N/clauses/cl-N`.",
        ),
      body: z
        .string()
        .optional()
        .describe("add / edit (required): the clause body — one self-contained aspect, markdown."),
      position: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("add: 1-based display position to insert at; omit to append at the end."),
      // spec-423 dec-9 — the facet verdict: an array of facet keys this clause
      // governs, or [] for "governs nothing" (a definition / example / rationale
      // clause). On add it is REQUIRED where the Memex has a vocabulary; an absent or
      // unknown-key verdict is rejected with the vocabulary re-handed. On edit it is
      // optional: omit to leave the tags unchanged.
      facets: z
        .array(z.string())
        .optional()
        .describe(
          "add (required): the facet keys this clause governs — an array of keys, or [] for \"governs nothing\". edit: optional re-classification; omit = tags unchanged. Unknown keys are rejected; call the `facets` tool (verb 'list') to read the vocabulary.",
        ),
      // spec-151 dec-5/dec-6 — OPTIONAL agent-supplied testability verdict (dec-8 pending).
      // The coding agent classifies the clause with the portable classifier and supplies the
      // verdict; the server persists it deterministically (no server-side LLM, std-340 dec-8).
      // Omit to leave it unclassified on add (the operator gap-backfill fills it later) or
      // unchanged on edit.
      testability: TESTABILITY_SCHEMA.optional().describe(
        "add / edit, optional: { isObligation, testable, archetype }; archetype is required when testable is true. On add, omit to leave the clause unclassified for the backfill; on edit, omit = unchanged, or provide to replace the verdict (e.g. after a body edit changes testability).",
      ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      // Own keys only: "constructor" / "__proto__" must refuse, not reach Object.prototype.
      const verb =
        typeof input.verb === "string" && Object.hasOwn(CLAUSE_VERBS, input.verb)
          ? CLAUSE_VERBS[input.verb]
          : undefined;
      if (!verb) {
        throw new ValidationError(
          `Unknown verb ${JSON.stringify(input.verb)} for \`clause\` — use one of add, edit, delete, restore.`,
        );
      }
      const name = input.verb as string;
      const missing = verb.needs.filter((arg) => input[arg] === undefined || input[arg] === "");
      if ((name === "add" || name === "edit") && input.body === undefined) missing.push("body");
      if (missing.length > 0) {
        throw new ValidationError(
          `\`clause(verb: "${name}")\` needs ${missing.map((a) => `\`${a}\``).join(" and ")}.`,
        );
      }
      const supplied = verb.forbids.filter((arg) => input[arg] !== undefined);
      if (supplied.length > 0) {
        const hint =
          name === "edit" ? " `position` places a new clause; an edited clause keeps its place." : "";
        throw new ValidationError(
          `\`clause(verb: "${name}")\` does not take ${supplied.map((a) => `\`${a}\``).join(", ")}.${hint}`,
        );
      }
      return verb.run(input, ctx);
    },
  },

  // ── Decision CRUD + named verbs ───────────────────────────
];
