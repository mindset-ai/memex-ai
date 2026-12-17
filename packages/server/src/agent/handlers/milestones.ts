// spec-590 t-12 (S14) — the `milestone` write tool: create, update, ac, order, rank,
// archive. A THIN adapter over the milestone service (services/milestones/index.js):
// it resolves the Memex, checks the Milestones switch, turns canonical refs and emails
// into the handles and user ids the service takes, and renders the result. Every rule
// — the tag binding, the exact-list order, the write-once original plan, the history
// rows, the bus events (std-8) — is the service's.
//
// One tool for the six writes, raising TOOL_CEILING 36 → 37 (std-54 cl-5): rank and
// order have no natural home on an existing tool, and a write cannot share a read tool
// (cl-2). No verb starts a milestone, signs it off, accepts an AC or marks it done:
// those are people's acts, on the page. `update` refuses a stage change.
//
// spec-591 t-7 (dec-7): `ac` on a milestone AC ref also takes `covers` (Spec refs that
// REPLACE the AC's covering set; the reply echoes the resulting set and the diff, and
// names a linked Spec that has left the milestone) and `evidence` (one note, appended,
// attributed to the agent's user with channel mcp). Both go through the service's
// editMilestoneAcEvidence. There is no argument to accept, withdraw, set an exception or
// remove evidence: those are people's acts, on the page (ac-32), and the service refuses
// them off `rest_ui` anyway. No new verb, so TOOL_CEILING stays 37 (std-54).
//
// REFUSALS (spec-591). The milestone module throws a coded ConflictError
// (MILESTONE_DONE_CODE) for a write a Done milestone must not take; mcp/tools.ts
// handleError shows every coded conflict as a refusal, and words the Done one so an
// agent knows reopening is a person's act, on the milestone page (std-34).
//
// SWITCHED OFF (ac-38). Every verb resolves the Memex first and refuses with the one
// fixed sentence (MILESTONES_DISABLED_MESSAGE) before it reads anything else, so the
// refusal reveals no milestone data. The Memex is resolved through ctx.resolveMemex,
// which applies the read gate and, for this mutating tool, the write gate (std-4, std-7).
//
// REFS (std-10). Milestones, their ACs and the Specs of an order are named by canonical
// ref, never by UUID; people by email. Every response leads with the canonical ref and
// carries no UUID. A reference renders as plain separate fields, never markdown link
// syntax (c-30: the label and note are untrusted plain text).
//
// spec-592 t-5 (dec-5, dec-6): `pause` and `unpause` (ref, reason; specs?) set or end the
// milestone's pause through the service's pauseMilestone / unpauseMilestone. Two verbs,
// no tool: TOOL_CEILING stays 37 (std-54). `specs` names member Specs by canonical ref;
// nothing is paused by default. Without `specs`, the pause reply lists the Specs it could
// pause and tells the agent to show them to the person and wait (ac-17). Every sentence
// of those replies is the Scaffold's MILESTONE_PAUSE_PROSE [per std-15]; this adapter
// only fills in refs and lists. The milestone is taken by handle, never through the ref
// resolver (which answers an archived milestone with its stub), so a pause left on an
// archived milestone can always be ended (dec-5 §3).
// spec-593 t-4 (dec-5; ac-19) — `reason` (ref, spec, reason) answers the ONE change still
// needing a reason for that Spec on that milestone (dec-4's net-change rule leaves at most
// one), through the page's own write, addScopeChangeReason, with the MCP RequestCtx: the
// reason is attributed to the caller and stamped reason_added_channel 'mcp'; a move's
// reason lands on both rows. Through openMilestones like every verb, so a non-member or
// read-only caller is refused before anything is read. A change is named by its Spec,
// never by event id, in and out (std-10). A verb, not a tool: TOOL_CEILING stays 37.

// spec-608 t-5 (dec-1, dec-4; ac-5, ac-14, ac-6) — two more acts on the same tool, so
// TOOL_CEILING stays 37 (std-54 cl-1):
//   - `remove-ac` (ref: a milestone AC ref; reason?) removes that AC through the page's own
//     write, removeMilestoneAc. A soft removal: the row keeps its words, who, when and why,
//     and nothing is deleted, so the tool stays destructiveHint false (cl-3). In Plan an
//     agent may remove (the reason optional); after Start the service refuses every channel
//     but rest_ui before its transaction (assertFromMilestonePage), in words that hand the
//     step to a person on the milestone page (std-34). Done is refused, as every AC write.
//   - `reason` also answers a need section's pending edit (need_edited, spec-608 dec-4): it
//     takes `section` (the section's canonical ref, or `s-N`, as get ms-N shows it) in place
//     of `spec`, exactly one of the two. The section is resolved through the ref resolver,
//     a deleted one included (a deletion after Start is itself the edit that asks), and its
//     ONE pending edit gets the reason through addScopeChangeReason. Never an event id (std-10).

// spec-599 t-3 (dec-5, dec-6; ac-6, ac-10, ac-14, ac-21) — archive and restore:
//   - `archive` takes a REQUIRED reason now (the service refuses a missing one; the schema
//     and the description say so, so an agent is never surprised by the refusal);
//   - `restore` (ref, reason) brings an archived milestone back through restoreMilestone: in
//     the stage it was archived in, at the bottom of the ranking, with its tag. The verb finds
//     the milestone by handle (the ref resolver answers an archived one with its stub), so a
//     live, unknown or other-Memex handle is the service's not-found (std-7). Both stamp who
//     and how from the MCP context (reqCtx: the caller, channel mcp), never from an argument.
//   - `reason` on an archived milestone is the archived refusal every write gives, not a
//     not-found: the milestone is read with includeArchived, then refused.
// Verbs, not tools: TOOL_CEILING stays 37, and neither archive nor restore is destructive.

// spec-692 t-4 (dec-2; ac-1) — `measure` (ref: a milestone AC ref; measure: { eventKey?,
// target?, windowDays? }; reason?) gives a behaviour its measure, or changes its target or
// window with a reason, through services/.ee/outcomes/measure.ts (Enterprise Edition, the one
// EE import a milestone file may make, spec-692 dec-8). Every rule (all three parts for a
// first measure, an event key fixed once set, a reason for a change, one behaviour per event
// key) is that service's; this resolves the ref and renders the result. `measure` is an
// object so its target, a number of people, never meets `target`, the milestone's date. A
// verb, not a tool (std-54).

// spec-598 dec-9 — FOOTERS. Every verb but archive, once its service write returns, names
// the milestone with ctx.recordTargetDoc, so the choke point composes the stage's next-step
// footer (guidance-envelope.ts). A refusal throws first and gets none; archiving's guidance
// is spec-599's.

import { z } from "zod";
import { assertRefNotUuid, memexSlugsById } from "../../mcp/refs.js";
import { boundRenderedList } from "../../mcp/response-budget.js";
import { formatRef, parseRef, type ParsedRef } from "../../services/refs.js";
import { MAX_PLACED } from "../../services/board-placement-plan.js";
import {
  MILESTONE_AC_COVERS_MAX,
  MILESTONE_AC_EVIDENCE_MAX,
  MILESTONE_AC_REMOVAL_REASON_MAX,
  MILESTONE_MOVE_REASON_MAX,
  MILESTONE_PAUSE_PROSE,
  MILESTONE_PAUSE_SPECS_MAX,
  MILESTONE_ASSIGNEES_MAX,
  OUTCOME_MEASURE_REASON_MAX,
  OUTCOME_MEASURE_WINDOW_DAYS_MAX,
  milestoneStageLabel as stageLabel,
} from "@memex/shared";
import { PAUSE_REASON_MAX_LENGTH } from "../../services/spec-pause.js";
import { findTagCI, formatTag, parseTagInput } from "../../services/tags.js";
import {
  ACCEPTANCE_WITHDRAWN_BY_EDIT_TEXT,
  MILESTONE_REFERENCE_KINDS,
  addMilestoneAc,
  addScopeChangeReason,
  archiveMilestone,
  assertMilestonesEnabled,
  cleanMoveReason,
  createMilestone,
  editMilestoneAc,
  editMilestoneAcEvidence,
  findMilestone,
  getMilestone,
  memberIdsByEmail,
  pauseMilestone,
  rankMilestone,
  readPendingReasons,
  removeMilestoneAc,
  reorderMilestoneSpecs,
  restoreMilestone,
  unpauseMilestone,
  updateMilestone,
  type CoversChange,
  type EvidenceNoteAdded,
  type MilestoneAcEvidenceEdit,
  type MilestonePauseAct,
  type MilestoneTagChoice,
  type MilestoneUpdate,
  type PendingChange,
  type RankTarget,
} from "../../services/milestones/index.js";
import type { MilestoneReference } from "../../db/schema.js";
import { ArchivedDocError, NotFoundError, ValidationError } from "../../types/errors.js";
import { MEMEX_DESC, VERBOSE_FIELD, reqCtx, resolveRefArg, type ToolCtx, type ToolSpec } from "./tool-contract.js";
import { oneLine, pendingWhat, quoted } from "./milestone-reads.js";
import { docUrl } from "../../formatting/formatters.js";
import { createdPageLink } from "./created-page-link.js";
// spec-599: the one archived-refusal sentence every milestone write gives (the barrel does not carry it).
import { milestoneArchived } from "../../services/milestones/write-context.js";
// spec-692 dec-8: the Outcome measure write, Enterprise Edition under `.ee/outcomes/`.
import { setBehaviourMeasure } from "../../services/.ee/outcomes/measure.js";
import { measureLine } from "../../services/.ee/outcomes/outcome-view.js";

const VERBS = ["create", "update", "ac", "order", "rank", "archive", "pause", "unpause", "reason", "remove-ac", "restore", "measure"] as const;
type Verb = (typeof VERBS)[number];

type Slugs = { namespace: string; memex: string };

// ── Refs and people ─────────────────────────────────────────────────────────

/** A milestone ref (`…/milestones/ms-N`, or `…/milestones/ms-N/acs/ac-N` where `acs`
 *  is allowed), parsed from its shape alone. */
function parseMilestoneRef(raw: unknown, argName: string, opts: { acs?: boolean } = {}): ParsedRef {
  if (typeof raw !== "string" || raw.length === 0) throw new ValidationError(`${argName} is required.`);
  assertRefNotUuid(raw, argName);
  const parsed = parseRef(raw);
  if (!parsed.ok) throw new ValidationError(`Invalid ${argName} "${raw}": ${parsed.reason}`);
  const { ref } = parsed;
  const childOk = !ref.child || (opts.acs === true && ref.child.type === "acs");
  if (ref.docType !== "milestones" || !childOk) {
    const shape = opts.acs ? "`<ns>/<mx>/milestones/ms-N` or `…/milestones/ms-N/acs/ac-N`" : "`<ns>/<mx>/milestones/ms-N`";
    throw new ValidationError(`${argName} must be a milestone ref, ${shape}; got "${raw}".`);
  }
  return ref;
}

/** The handle of a ref that must name a milestone (or a Spec) in the same Memex. */
function handleInMemex(raw: unknown, argName: string, slugs: Slugs, docType: "milestones" | "specs"): string {
  if (typeof raw !== "string" || raw.length === 0) throw new ValidationError(`${argName} must be a canonical ref.`);
  assertRefNotUuid(raw, argName);
  const parsed = parseRef(raw);
  if (!parsed.ok) throw new ValidationError(`Invalid ${argName} "${raw}": ${parsed.reason}`);
  const { ref } = parsed;
  if (ref.docType !== docType || ref.child) {
    throw new ValidationError(`${argName} must be a ${docType === "specs" ? "Spec" : "milestone"} ref; got "${raw}".`);
  }
  if (ref.namespace !== slugs.namespace || ref.memex !== slugs.memex) {
    throw new ValidationError(`${argName} "${raw}" is in another Memex; a milestone works within its own Memex.`);
  }
  return ref.docHandle;
}

/** The Memex a milestone verb acts in: resolved (read + write gate), then the switch. */
async function openMilestones(ctx: ToolCtx, memex: string | undefined): Promise<string> {
  const memexId = await ctx.resolveMemex(memex);
  await assertMilestonesEnabled(memexId);
  return memexId;
}

/** The most assignees one call may name (std-39: the list is resolved in one query,
 *  but its size is still bounded at the boundary). spec-603 t-8 (spec-590 issue-15): the
 *  shared cap REST uses, so a list the page can hold can also be replaced over MCP. */
const MAX_ASSIGNEES = MILESTONE_ASSIGNEES_MAX;

function emailArg(raw: unknown, argName: string): string {
  if (typeof raw !== "string" || !raw.includes("@")) {
    throw new ValidationError(`${argName} names a person by email.`);
  }
  return raw;
}

function emailsArg(raw: unknown, argName: string): string[] {
  if (!Array.isArray(raw)) throw new ValidationError(`${argName} is a list of emails.`);
  if (raw.length > MAX_ASSIGNEES) throw new ValidationError(`${argName} names at most ${MAX_ASSIGNEES} people.`);
  return raw.map((e) => emailArg(e, argName));
}

/** The owner (if given) and assignees (if given) as user ids, resolved in ONE lookup
 *  by the milestone service, which refuses an unknown email and an account outside
 *  the org with the same words (std-7: the tool is not an account oracle). */
async function peopleByEmail(
  memexId: string,
  input: Record<string, unknown>,
): Promise<{ ownerUserId?: string; assigneeUserIds?: string[] }> {
  const owner = input.owner === undefined ? [] : [emailArg(input.owner, "owner")];
  const assignees = input.assignees === undefined ? undefined : emailsArg(input.assignees, "assignees");
  const ids = await memberIdsByEmail(memexId, [...owner, ...(assignees ?? [])]);
  return {
    ...(owner.length > 0 ? { ownerUserId: ids[0] } : {}),
    ...(assignees ? { assigneeUserIds: ids.slice(owner.length) } : {}),
  };
}

// ── Arguments per verb ──────────────────────────────────────────────────────

/** The arguments each verb takes. Anything else is refused by name, never silently
 *  dropped (t-12 review M3; the `list` LIST_ARGS precedent): a caller who sends
 *  `references` to create, or `tag` to update, learns which verb takes it. */
const VERB_ARGS: Readonly<Record<Verb, readonly string[]>> = {
  create: ["memex", "title", "owner", "assignees", "target", "tag"],
  // `stage` rides through so the service can refuse it with the sentence that says why.
  update: ["ref", "title", "owner", "assignees", "target", "references", "expectedRevision", "stage"],
  ac: ["ref", "statement", "covers", "evidence"],
  "remove-ac": ["ref", "reason"],
  measure: ["ref", "measure", "reason"],
  order: ["ref", "specs"],
  rank: ["ref", "top", "before", "after"],
  archive: ["ref", "reason"],
  pause: ["ref", "reason", "specs"],
  unpause: ["ref", "reason", "specs"],
  reason: ["ref", "spec", "section", "reason"],
  restore: ["ref", "reason"],
};
const ANY_VERB_ARGS = new Set(["verb", "verbose"]);

function assertArgsForVerb(verb: Verb, input: Record<string, unknown>): void {
  const allowed = new Set(VERB_ARGS[verb]);
  for (const [arg, value] of Object.entries(input)) {
    if (value === undefined || ANY_VERB_ARGS.has(arg) || allowed.has(arg)) continue;
    const takers = VERBS.filter((v) => VERB_ARGS[v].includes(arg));
    const where = takers.length > 0 ? `; it belongs to verb: ${takers.join(" | ")}` : "";
    throw new ValidationError(`\`milestone(verb: "${verb}")\` does not take \`${arg}\`${where}.`);
  }
}

const msRef = (slugs: Slugs, handle: string) => `${slugs.namespace}/${slugs.memex}/milestones/${handle}`;

// spec-608 t-5 review: a child handle's number is bounded to nine digits, as the REST routes'
// MILESTONE_AC_HANDLE is: seq is an integer column, so a longer number is a plain not-found,
// never a database range error.
const BOUNDED_AC_HANDLE = /^ac-[1-9][0-9]{0,8}$/;

/** The seq of the milestone AC an `…/acs/ac-N` ref names, or the not-found an absent AC gets. */
function acSeqOf(ref: ParsedRef & { child: NonNullable<ParsedRef["child"]> }): number {
  if (!BOUNDED_AC_HANDLE.test(ref.child.handle)) {
    throw new NotFoundError(`Milestone AC ${oneLine(ref.child.handle)} not found on ${ref.docHandle}`);
  }
  return Number(ref.child.handle.slice("ac-".length));
}

/** The longest Spec or section ref `reason` reads (and the zod cap on both arguments). */
const REF_ARG_MAX = 512;
const specRef = (slugs: Slugs, handle: string) => `${slugs.namespace}/${slugs.memex}/specs/${handle}`;

// ── Verbs ───────────────────────────────────────────────────────────────────

type VerbHandler = (input: Record<string, unknown>, ctx: ToolCtx) => Promise<string>;

async function tagChoice(memexId: string, raw: unknown): Promise<MilestoneTagChoice> {
  const tag = (raw ?? {}) as { kind?: unknown; value?: unknown };
  if (typeof tag.value !== "string") {
    throw new ValidationError('tag is { kind: "new", value } or { kind: "existing", value: "<group>::<value>" }.');
  }
  if (tag.kind === "new") return { kind: "new", value: tag.value };
  if (tag.kind !== "existing") throw new ValidationError('tag.kind is "new" or "existing".');
  const { scope, value } = parseTagInput(tag.value);
  const existing = await findTagCI(memexId, scope, value);
  if (!existing) throw new NotFoundError(`Tag "${tag.value}" not found in this Memex`);
  return { kind: "existing", tagId: existing.id };
}

const createVerb: VerbHandler = async (input, ctx) => {
  const memexId = await openMilestones(ctx, input.memex as string | undefined);
  if (input.owner === undefined) throw new ValidationError("owner names a person by email.");
  const people = await peopleByEmail(memexId, input);
  const tag = await tagChoice(memexId, input.tag);
  const created = await createMilestone(reqCtx(ctx), memexId, {
    title: input.title as string,
    ownerUserId: people.ownerUserId as string,
    assigneeUserIds: people.assigneeUserIds ?? [],
    ...(input.target !== undefined ? { targetDate: input.target as string | null } : {}),
    tag,
  });
  ctx.recordTargetDoc?.(memexId, created.id);
  const slugs = await memexSlugsById(memexId);
  if (!slugs) throw new NotFoundError("Memex not found");
  const joined = created.joinedSpecHandles.map((h) => specRef(slugs, h));
  // spec-666 t-4 (ac-4): the milestone's page, under the ref line. Post-commit [per
  // std-53]: a failed URL read drops the line, never the create.
  const link = await createdPageLink(ctx, memexId, (base) => docUrl(base, "milestone", created.handle));
  return (
    `ref: ${msRef(slugs, created.handle)} created "${created.title}" in Plan, bound to the tag ${formatTag(created.tag)}.` +
    link +
    (joined.length > 0 ? `\nAlready carrying the tag, so in the milestone: ${joined.join(", ")}` : "")
  );
};

/** The fields `update` passes through, emails turned into user ids. `stage` rides
 *  through on purpose: the service refuses it with the one sentence that says why. */
async function updatePatch(memexId: string, input: Record<string, unknown>): Promise<MilestoneUpdate> {
  const people = await peopleByEmail(memexId, input);
  return {
    ...(input.title !== undefined ? { title: input.title as string } : {}),
    ...people,
    ...(input.target !== undefined ? { targetDate: input.target as string | null } : {}),
    ...(input.references !== undefined ? { references: input.references as MilestoneReference[] } : {}),
    ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision as number } : {}),
  };
}

const updateVerb: VerbHandler = async (input, ctx) => {
  const ref = parseMilestoneRef(input.ref, "ref");
  const memexId = await openMilestones(ctx, `${ref.namespace}/${ref.memex}`);
  const patch =
    input.stage !== undefined
      ? ({ stage: input.stage } as unknown as MilestoneUpdate)
      : await updatePatch(memexId, input);
  const updated = await updateMilestone(reqCtx(ctx), memexId, ref.docHandle, patch);
  ctx.recordTargetDoc?.(memexId, updated.id);
  const what = updated.changed.length > 0 ? `updated: ${updated.changed.join(", ")}` : "unchanged: every value given was already set";
  return `ref: ${msRef(ref, updated.handle)} ${what}. Now at revision ${updated.revision}.`;
};

const minute = (at: Date) => `${new Date(at).toISOString().slice(0, 16)}Z`;

/** `+spec-12, −spec-9`, or null when the set did not change. */
function coversDiff(c: CoversChange): string | null {
  const parts = [...c.added.map((h) => `+${h}`), ...c.removed.map((h) => `−${h}`)];
  return parts.length > 0 ? parts.join(", ") : null;
}

/** The reply to `covers`: the resulting set, what changed, and any linked Spec that has left. */
function coversLines(acRef: string, slugs: Slugs, c: CoversChange): string[] {
  const diff = coversDiff(c);
  const head = diff
    ? `ref: ${acRef} covering Specs set (${c.specs.length}): ${diff}`
    : `ref: ${acRef} covering Specs unchanged (${c.specs.length}): already exactly these Specs.`;
  const left = c.specs.filter((sp) => !sp.member).map((sp) => sp.handle);
  const { kept, omitted } = boundRenderedList(
    c.specs.map((sp) => `- ref: ${specRef(slugs, sp.handle)} "${sp.title}"${sp.member ? "" : " · left the milestone"}`),
    { reservedChars: head.length + 400 },
  );
  return [
    head,
    ...(c.specs.length === 0 ? ["No covering Specs."] : kept),
    ...(omitted > 0 ? [`… ${omitted} more not shown.`] : []),
    ...(left.length > 0 ? [`Left the milestone, still linked: ${left.join(", ")}`] : []),
  ];
}

function evidenceLine(acRef: string, n: EvidenceNoteAdded): string {
  return `ref: ${acRef} evidence note added by ${n.by}, ${minute(n.at)}: "${n.body}"`;
}

/**
 * A Spec ref's handle in this Memex: a covering Spec (ac) or a Spec to pause with the
 * milestone (pause, unpause). A Spec of another Memex is the same not-found an absent or
 * archived one gets from the service (s-3 Security, std-7): the reply never says whether
 * a ref names something elsewhere.
 */
function coveringSpecHandle(raw: unknown, argName: string, slugs: Slugs): string {
  if (typeof raw !== "string" || raw.length === 0) throw new ValidationError(`${argName} must be a canonical Spec ref.`);
  assertRefNotUuid(raw, argName);
  const parsed = parseRef(raw);
  if (!parsed.ok) throw new ValidationError(`Invalid ${argName} ${quoted(raw)}: ${parsed.reason}`);
  const { ref } = parsed;
  if (ref.docType !== "specs" || ref.child) throw new ValidationError(`${argName} must be a Spec ref; got ${quoted(raw)}.`);
  if (ref.namespace !== slugs.namespace || ref.memex !== slugs.memex) {
    throw new NotFoundError(`Spec ${ref.docHandle} not found`);
  }
  return ref.docHandle;
}

/** covers / evidence on `…/milestones/ms-N/acs/ac-N`: one service call, one transaction. */
async function acEvidenceVerb(
  input: Record<string, unknown>,
  ctx: ToolCtx,
  ref: ParsedRef,
  memexId: string,
): Promise<string> {
  if (!ref.child) {
    throw new ValidationError(
      "covers and evidence act on one milestone AC: pass its ref, `…/milestones/ms-N/acs/ac-N`, not the milestone's.",
    );
  }
  if (input.statement !== undefined) {
    throw new ValidationError(
      "Send statement on its own, or covers and evidence on their own: one `ac` call edits either the AC's words or its evidence.",
    );
  }
  if (input.covers !== undefined && !Array.isArray(input.covers)) {
    throw new ValidationError("covers is a list of canonical Spec refs; [] clears the AC's covering Specs.");
  }
  const edit: MilestoneAcEvidenceEdit = {
    ...(Array.isArray(input.covers)
      ? { covers: input.covers.map((s, i) => coveringSpecHandle(s, `covers[${i}]`, ref)) }
      : {}),
    ...(input.evidence !== undefined ? { add: input.evidence as string } : {}),
  };
  const seq = acSeqOf({ ...ref, child: ref.child });
  const edited = await editMilestoneAcEvidence(reqCtx(ctx), memexId, ref.docHandle, seq, edit);
  ctx.recordTargetDoc?.(memexId, edited.milestoneId);
  const acRef = formatRef({ ...ref, child: { type: "acs", handle: edited.handle } });
  return [
    ...(edited.covers ? coversLines(acRef, ref, edited.covers) : []),
    ...(edited.added ? [evidenceLine(acRef, edited.added)] : []),
  ].join("\n");
}

const acVerb: VerbHandler = async (input, ctx) => {
  const ref = parseMilestoneRef(input.ref, "ref", { acs: true });
  // The switch first, before any other refusal (ac-38).
  const memexId = await openMilestones(ctx, `${ref.namespace}/${ref.memex}`);
  if (input.covers !== undefined || input.evidence !== undefined) return acEvidenceVerb(input, ctx, ref, memexId);
  if (input.statement === undefined) {
    throw new ValidationError(
      "ac takes statement (adds an AC on a milestone ref, edits one on its AC ref), or covers and evidence (on an AC ref).",
    );
  }
  const statement = input.statement as string;
  const written = ref.child
    ? await editMilestoneAc(reqCtx(ctx), memexId, ref.docHandle, acSeqOf({ ...ref, child: ref.child }), statement)
    : await addMilestoneAc(reqCtx(ctx), memexId, ref.docHandle, statement);
  ctx.recordTargetDoc?.(memexId, written.milestoneId);
  const acRef = formatRef({ ...ref, child: { type: "acs", handle: written.handle } });
  const line = `ref: ${acRef} ${ref.child ? "edited" : "added"} [${written.status}] "${written.statement}"`;
  // dec-14: new words on an accepted AC withdrew its acceptance; the reply says so.
  return "acceptanceWithdrawn" in written && written.acceptanceWithdrawn
    ? `${line}\n${ACCEPTANCE_WITHDRAWN_BY_EDIT_TEXT}`
    : line;
};

/**
 * remove-ac on `…/milestones/ms-N/acs/ac-N` (spec-608 dec-1): the page's own removal.
 * Every rule (Plan only for an agent, the reason after Start, Done refused, a removed AC
 * refused) is the service's; this names the AC and says what removal means.
 */
const removeAcVerb: VerbHandler = async (input, ctx) => {
  const ref = parseMilestoneRef(input.ref, "ref", { acs: true });
  // The switch first, before any other refusal (ac-38).
  const memexId = await openMilestones(ctx, `${ref.namespace}/${ref.memex}`);
  if (!ref.child) {
    throw new ValidationError("remove-ac removes one milestone AC: pass its ref, `…/milestones/ms-N/acs/ac-N`, not the milestone's.");
  }
  const seq = acSeqOf({ ...ref, child: ref.child });
  const removed = await removeMilestoneAc(reqCtx(ctx), memexId, ref.docHandle, seq, {
    reason: input.reason as string | null | undefined,
  });
  ctx.recordTargetDoc?.(memexId, removed.milestoneId);
  const acRef = formatRef({ ...ref, child: { type: "acs", handle: removed.handle } });
  // User text on one line, quotes defused, so the words or the reason can never fake a line.
  const why = removed.removalReason ? ` · reason: ${quoted(removed.removalReason)}` : "";
  return [
    `ref: ${acRef} removed ${quoted(removed.statement)}${why}.`,
    "It no longer counts toward Done. Nothing is deleted: the record keeps what it said, who removed it, when and why, and its number is never reused.",
  ].join("\n");
};

/**
 * measure on `…/milestones/ms-N/acs/ac-N` (spec-692 t-4): set the behaviour's measure, or
 * change its target or window with a reason. The service holds every rule; this names the
 * behaviour, says what was set and points at the numbers.
 */
const measureVerb: VerbHandler = async (input, ctx) => {
  const ref = parseMilestoneRef(input.ref, "ref", { acs: true });
  // The switch first, before any other refusal (ac-38).
  const memexId = await openMilestones(ctx, `${ref.namespace}/${ref.memex}`);
  if (!ref.child) {
    throw new ValidationError("measure sets one behaviour's measure: pass its milestone AC ref, `…/milestones/ms-N/acs/ac-N`, not the milestone's.");
  }
  const seq = acSeqOf({ ...ref, child: ref.child });
  const m = (input.measure ?? {}) as { eventKey?: unknown; target?: unknown; windowDays?: unknown };
  const written = await setBehaviourMeasure(reqCtx(ctx), memexId, ref.docHandle, seq, {
    eventKey: m.eventKey,
    target: m.target,
    windowDays: m.windowDays,
    reason: input.reason,
  });
  ctx.recordTargetDoc?.(memexId, written.outcomeId);
  const acRef = formatRef({ ...ref, child: { type: "acs", handle: written.handle } });
  const msRefText = formatRef({ ...ref, child: undefined });
  const was = written.previous ? ` (was target ${written.previous.target} in ${written.previous.windowDays} days)` : "";
  return [
    `ref: ${acRef} measure ${written.act} on ${quoted(written.statement)}${was}.`,
    measureLine(written.measure, true),
    written.act === "set"
      ? `Events with the key ${written.measure.eventKey} are counted from now on: a sender posts them to the Memex's Outcome events address with a sending key. The event key cannot change; the target and window can, each time with a reason.`
      : "Counts already stored are kept; the window applies from the next read.",
    `Read the numbers: get({ ref: "${msRefText}", view: "measures" }).`,
  ].join("\n");
};

const orderVerb: VerbHandler = async (input, ctx) => {
  const ref = parseMilestoneRef(input.ref, "ref");
  const memexId = await openMilestones(ctx, `${ref.namespace}/${ref.memex}`);
  if (!Array.isArray(input.specs)) {
    throw new ValidationError("specs is the milestone's full list of not-Done Spec refs, in the new order.");
  }
  const handles = input.specs.map((s, i) => handleInMemex(s, `specs[${i}]`, ref, "specs"));
  const ordered = await reorderMilestoneSpecs(reqCtx(ctx), memexId, ref.docHandle, handles);
  ctx.recordTargetDoc?.(memexId, ordered.id);
  const head =
    `ref: ${msRef(ref, ordered.handle)} order of work set: ${ordered.order.length} Specs, ` +
    `${ordered.moved.length} moved (each kept within the board places the milestone already held).`;
  const { kept, omitted } = boundRenderedList(
    ordered.order.map((h, i) => `${i + 1}. ${specRef(ref, h)}`),
    { reservedChars: head.length + 120 },
  );
  return [head, ...kept, ...(omitted > 0 ? [`… ${omitted} more not shown.`] : [])].join("\n");
};

function rankTarget(input: Record<string, unknown>, slugs: Slugs): RankTarget {
  const given = (["top", "before", "after"] as const).filter((k) => input[k] !== undefined);
  if (given.length !== 1) throw new ValidationError("rank takes exactly one of top, before or after.");
  if (given[0] === "top") {
    if (input.top !== true) throw new ValidationError("top must be true.");
    return { top: true };
  }
  const handle = handleInMemex(input[given[0]], given[0], slugs, "milestones");
  return given[0] === "before" ? { before: handle } : { after: handle };
}

const rankVerb: VerbHandler = async (input, ctx) => {
  const ref = parseMilestoneRef(input.ref, "ref");
  const memexId = await openMilestones(ctx, `${ref.namespace}/${ref.memex}`);
  const where = rankTarget(input, ref);
  const ranked = await rankMilestone(reqCtx(ctx), memexId, ref.docHandle, where);
  ctx.recordTargetDoc?.(memexId, ranked.id);
  const moved = ranked.from === ranked.to ? `already at #${ranked.to}; nothing moved` : `ranked #${ranked.from} → #${ranked.to}`;
  return `ref: ${msRef(ref, ranked.handle)} ${moved}. Its Specs keep their board places.`;
};

const archiveVerb: VerbHandler = async (input, ctx) => {
  const ref = parseMilestoneRef(input.ref, "ref");
  const memexId = await openMilestones(ctx, `${ref.namespace}/${ref.memex}`);
  // The reason is required: the service refuses a missing or blank one (spec-599 ac-10).
  const archived = await archiveMilestone(reqCtx(ctx), memexId, ref.docHandle, input.reason as string | undefined);
  const ms = msRef(ref, archived.handle);
  return (
    `ref: ${ms} archived, its tag with it. Its record, history and Specs are kept; it is read-only until restored. ` +
    `Find it with list({ of: 'milestones', archived: true }); bring it back with milestone(verb: 'restore', ref: "${ms}", reason).`
  );
};

/** spec-599 t-3 (dec-5): restore an archived milestone, with its tag, at the bottom of the ranking. */
const restoreVerb: VerbHandler = async (input, ctx) => {
  const ref = parseMilestoneRef(input.ref, "ref");
  const memexId = await openMilestones(ctx, `${ref.namespace}/${ref.memex}`);
  const restored = await restoreMilestone(reqCtx(ctx), memexId, ref.docHandle, input.reason as string | undefined);
  ctx.recordTargetDoc?.(memexId, restored.id);
  const where = restored.position === null ? "with the Done milestones" : `at #${restored.position}, the bottom of the ranking`;
  return `ref: ${msRef(ref, restored.handle)} restored in ${stageLabel(restored.stage)}, ${where}, with its tag.`;
};

// ── pause / unpause (spec-592 dec-5, dec-6) ─────────────────────────────────

const PAUSE_WORDS = MILESTONE_PAUSE_PROSE;

/** `specs` as handles in this Memex; undefined when absent (nothing is paused by default). */
function pauseSpecsArg(raw: unknown, slugs: Slugs): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new ValidationError("specs is a list of canonical Spec refs, members of the milestone.");
  return raw.map((s, i) => coveringSpecHandle(s, `specs[${i}]`, slugs));
}

/** A heading and its Spec refs, one per line; nothing when the list is empty. */
function specList(slugs: Slugs, heading: string, handles: readonly string[]): string[] {
  return handles.length > 0 ? [heading, ...handles.map((h) => `- ref: ${specRef(slugs, h)}`)] : [];
}

/**
 * The lead line, the lists, then the lines that must survive the budget (the ask, the way
 * to end the pause). The lists are bounded with a counted marker; the tail never is.
 */
function pauseReply(head: string, lists: string[], tail: string[]): string {
  const reserved = head.length + tail.join("\n").length + 240;
  const { kept, omitted } = boundRenderedList(lists, { reservedChars: reserved });
  return [head, ...kept, ...(omitted > 0 ? [`… ${omitted} more not shown.`] : []), ...tail].join("\n");
}

/** dec-6 / ac-17: the Specs it could still pause, with the ask; or that there are none. */
function offerLines(slugs: Slugs, ms: string, act: MilestonePauseAct): { list: string[]; tail: string[] } {
  if (act.unpausedSpecs.length === 0) return { list: [], tail: [PAUSE_WORDS.nothingToOffer] };
  return {
    list: specList(slugs, PAUSE_WORDS.notPausedHead(act.unpausedSpecs.length), act.unpausedSpecs),
    tail: [PAUSE_WORDS.askBeforePausing(ms)],
  };
}

/** A re-pause writes a new row after the pause's start, which it keeps (dec-3). */
function isRePause(act: MilestonePauseAct): boolean {
  if (act.event === null || act.pausedAt === null) return false;
  return new Date(act.event.at).getTime() > new Date(act.pausedAt).getTime();
}

const pauseVerb: VerbHandler = async (input, ctx) => {
  const ref = parseMilestoneRef(input.ref, "ref");
  // The switch first, before any other refusal (ac-29).
  const memexId = await openMilestones(ctx, `${ref.namespace}/${ref.memex}`);
  const specs = pauseSpecsArg(input.specs, ref);
  const act = await pauseMilestone(memexId, ref.docHandle, { reason: input.reason, specs }, reqCtx(ctx));
  ctx.recordTargetDoc?.(memexId, act.id);
  const ms = msRef(ref, act.handle);
  const offer = offerLines(ref, ms, act);
  const lists = [
    ...specList(ref, PAUSE_WORDS.pausedWith(act.specs.length), act.specs),
    ...specList(ref, PAUSE_WORDS.skippedOnPause(act.skipped.length), act.skipped),
    ...offer.list,
  ];
  const head = isRePause(act) ? PAUSE_WORDS.alreadyPaused(ms) : PAUSE_WORDS.paused(ms);
  return pauseReply(head, lists, [...offer.tail, PAUSE_WORDS.endPause(ms)]);
};

/**
 * The Specs paused with the milestone's current pause and still paused, read before an
 * unpause so the reply can name the ones it leaves paused. [] when it is not paused or can't
 * be read: the unpause then raises its own refusal, in the service's words.
 */
async function pausedWithIt(memexId: string, handle: string): Promise<readonly string[]> {
  try {
    const head = await findMilestone(memexId, handle, { includeArchived: true });
    return (await getMilestone(memexId, head.id))?.paused?.specs ?? [];
  } catch {
    return [];
  }
}

const unpauseVerb: VerbHandler = async (input, ctx) => {
  const ref = parseMilestoneRef(input.ref, "ref");
  const memexId = await openMilestones(ctx, `${ref.namespace}/${ref.memex}`);
  const specs = pauseSpecsArg(input.specs, ref);
  const before = await pausedWithIt(memexId, ref.docHandle);
  const act = await unpauseMilestone(memexId, ref.docHandle, { reason: input.reason, specs }, reqCtx(ctx));
  // An archived milestone's unpause names it too; the seat gives an archived one no footer.
  ctx.recordTargetDoc?.(memexId, act.id);
  const ms = msRef(ref, act.handle);
  const lists = [
    ...specList(ref, PAUSE_WORDS.unpausedWith(act.specs.length), act.specs),
    ...specList(ref, PAUSE_WORDS.skippedOnUnpause(act.skipped.length), act.skipped),
  ];
  // Neither the milestone nor any Spec changed: the spec-589 no-op shape, and said so.
  if (act.event === null && act.specs.length === 0) return pauseReply(PAUSE_WORDS.notPaused(ms), lists, []);
  if (act.event === null) return pauseReply(PAUSE_WORDS.notPausedSpecsChanged(ms), lists, []);
  // ac-17's mirror: the Specs paused with it that this act left paused, and that ending
  // their pauses is the person's call too. Said only when there are some.
  const stillPaused = before.filter((h) => !act.specs.includes(h));
  const still = specList(ref, PAUSE_WORDS.stillPausedHead(stillPaused.length), stillPaused);
  return pauseReply(PAUSE_WORDS.unpaused(ms), [...lists, ...still], still.length > 0 ? [PAUSE_WORDS.unpauseThemAsk(ms)] : []);
};

// ── reason (spec-593 t-4, dec-5) ────────────────────────────────────────────

const SPEC_HANDLE = /^spec-[1-9][0-9]*$/;

/** The Spec a `reason` names: its handle, or its canonical ref in this Memex (another Memex's is not-found, std-7). */
function reasonSpecHandle(raw: unknown, slugs: Slugs): string {
  if (typeof raw === "string" && raw.length > REF_ARG_MAX) throw new ValidationError(`spec is at most ${REF_ARG_MAX} characters.`);
  if (typeof raw === "string" && SPEC_HANDLE.test(raw)) return raw;
  return coveringSpecHandle(raw, "spec", slugs);
}

/** What a `reason` answers: a Spec's change (`spec`) or a need section's edit (`section`), exactly one. */
function reasonTarget(input: Record<string, unknown>): "spec" | "section" {
  const given = (["spec", "section"] as const).filter((k) => input[k] !== undefined && input[k] !== null && input[k] !== "");
  if (given.length === 1) return given[0];
  throw new ValidationError(
    "reason takes exactly one of spec (the Spec whose change you are explaining, 'spec-N' or its canonical ref) " +
      "or section (the need section whose edit you are explaining, 's-N' or its canonical ref).",
  );
}

/** The reason itself: required, plain text, capped (cleanMoveReason), refused before any read (std-53 cl-9). */
function requiredReason(raw: unknown): string {
  const reason = cleanMoveReason(raw);
  if (reason === null) {
    throw new ValidationError("Say why: reason is the plain-text reason for the change, and it cannot be blank.");
  }
  return reason;
}

/** That Spec's one pending change: a live Spec's by id first, else a deleted one's by its handle snapshot. */
function pendingOfSpec(pending: readonly PendingChange[], handle: string): PendingChange | undefined {
  const named = pending.filter((p) => p.specHandle === handle);
  return named.find((p) => p.specId !== null) ?? named[0];
}

/**
 * Nothing pending for the Spec: the not-found when the Spec is not in this Memex (the
 * resolver's own, std-7), otherwise a refusal that says where to look. An archived Spec
 * exists (its archive stub is how the resolver says so).
 */
async function nothingPending(ctx: ToolCtx, ref: ParsedRef, milestoneHandle: string, handle: string): Promise<never> {
  try {
    await resolveRefArg(ctx, specRef(ref, handle), "spec");
  } catch (err) {
    if (!(err instanceof ArchivedDocError)) throw err;
  }
  throw new ValidationError(
    `Nothing on ${milestoneHandle} needs a reason for ${handle}: only a change made after Start and not yet explained does ` +
      `(the Spec left, moved out, joined or was archived). A need section's edit is answered with section: "s-N" instead. ` +
      `get({ ref: "${msRef(ref, milestoneHandle)}" }) lists the ones that do.`,
  );
}

const SECTION_HANDLE = /^s-[0-9]+$/;
// Bounded as BOUNDED_AC_HANDLE: a longer number is the not-found, never a database error.
const BOUNDED_SECTION_HANDLE = /^s-[1-9][0-9]{0,8}$/;

function sectionNotFound(handle: string, milestoneHandle: string): NotFoundError {
  return new NotFoundError(`Need section ${oneLine(handle)} not found on ${milestoneHandle}`);
}

/** A need section a `reason` names, resolved: its id (what a pending need edit carries), `s-N` and its canonical ref. */
interface ReasonSection {
  id: string;
  handle: string;
  ref: string;
}

/**
 * The canonical ref of the need section `raw` names on milestone `milestoneHandle`: `s-N`,
 * or the section's own canonical ref. Another Memex's is the not-found (std-7); another
 * milestone's section is refused by name, so a reason never lands on the wrong milestone.
 */
function needSectionRef(raw: unknown, ref: ParsedRef, milestoneHandle: string): string {
  if (typeof raw !== "string") throw new ValidationError("section is the need section's 's-N' or its canonical ref.");
  if (raw.length > REF_ARG_MAX) throw new ValidationError(`section is at most ${REF_ARG_MAX} characters.`);
  if (SECTION_HANDLE.test(raw)) {
    if (!BOUNDED_SECTION_HANDLE.test(raw)) throw sectionNotFound(raw, milestoneHandle);
    return `${msRef(ref, milestoneHandle)}/sections/${raw}`;
  }
  assertRefNotUuid(raw, "section");
  const parsed = parseRef(raw);
  if (!parsed.ok) throw new ValidationError(`Invalid section ${quoted(raw)}: ${parsed.reason}`);
  const s = parsed.ref;
  if (s.namespace !== ref.namespace || s.memex !== ref.memex) throw new NotFoundError(`Section ${quoted(raw)} not found`);
  if (s.docType !== "milestones" || s.child?.type !== "sections") {
    throw new ValidationError(`section must be a need section, 's-N' or \`…/milestones/ms-N/sections/s-N\`; got ${quoted(raw)}.`);
  }
  if (s.docHandle !== milestoneHandle) {
    throw new ValidationError(
      `section ${quoted(raw)} is a section of ${s.docHandle}, not of ${milestoneHandle}: name a need section of the milestone in ref.`,
    );
  }
  if (!BOUNDED_SECTION_HANDLE.test(s.child.handle)) throw sectionNotFound(s.child.handle, milestoneHandle);
  return formatRef(s);
}

/** The need section, resolved through the ref resolver: a deleted one too, since its deletion may be the edit asking. */
async function reasonSection(ctx: ToolCtx, raw: unknown, ref: ParsedRef, milestoneHandle: string): Promise<ReasonSection> {
  const sectionRef = needSectionRef(raw, ref, milestoneHandle);
  const resolved = await resolveRefArg(ctx, sectionRef, "section");
  if (resolved.entity.kind !== "section") throw new ValidationError(`section must name a need section; got ${quoted(String(raw))}.`);
  return { id: resolved.entity.row.id, handle: `s-${resolved.entity.row.seq}`, ref: sectionRef };
}

function nothingPendingForSection(ref: ParsedRef, milestoneHandle: string, section: ReasonSection): never {
  throw new ValidationError(
    `Nothing on ${milestoneHandle} needs a reason for need section ${section.handle}: only its latest edit made after Start ` +
      `and not yet explained does. get({ ref: "${msRef(ref, milestoneHandle)}" }) lists the ones that do.`,
  );
}

/** What a pending change was, by its Spec or by its need section, as the reply names it. */
function changeWhat(ref: ParsedRef, change: PendingChange, section: ReasonSection | null): string {
  if (change.section && section) {
    return `need section ${quoted(change.section.title)} ${pendingWhat(change.kind)} (ref: ${section.ref})`;
  }
  return `${specRef(ref, change.specHandle)} ${pendingWhat(change.kind)}`;
}

const reasonVerb: VerbHandler = async (input, ctx) => {
  const ref = parseMilestoneRef(input.ref, "ref");
  // The read + write gate and the switch first: a non-member or read-only caller is
  // refused before anything is read (ac-19).
  const memexId = await openMilestones(ctx, `${ref.namespace}/${ref.memex}`);
  const why = requiredReason(input.reason);
  const target = reasonTarget(input);
  const handle = target === "spec" ? reasonSpecHandle(input.spec, ref) : null;
  // An archived milestone is read, then refused as every write on it is (spec-599 c-20).
  const m = await findMilestone(memexId, ref.docHandle, { includeArchived: true });
  if (m.archived) throw milestoneArchived(m.handle);
  const section = target === "section" ? await reasonSection(ctx, input.section, ref, m.handle) : null;
  const pending = (await readPendingReasons(memexId, [m.id])).get(m.id) ?? [];
  const change = section ? pending.find((p) => p.section?.id === section.id) : pendingOfSpec(pending, handle as string);
  if (!change) {
    return section ? nothingPendingForSection(ref, m.handle, section) : nothingPending(ctx, ref, m.handle, handle as string);
  }
  const added = await addScopeChangeReason(reqCtx(ctx), memexId, m.handle, change.eventId, why);
  ctx.recordTargetDoc?.(memexId, m.id);
  // User text on one line, quotes defused, so a reason or a name can never fake a line of the reply.
  const by = added.event.reasonAddedByName ? ` (added by ${oneLine(added.event.reasonAddedByName)}, from a coding agent)` : "";
  const left = pending.length - 1;
  return [
    `ref: ${msRef(ref, m.handle)} reason given: ${changeWhat(ref, change, section)} · reason: ${quoted(added.event.reason ?? why)}${by}.`,
    ...(added.paired ? [`The same reason is on ${added.paired.milestone.handle}, where ${handle} joined: it was a move.`] : []),
    left > 0
      ? `${left} more ${left === 1 ? "change" : "changes"} on ${m.handle} still ${left === 1 ? "needs" : "need"} a reason: get({ ref: "${msRef(ref, m.handle)}" }) lists them.`
      : `Nothing else on ${m.handle} needs a reason.`,
  ].join("\n");
};

const MILESTONE_VERBS: Readonly<Record<Verb, VerbHandler>> = {
  create: createVerb,
  update: updateVerb,
  ac: acVerb,
  "remove-ac": removeAcVerb,
  measure: measureVerb,
  restore: restoreVerb,
  order: orderVerb,
  rank: rankVerb,
  archive: archiveVerb,
  pause: pauseVerb,
  unpause: unpauseVerb,
  reason: reasonVerb,
};

// ── The tool ────────────────────────────────────────────────────────────────

const REFERENCE_SCHEMA = z.object({
  kind: z.enum(MILESTONE_REFERENCE_KINDS),
  label: z.string(),
  url: z.string(),
  note: z.string().optional(),
});

export const milestonesTools: ToolSpec[] = [
  {
    name: "milestone",
    annotations: { title: "Milestone", readOnlyHint: false, destructiveHint: false },
    // spec-598 (ac-23, issue-1): leads with what a milestone is and the topic, because this
    // is the first milestone text an agent reads, and stays within Claude Code's 2 KB
    // description cap (guidance/README.md) — it was 2,821 characters, so its tail was never
    // delivered. The depth the trim removed lives in get_information(topic='milestones').
    description:
      "A milestone is one business outcome delivered by several Specs. What it is for, and when to make one: get_information(topic='milestones'). A Spec is in a milestone when it carries the milestone's tag, so it joins with spec(verb: \"update\") tags. Read with list({ of: \"milestones\" }) and get on its ref (views: history, burnup, prompt) or measures. Writes, by verb:\n" +
      "  - **create** (memex, title, owner, tag; assignees?, target?): a new milestone in Plan, ranked last. `tag` is a new value in the milestone tag group, or one of its tags no other milestone holds.\n" +
      "  - **update** (ref; title, owner, assignees, target, references, expectedRevision): lists replace, so pass the Revision you read; target null clears it (refused once started). No stage change.\n" +
      "  - **ac** (ref, statement): a milestone ref adds an AC; an AC ref edits it, and new words on an accepted AC withdraw its acceptance. On an AC ref instead: `covers` (Spec refs) replaces the Specs that cover it; `evidence` appends a note. Refused once Done.\n" +
      "  - **remove-ac** (ref: an AC ref; reason?): removes it, its record kept. Plan only: once started, a person removes it on the milestone page, so hand it to them.\n" +
      "  - **measure** (AC ref, measure; reason?): sets its measure; a change needs a reason.\n" +
      "  - **order** (ref, specs): the FULL list of not-Done Spec refs, in the new order.\n" +
      "  - **rank** (ref; one of top: true, before, after another milestone ref).\n" +
      "  - **archive** (ref, reason): archives it and its tag, read-only. **restore** (ref, reason) brings it back.\n" +
      "  - **pause** / **unpause** (ref, reason; specs?): beside its stage; stops no agent call. `specs` pauses member Specs too (the person's decision).\n" +
      "  - **reason** (ref, spec or section, reason): answers a started milestone's pending change for that Spec, or that need section's edit (get lists them).\n" +
      "Starting, signing off or going back, accepting or withdrawing ACs, removing evidence, marking done and reopening are for people, on the milestone page: no verb does them. With Milestones off, every verb is refused.",
    schema: {
      verb: z.enum(VERBS).describe("create | update | ac | order | rank | archive | pause | unpause | reason | remove-ac | restore | measure."),
      memex: z.string().optional().describe(`create: ${MEMEX_DESC}`),
      ref: z
        .string()
        .optional()
        .describe(
          "Canonical milestone ref, `<ns>/<mx>/milestones/ms-N`, NOT a UUID. ac also takes a milestone AC ref, `…/milestones/ms-N/acs/ac-N`, to edit that AC; remove-ac and measure take only an AC ref. Every verb but create.",
        ),
      title: z.string().optional().describe("create (required), update: the milestone's name, plain text."),
      owner: z.string().optional().describe("create (required), update: the owner's email. They must be a member of the Memex's org."),
      assignees: z
        .array(z.string())
        .max(MAX_ASSIGNEES)
        .optional()
        .describe("create, update: the assignees' emails. On update the list replaces the current one; [] clears it."),
      target: z
        .string()
        .nullable()
        .optional()
        .describe("create, update: the target date, YYYY-MM-DD (a calendar date in GMT). update: null clears it, refused once started."),
      tag: z
        .object({ kind: z.enum(["new", "existing"]), value: z.string() })
        .optional()
        .describe(
          'create (required): { kind: "new", value: "<value>" } creates that tag in the milestone tag group; { kind: "existing", value: "<group>::<value>" } binds an existing tag of the group.',
        ),
      references: z
        .array(REFERENCE_SCHEMA)
        .optional()
        .describe(
          `update: the whole list of references, each {kind, label, url, note?}. kind: ${MILESTONE_REFERENCE_KINDS.join(" | ")}; url http(s) only; label and note are plain text.`,
        ),
      expectedRevision: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe(
          "update: the Revision a get of the milestone showed. Send it with assignees or references: if someone changed the milestone since, the update is refused and nothing is written — get it again and re-apply your change.",
        ),
      statement: z
        .string()
        .optional()
        .describe("ac: the milestone AC's statement (adds on a milestone ref, edits on an AC ref). Not sent with covers or evidence."),
      covers: z
        .array(z.string())
        .max(MILESTONE_AC_COVERS_MAX)
        .optional()
        .describe(
          `ac, on a milestone AC ref: canonical Spec refs that cover the AC, at most ${MILESTONE_AC_COVERS_MAX}. REPLACES the current set ([] clears it); each Spec must carry the milestone's tag.`,
        ),
      evidence: z
        .string()
        .optional()
        .describe(
          `ac, on a milestone AC ref: one evidence note to append, plain text with http(s) links, at most ${MILESTONE_AC_EVIDENCE_MAX} characters. Attributed to you; never edited.`,
        ),
      measure: z
        .object({
          eventKey: z.string().optional(),
          target: z.number().int().optional(),
          windowDays: z.number().int().optional(),
        })
        .optional()
        .describe(
          `measure (required), on a milestone AC ref: { eventKey, target, windowDays }. eventKey is the event counted (e.g. signup.completed), fixed once set; target is a number of distinct people; windowDays is 1 to ${OUTCOME_MEASURE_WINDOW_DAYS_MAX}. A first measure takes all three; a change takes target and/or windowDays. ` +
          "Before setting one, propose a measure for each AC that describes something people do, show the person the proposals and wait for their go-ahead. " +
          "Confirm each event key with them, because it is permanent and a measure counts only events posted with that exact key; when you do not know which events are sent, or under what names, ask.",
        ),
      specs: z
        .array(z.string())
        .max(MAX_PLACED)
        .optional()
        .describe(
          `order (required): canonical Spec refs, the milestone's full list of not-Done Specs in the new order. pause, unpause: canonical refs of member Specs to pause or unpause with the milestone, at most ${MILESTONE_PAUSE_SPECS_MAX}; name them only with the person's go-ahead.`,
        ),
      spec: z
        .string()
        .max(REF_ARG_MAX)
        .optional()
        .describe("reason: the Spec whose change you are explaining, 'spec-N' or its canonical ref. Send it or section, not both. Never an event id."),
      section: z
        .string()
        .max(REF_ARG_MAX)
        .optional()
        .describe(
          "reason: the need section whose edit you are explaining, 's-N' or its canonical ref `…/milestones/ms-N/sections/s-N`, as get on the milestone lists it. Send it or spec, not both. Never an event id.",
        ),
      top: z.boolean().optional().describe("rank: true moves the milestone to the top."),
      before: z.string().optional().describe("rank: the milestone ref to move directly before."),
      after: z.string().optional().describe("rank: the milestone ref to move directly after."),
      reason: z
        .string()
        .optional()
        .describe(
          `archive, restore (required): why, kept on the record. pause, unpause (required): why, at most ${PAUSE_REASON_MAX_LENGTH} characters, kept on the milestone's record with your name. reason (required): why the Spec's change or the need edit happened, plain text, at most ${MILESTONE_MOVE_REASON_MAX} characters. remove-ac: why, kept on the record, at most ${MILESTONE_AC_REMOVAL_REASON_MAX} characters. measure: required to change a target or window, at most ${OUTCOME_MEASURE_REASON_MAX} characters.`,
        ),
      stage: z
        .string()
        .optional()
        .describe(
          "Not accepted. update refuses a stage change: a person starts, signs off, marks done and reopens a milestone, on its page.",
        ),
      verbose: VERBOSE_FIELD,
    },
    // Dispatch on the verb explicitly, so no fall-through branch is a write.
    async handler(input, ctx) {
      // std-10: a UUID ref is refused first, whatever the verb (create takes none).
      if (typeof input.ref === "string") assertRefNotUuid(input.ref);
      const verb = input.verb as Verb;
      const run = (VERBS as readonly string[]).includes(verb) ? MILESTONE_VERBS[verb] : undefined;
      if (!run) {
        throw new ValidationError(`Unknown verb ${JSON.stringify(input.verb)} for \`milestone\`. Verbs: ${VERBS.join(", ")}.`);
      }
      assertArgsForVerb(verb, input);
      return run(input, ctx);
    },
  },
];
