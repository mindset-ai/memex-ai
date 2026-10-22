// spec-590 t-12 (S14) — the milestone reads `get` and `list` delegate to:
//   list({ of: 'milestones', memex })        → milestonesListView
//   get on `…/milestones/ms-N`                → milestoneContentView (+ the latest 10 events)
//   get(view: 'history') on `…/milestones/ms-N` → milestoneHistoryView (paged)
//   get on `…/milestones/ms-N/acs/ac-N`       → milestoneAcContentView
//
// Reads are verbs on the existing read tools, never a tool of their own (std-54). Each
// view is a thin renderer over the milestone service's reads (services/milestones,
// t-7): every word a person also sees — status text, the target label, the fact
// strings, the original-plan line, the Plan warning, Start's blocker lines — is
// rendered UNCHANGED, so the MCP text matches the page (ac-19).
//
// Bounded (std-39, spec-538): the list and the history page go through
// boundRenderedList with a counted "… N more" line; a milestone read carries only the
// latest 10 history events and points at view 'history' for the rest (ac-25).
//
// Switched off (ac-38): get resolves the ref through resolveRefArg, which answers a
// milestone ref in a switched-off Memex with the not-found an absent ref gets; the list
// refuses with MILESTONES_DISABLED_MESSAGE. Refs out are canonical; no UUID is ever
// rendered (std-10) — people by name, Specs and ACs by ref.

import { boundRenderedList } from "../../mcp/response-budget.js";
import { buildChildRef, buildDocRef, memexSlugsById } from "../../mcp/refs.js";
import {
  MILESTONE_HISTORY_PAGE_SIZE_MAX,
  assertMilestonesEnabled,
  getMilestone,
  listMilestoneHistory,
  listMilestones,
  type MilestoneDetail,
  type MilestoneHistoryEvent,
  type MilestoneListItem,
  type MilestonePerson,
} from "../../services/milestones/index.js";
// spec-591: stage names from the one shared stage list, as the page's stage bar (std-50).
import { milestoneStageLabel as stageLabel } from "@memex/shared";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import { resolveRefArg, type ReadView, type ResolvedRef } from "./tool-contract.js";

type Slugs = ResolvedRef["slugs"];

// What the reserve around a bounded list must hold: its header and the marker.
const MARKER_RESERVE = 240;

const personName = (p: Pick<MilestonePerson, "name"> | null) => p?.name ?? "a former member";
const msRefOf = (slugs: Slugs, handle: string) => buildDocRef(slugs, { docType: "milestone", handle });
const specRefOf = (slugs: Slugs, handle: string) => buildDocRef(slugs, { docType: "spec", handle });
const minute = (at: Date) => `${new Date(at).toISOString().slice(0, 16)}Z`;

/** Keep whole lines under the response budget; say how many were dropped. */
function bounded(head: string, lines: string[], more: (n: number) => string, alsoReserved = 0): string {
  const { kept, omitted } = boundRenderedList(lines, { reservedChars: head.length + MARKER_RESERVE + alsoReserved });
  return [head, ...kept, ...(omitted > 0 ? [more(omitted)] : [])].join("\n");
}

// ── list({ of: 'milestones' }) ──────────────────────────────────────────────

function listLine(slugs: Slugs, m: MilestoneListItem): string {
  const assignees = m.assignees.length > 0 ? ` · assignees: ${m.assignees.map(personName).join(", ")}` : "";
  return (
    `${m.position}. ref: ${msRefOf(slugs, m.handle)} "${m.title}" · ${stageLabel(m.stage)} · ` +
    `Specs ${m.specsDone.done}/${m.specsDone.total} done · ${m.targetLabel} · ${m.statusText} · ` +
    `owner: ${personName(m.owner)}${assignees}`
  );
}

/** list(of: "milestones") — a Memex's live milestones in priority order. */
export const milestonesListView: ReadView = {
  async handler(input, ctx) {
    const memexId = await ctx.resolveMemex(input.memex as string | undefined);
    await assertMilestonesEnabled(memexId);
    const items = await listMilestones(memexId);
    if (items.length === 0) return "No milestones in this Memex yet.";
    const slugs = await memexSlugsById(memexId);
    if (!slugs) throw new NotFoundError("Memex not found");
    const head = `Milestones (${items.length}), in priority order:`;
    return bounded(head, items.map((m) => listLine(slugs, m)), (n) =>
      `… ${n} more not shown — this Memex holds more milestones than one response can carry. Read one with get({ ref }).`,
    );
  },
};

// ── history events ──────────────────────────────────────────────────────────

/** A history value as words: people by name, positions as #N, never an id. */
function describe(value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.length > 0 ? value.map(describe).join(", ") : "nobody";
  if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (typeof v.name === "string") return v.name;
    if (typeof v.position === "number") return `#${v.position}`;
  }
  return "—";
}

function eventDetail(slugs: Slugs, e: MilestoneHistoryEvent): string {
  switch (e.kind) {
    case "created": {
      const to = (e.toValue ?? {}) as { title?: unknown; tag?: unknown };
      return `created "${describe(to.title)}", tag ${describe(to.tag)}`;
    }
    case "spec_joined":
    case "spec_left":
      return `${e.kind === "spec_joined" ? "Spec joined" : "Spec left"} ${e.specHandle ? specRefOf(slugs, e.specHandle) : "(a deleted Spec)"}`;
    // spec-591 dec-8: a member Spec archived by any route (won't do at sign-off is an archive
    // marked so), or restored, a member again. The reason rides the line's own `reason:`.
    case "spec_archived": {
      const via = (e.toValue as { via?: unknown } | null)?.via;
      const ref = e.specHandle ? specRefOf(slugs, e.specHandle) : "(a deleted Spec)";
      return `Spec archived ${ref}${via === "wont_do" ? " (won't do)" : ""}`;
    }
    case "spec_restored":
      return `Spec restored ${e.specHandle ? specRefOf(slugs, e.specHandle) : "(a deleted Spec)"}, a member again`;
    case "started":
      return "started; the original plan was recorded";
    case "archived":
      return "archived";
    default:
      return `${e.kind.replace(/_/g, " ")}: ${describe(e.fromValue)} → ${describe(e.toValue)}`;
  }
}

/**
 * A reason as it sits on one history line. A reason may hold line breaks (it is stored
 * as typed); rendered raw, they would split the entry and the next line would read as a
 * line of its own, so each run of them, with the spaces around it, becomes one space.
 */
function oneLine(text: string): string {
  return text.replace(/[ \t]*[\r\n]+[ \t]*/g, " ");
}

function eventLine(slugs: Slugs, e: MilestoneHistoryEvent): string {
  // t-25 (dec-16): a reason added after the scope change names who added it, by name only.
  const addedLater = e.reasonAddedByName ? ` (added later by ${oneLine(e.reasonAddedByName)})` : "";
  const reason = e.reason ? ` · reason: "${oneLine(e.reason)}"${addedLater}` : "";
  return `- ${minute(e.createdAt)} ${eventDetail(slugs, e)} · by ${e.actorName ?? "someone"} (${e.channel})${reason}`;
}

// ── get on `…/milestones/ms-N` ──────────────────────────────────────────────

function referenceLines(m: MilestoneDetail): string[] {
  // c-30: never markdown link syntax — label, url and note as plain separate fields.
  return m.references.map(
    (r) => `- kind: ${r.kind} · label: ${r.label} · url: ${r.url}${r.note ? ` · note: ${r.note}` : ""}`,
  );
}

function acLines(slugs: Slugs, m: MilestoneDetail): string[] {
  const doc = { docType: "milestone", handle: m.handle };
  return m.acs.map((ac) => {
    const accepted = ac.acceptedAt ? ` · accepted by ${ac.acceptedBy ?? "someone"} on ${minute(ac.acceptedAt)}` : "";
    return `- ref: ${buildChildRef(slugs, doc, { type: "acs", seq: ac.seq })} [${ac.status}] "${ac.statement}"${accepted}`;
  });
}

/** How much of one need section get on ms-N carries before pointing at the section's
 *  own ref (t-12 review L1): one long section must not crowd out the rest. */
const SECTION_PREVIEW_CHARS = 4_000;

function sectionLines(slugs: Slugs, m: MilestoneDetail): string[] {
  const doc = { docType: "milestone", handle: m.handle };
  return m.sections.map((s) => {
    const ref = buildChildRef(slugs, doc, { type: "sections", seq: s.seq });
    const body =
      s.content.length > SECTION_PREVIEW_CHARS
        ? `${s.content.slice(0, SECTION_PREVIEW_CHARS)}\n… ${s.content.length - SECTION_PREVIEW_CHARS} more characters → get({ ref: "${ref}" })`
        : s.content;
    return `- ref: ${ref} ${s.title ?? s.sectionType}\n${body}`;
  });
}

function factLines(m: MilestoneDetail): string[] {
  const { specsDone, acsAccepted, scope, target } = m.facts;
  return [
    `Specs done: ${specsDone.text}${specsDone.breakdown ? ` (${specsDone.breakdown})` : ""}`,
    `ACs accepted: ${acsAccepted.text}`,
    ...(scope ? [`Scope: ${scope.specCount} Specs · ${scope.text}`] : []),
    `Target: ${target.label}${target.daysText ? ` · ${target.daysText}` : ""}`,
  ];
}

function headLines(slugs: Slugs, m: MilestoneDetail): string[] {
  const assignees = m.assignees.length > 0 ? m.assignees.map(personName).join(", ") : "none";
  return [
    `ref: ${msRefOf(slugs, m.handle)}`,
    `Milestone ${m.handle} "${m.title}" · ${stageLabel(m.stage)} · tag ${m.tag.scope ? `${m.tag.scope}::` : ""}${m.tag.value}`,
    `Owner: ${personName(m.owner)} · Assignees: ${assignees}`,
    `Status: ${m.statusText} · ${m.targetLabel}`,
    ...(m.planWarning ? [`Warning: ${m.planWarning.text}`] : []),
    ...(m.startBlockers.length > 0 ? ["Start milestone needs:", ...m.startBlockers.map((b) => `- ${b}`)] : []),
    ...(m.originalPlan ? [m.originalPlan.text] : []),
  ];
}

/** The latest history and the pointer to the rest: always carried, whatever else the
 *  milestone holds (ac-25; t-12 review L1). */
function historyLines(slugs: Slugs, m: MilestoneDetail): string[] {
  const ref = msRefOf(slugs, m.handle);
  const { events, total, remaining } = m.history;
  return [
    `History (latest ${events.length} of ${total}, newest first):`,
    ...events.map((e) => eventLine(slugs, e)),
    ...(remaining > 0 ? [`${remaining} more → get({ ref: "${ref}", view: "history" })`] : []),
  ];
}

/** The parts that may be cut under the response budget, most useful first: the Specs
 *  and ACs, then the references, then the need's sections (each already capped). */
function bodyLines(slugs: Slugs, m: MilestoneDetail): string[] {
  const specs = m.specs.map(
    (s) => `- ref: ${specRefOf(slugs, s.handle)} [${s.phase}] "${s.title}"${s.note ? ` (${s.note})` : ""}`,
  );
  return [
    `Specs in order of work (${m.specs.length}):`,
    ...specs,
    `Milestone ACs (${m.acs.length}):`,
    ...acLines(slugs, m),
    `References (${m.references.length}):`,
    ...referenceLines(m),
    `Need (${m.sections.length} sections):`,
    ...sectionLines(slugs, m),
  ];
}

/** The milestone a get on `…/milestones/ms-N` names, read through the service. */
async function readMilestone(ctx: Parameters<ReadView["handler"]>[1], ref: string) {
  const resolved = await resolveRefArg(ctx, ref);
  const detail = await getMilestone(resolved.memexId, resolved.doc.id);
  // A milestone document always has its milestones row (create writes both in one
  // transaction); a missing one reads as the not-found any absent ref gets.
  if (!detail) throw new NotFoundError(`Ref "${ref}" not found`);
  return { resolved, detail };
}

/** get on a milestone ref: the milestone, its facts and the latest 10 history events. */
export const milestoneContentView: ReadView = {
  async handler(input, ctx) {
    const { resolved, detail } = await readMilestone(ctx, input.ref as string);
    // The head, the facts and the history are guaranteed; the body gets the budget
    // they leave (t-12 review L1: a huge need section once pushed the history and
    // its pointer out of the response).
    const head = [...headLines(resolved.slugs, detail), ...factLines(detail)].join("\n");
    const history = historyLines(resolved.slugs, detail).join("\n");
    const body = bounded(
      head,
      bodyLines(resolved.slugs, detail),
      (n) =>
        `… ${n} more lines not shown — this milestone holds more than one response can carry. Read a section with get({ ref }) on its ref.`,
      history.length + 1,
    );
    return `${body}\n${history}`;
  },
};

/** get(view: "history") on a milestone ref: its history, newest first, one page at a time. */
export const milestoneHistoryView: ReadView = {
  async handler(input, ctx) {
    const page = input.page as number | undefined;
    if (page !== undefined && (!Number.isInteger(page) || page < 1)) {
      throw new ValidationError("page is a whole number from 1.");
    }
    const ref = input.ref as string;
    const resolved = await resolveRefArg(ctx, ref);
    const history = await listMilestoneHistory(resolved.memexId, resolved.doc.id, {
      page: page ?? 1,
      pageSize: MILESTONE_HISTORY_PAGE_SIZE_MAX,
    });
    const head =
      `ref: ${ref}\nHistory: page ${history.page} of ${Math.max(history.pageCount, 1)} ` +
      `(${history.total} events, newest first):`;
    const next = history.hasMore ? [`Next: get({ ref: "${ref}", view: "history", page: ${history.page + 1} })`] : [];
    const lines = history.events.map((e) => eventLine(resolved.slugs, e));
    if (lines.length === 0) return `${head}\nNo events on this page.`;
    return [bounded(head, lines, (n) => `… ${n} more on this page not shown.`), ...next].join("\n");
  },
};

/** get on `…/milestones/ms-N/acs/ac-N`: one milestone AC. */
export const milestoneAcContentView: ReadView = {
  async handler(input, ctx) {
    const ref = input.ref as string;
    const resolved = await resolveRefArg(ctx, ref);
    if (resolved.entity.kind !== "milestone_ac") {
      throw new ValidationError(`Expected a milestone AC ref; got ${resolved.entity.kind}.`);
    }
    const ac = resolved.entity.row;
    const accepted = ac.acceptedAt
      ? `\nAccepted by ${ac.acceptedBy ?? "someone"} on ${minute(ac.acceptedAt)}${ac.note ? ` · note: ${ac.note}` : ""}`
      : "\nNot accepted yet. Accepting a milestone AC is done by a person, on the milestone page.";
    return `ref: ${ref} [${ac.status}] "${ac.statement}"${accepted}`;
  },
};
