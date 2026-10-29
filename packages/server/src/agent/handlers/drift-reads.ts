// list({ of: 'drift' }) — a Memex's open Drift Inbox, read by an agent (spec-605 dec-1).
//
// The same rows the Drift page shows (`listDriftInbox`), rendered so an agent can
// decide each one without a second lookup: every row carries the canonical comment
// ref the deciding verb takes, what the item targets, when and by whom it was filed,
// and for a proposal what would change. The first page states the true total.
//
// Paging must never lose a row. When the response budget cuts a page short, the next
// cursor resumes after the last row SHOWN (the page's `rowCursors`), never after the
// fetched page, so a dropped row is read on the next call instead of being skipped. A
// row too large for a response on its own is shown in its short form, so every call
// shows at least one row and paging always moves forward.

import type { Doc } from "../../db/schema.js";
import { buildChildRef, memexSlugsById } from "../../mcp/refs.js";
import { parseRef } from "../../services/refs.js";
import { ENVELOPE_SEAT_ALLOWANCE_CHARS, boundRenderedList } from "../../mcp/response-budget.js";
import {
  countDriftInbox,
  listDriftInbox,
  type DriftAssigneeFilter,
  type DriftInboxKind,
  type DriftInboxRow,
} from "../../services/drift-inbox.js";
import { memexAccess, resolveMemexMembers } from "../../services/memex-access.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import type { ReadView } from "./tool-contract.js";

type Slugs = { namespace: string; memex: string };

/** A body excerpt long enough to judge the item by, short enough that a page fits. */
const BODY_MAX = 400;
/** Tagged tests named per criterion; the rest are counted. Failures come first. */
const TESTS_NAMED = 3;
/** Clause operations shown per proposal; the rest are counted and read with get. */
const OPS_SHOWN = 8;
/** Room for the header and the continuation line the bounded list does not see. */
const RESERVED_CHARS = 600 + ENVELOPE_SEAT_ALLOWANCE_CHARS;

const excerpt = (text: string | null | undefined) => {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length <= BODY_MAX ? flat : `${flat.slice(0, BODY_MAX).trimEnd()}…`;
};

const quoted = (text: string | null | undefined) => `"${excerpt(text)}"`;

function commentRef(slugs: Slugs, row: DriftInboxRow): string {
  const seq = Number.parseInt(row.commentHandle.replace(/^c-/, ""), 10);
  return buildChildRef(
    slugs,
    { docType: row.doc.docType as Doc["docType"], handle: row.doc.handle },
    { type: "comments", seq },
  );
}

function targetOf(row: DriftInboxRow): string {
  if (row.ac) return `on ${row.ac.handle} of ${row.doc.handle} (${row.doc.status})`;
  const section = row.section ? ` § ${row.section.title ?? row.section.sectionType}` : "";
  return `on ${row.doc.handle} "${row.doc.title}"${section}`;
}

function filedBy(row: DriftInboxRow): string {
  return row.source === "agent" ? `agent (${row.authorName})` : row.authorName;
}

function assignedTo(row: DriftInboxRow, showAssignee: boolean): string | null {
  if (!showAssignee) return null;
  if (!row.assignee) return "unassigned";
  return `assigned to ${row.assignee.name ?? row.assignee.email ?? "a former member"}`;
}

function driftLines(row: DriftInboxRow, ref: string): string[] {
  const out = [`    observation: ${quoted(row.content)}`];
  if (row.decision) {
    const where = row.decision.specHandle ? `${row.decision.specHandle}/` : "";
    out.push(`    linked decision: ${where}${row.decision.handle} "${row.decision.title}"`);
  }
  out.push(`    decide: comment({ verb: 'resolve', ref: '${ref}', resolution: '<what was done>' })`);
  return out;
}

function ruleChangeLines(row: DriftInboxRow, ref: string): string[] {
  const out: string[] = [];
  const proposal = row.proposal;
  if (proposal?.kind === "clause-ops") {
    for (const op of proposal.operations.slice(0, OPS_SHOWN)) {
      const placement = op.placement ? ` (${op.placement})` : "";
      out.push(`    ${op.op} ${op.clause}${placement}:`);
      if (op.before !== undefined) out.push(`      before: ${quoted(op.before)}`);
      if (op.after !== undefined) out.push(`      after: ${quoted(op.after)}`);
      out.push(`      current: ${op.current === null ? "(the clause no longer exists)" : quoted(op.current)}`);
    }
    const unshown = proposal.operations.length - OPS_SHOWN;
    if (unshown > 0) out.push(`    ${unshown} more operation${unshown === 1 ? "" : "s"}: read the whole proposal with get({ ref: '${ref}' })`);
  } else if (proposal?.kind === "legacy") {
    out.push(`    proposed section text: ${quoted(proposal.proposed)}`);
  } else {
    out.push("    (the proposal's body could not be read; open the comment with get({ ref }))");
  }
  out.push(
    `    decide: standard({ verb: 'accept-change', ref: '${ref}' }), or reject with comment({ verb: 'resolve', ref: '${ref}', resolution: 'rejected' })`,
  );
  return out;
}

function criterionLines(row: DriftInboxRow, ref: string): string[] {
  const ac = row.ac!;
  const proposal = row.proposal?.kind === "ac-supersession" ? row.proposal : null;
  const out = [`    live: ${quoted(ac.statement)}`];
  out.push(proposal?.after ? `    proposed: ${quoted(proposal.after)}` : "    proposed: retire the criterion with no replacement");
  if (proposal && proposal.before !== ac.statement) {
    out.push(`    note: the criterion changed after this was proposed (written against ${quoted(proposal.before)}), so accept will refuse`);
  }
  if (row.cause) {
    out.push(
      `    filed under: ${row.cause.specHandle}/${row.cause.decisionHandle}${row.cause.crossSpec ? " (another Spec's decision)" : " (this Spec's decision)"}`,
    );
  }
  if (ac.tests.length === 0) {
    out.push("    tagged tests: none");
  } else {
    const failing = ac.tests.filter((t) => t.latestStatus !== "pass").length;
    out.push(`    tagged tests: ${ac.tests.length} (${ac.tests.length - failing} passing, ${failing} failing or erroring)`);
    for (const t of ac.tests.slice(0, TESTS_NAMED)) out.push(`      ${t.latestStatus} · ${t.testIdentifier ?? "(unnamed test)"}`);
  }
  out.push(`    decide: ac_supersession({ verb: 'accept', ref: '${ref}' }) or verb 'reject'`);
  return out;
}

function rowHead(slugs: Slugs, row: DriftInboxRow, showAssignee: boolean): { ref: string; head: string } {
  const ref = commentRef(slugs, row);
  const parts = [`- [${row.kind}] ref: ${ref}`, targetOf(row), row.createdAt.toISOString().slice(0, 10), filedBy(row), assignedTo(row, showAssignee)];
  return { ref, head: parts.filter((p): p is string => p !== null).join(" · ") };
}

function renderRow(slugs: Slugs, row: DriftInboxRow, showAssignee: boolean): string {
  const { ref, head } = rowHead(slugs, row, showAssignee);
  const body =
    row.kind === "drift" ? driftLines(row, ref) : row.kind === "rule_change" ? ruleChangeLines(row, ref) : criterionLines(row, ref);
  return [head, ...body].join("\n");
}

/** A row too large for a response on its own: its heading, and where to read the rest. */
function renderShortRow(slugs: Slugs, row: DriftInboxRow, showAssignee: boolean): string {
  const { ref, head } = rowHead(slugs, row, showAssignee);
  return `${head}\n    (too long to show here: read it with get({ ref: '${ref}' }))`;
}

interface DriftListArgs {
  memexArg: string;
  doc?: string;
  kind?: DriftInboxKind;
  assignee?: string[];
  limit?: number;
}

/**
 * `doc` as the handle the inbox filters on. A canonical document ref is accepted, as
 * every other argument here takes one, but only one naming this Memex: a ref to another
 * Memex would otherwise read as "nothing open" on a document that does hold items.
 */
function docHandleOf(doc: string | undefined, memexArg: string): string | undefined {
  if (doc === undefined || !doc.includes("/")) return doc;
  const parsed = parseRef(doc);
  if (!parsed.ok || parsed.ref.child) {
    throw new ValidationError(
      `\`doc\` takes a Standard or Spec handle (std-N, spec-N) or that document's ref, such as '${memexArg}/standards/std-1'; '${doc}' is neither.`,
    );
  }
  if (`${parsed.ref.namespace}/${parsed.ref.memex}` !== memexArg) {
    throw new ValidationError(`\`doc\` '${doc}' names a document in another Memex; this list reads ${memexArg}.`);
  }
  return parsed.ref.docHandle;
}

/**
 * The `assignee` argument as a filter: 'me' is the caller, 'none' is unassigned, and
 * every other entry must name a member of the Memex. A non-member is refused with the
 * same words whether or not the person exists elsewhere.
 */
async function assigneeFilterOf(
  memexId: string,
  memexArg: string,
  callerId: string,
  entries: string[] | undefined,
): Promise<DriftAssigneeFilter | null> {
  if (!entries || entries.length === 0) return null;
  const people = entries.filter((e) => e !== "me" && e !== "none");
  const resolved = await resolveMemexMembers(memexId, people);
  const missing = people.find((e) => resolved.get(e) === null);
  if (missing !== undefined) {
    throw new ValidationError(
      `No member of ${memexArg} matches '${missing}'. \`assignee\` takes 'me', 'none', or a member's email or user id.`,
    );
  }
  const userIds = new Set(people.map((e) => resolved.get(e) as string));
  if (entries.includes("me")) userIds.add(callerId);
  return { userIds: [...userIds], unassigned: entries.includes("none") };
}

function filterNote({ doc, kind, assignee }: DriftListArgs): string {
  const parts = [
    doc ? `on ${doc}` : null,
    kind ? `of kind ${kind}` : null,
    assignee && assignee.length > 0 ? `assigned to ${assignee.join(" or ")}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? ` ${parts.join(", ")}` : "";
}

/** A string as a call argument, quoted so a quote inside it cannot end it early. */
const arg = (value: string) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

function continuation(args: DriftListArgs, cursor: string): string {
  const extra = [
    args.doc ? `doc: ${arg(args.doc)}` : null,
    args.kind ? `kind: ${arg(args.kind)}` : null,
    args.assignee && args.assignee.length > 0 ? `assignee: [${args.assignee.map(arg).join(", ")}]` : null,
    args.limit !== undefined ? `limit: ${args.limit}` : null,
  ]
    .filter(Boolean)
    .map((part) => `, ${part}`)
    .join("");
  return `More: list({ of: 'drift', memex: ${arg(args.memexArg)}${extra}, cursor: ${arg(cursor)} })`;
}

export const driftListView: ReadView = {
  async handler(input, ctx) {
    const memexId = await ctx.resolveMemex(input.memex as string | undefined);
    const slugs = await memexSlugsById(memexId);
    if (!slugs) throw new NotFoundError("Memex not found");
    const memexArg = `${slugs.namespace}/${slugs.memex}`;
    const args: DriftListArgs = {
      memexArg,
      doc: docHandleOf(input.doc as string | undefined, memexArg),
      kind: input.kind as DriftInboxKind | undefined,
      assignee: input.assignee as string[] | undefined,
      limit: input.limit as number | undefined,
    };
    // Who an item is assigned to is a member's identity, so only a member sees it or
    // filters by it; a signed-in reader of a public Memex gets the rows without it.
    const member = (await (await memexAccess(memexId)).activeAmong([ctx.userId])).has(ctx.userId);
    if (!member && args.assignee && args.assignee.length > 0) {
      throw new ValidationError(
        `\`assignee\` is available to members of ${memexArg} only; list the inbox without it.`,
      );
    }
    const assignees = await assigneeFilterOf(memexId, memexArg, ctx.userId, args.assignee);
    const firstPage = !input.cursor;
    // "Assigned to you" is counted inside the active filter: a filter that leaves the
    // caller out has nothing of theirs in it, and the clause is dropped, not misstated.
    const countMine = member && firstPage && (!assignees || assignees.userIds.includes(ctx.userId));

    const [page, mine] = await Promise.all([
      listDriftInbox(memexId, {
        limit: args.limit,
        cursor: (input.cursor as string | undefined) ?? null,
        docHandle: args.doc ?? null,
        kind: args.kind ?? null,
        assignees,
      }),
      countMine
        ? countDriftInbox(memexId, {
            docHandle: args.doc ?? null,
            kind: args.kind ?? null,
            assignees: { userIds: [ctx.userId], unassigned: false },
          })
        : Promise.resolve(null),
    ]);

    if (page.items.length === 0) {
      return input.cursor
        ? `No more open drift items in ${memexArg}${filterNote(args)}.`
        : `No open drift items in ${memexArg}${filterNote(args)}.`;
    }

    const mineClause = mine === null ? "" : `, ${mine} assigned to you`;
    const head =
      page.total === null
        ? `Drift inbox for ${memexArg}${filterNote(args)}, continued: ${page.items.length} more, newest first.`
        : `Drift inbox for ${memexArg}${filterNote(args)}: ${page.total} open item${page.total === 1 ? "" : "s"}${mineClause}, ${page.items.length} on this page, newest first.`;

    const bounded = boundRenderedList(
      page.items.map((row) => renderRow(slugs, row, member)),
      { reservedChars: head.length + RESERVED_CHARS },
    );
    // Every call shows at least one row, so a row larger than a response cannot stall
    // paging or be skipped by it.
    const kept = bounded.kept.length > 0 ? bounded.kept : [renderShortRow(slugs, page.items[0], member)];
    const omitted = page.items.length - kept.length;
    const next = omitted > 0 ? page.rowCursors[kept.length - 1] : page.nextCursor;
    const tail = next
      ? [
          omitted > 0
            ? `${omitted} more on this page did not fit in one response; they come first on the next call.`
            : null,
          continuation(args, next),
        ].filter((line): line is string => line !== null)
      : [];
    return [head, ...kept, ...tail].join("\n");
  },
};
