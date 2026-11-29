// spec-423 t-2 — the forced facet ballot (dec-5), cast on create_task AND
// decision(verb: "resolve"). Validation + storage for the consume side.
//
// CRITICAL (dec-9 / spec-340 dec-8): the vocabulary is read via facet-vocab.ts
// (NO-LLM), NEVER facet-classifier.ts — the classifier engine must stay off every
// request/write path (the facet-classifier-no-request-path regression guard).
//
// A ballot is a COMPLETE boolean verdict over the owner's live vocabulary: an
// explicit true/false for EACH facet, or `none:true` for honest no-facet work.
// dec-5 forces it on BOTH nouns (decisions are the more reliably-created hook).
// Invalid ballots are rejected back to the agent with the vocabulary re-handed.
// Writes route through mutate() so the task/decision card refetches its pills
// (dec-7 reverses spec-340's inert-phase bus allowlist).

import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/connection.js";
import { taskFacetBallots, decisionFacetBallots } from "../db/schema.js";
import { ValidationError } from "../types/errors.js";
import { resolveActorColumns } from "./actor.js";
import { mutate, type RequestCtx } from "./mutate.js";
import { vocabForMemex, type VocabFacet } from "./facet-vocab.js";

export interface BallotInput {
  /** Complete boolean map keyed on each facet's stable slug. */
  verdict: Record<string, boolean>;
  /** Explicit "this work governs no facet" (honest no-facet work). */
  none: boolean;
}

export type BallotReason = "empty" | "contradiction" | "incomplete" | "unknown_key";

export type BallotCheck = { ok: true } | { ok: false; reason: BallotReason; message: string };

function reHand(vocab: VocabFacet[], lead: string): string {
  const slugs = vocab.map((f) => f.key).join(", ");
  const verdictShape = vocab.map((f) => `"${f.key}": true|false`).join(", ");
  return (
    // spec-657 dec-2: name both shapes that pass, so the retry is the right one.
    `${lead} Re-submit a COMPLETE ballot: none:true for legitimate no-facet work — ` +
    `{none: true, verdict: {}} is complete on its own — or, once any facet is marked true, ` +
    `an explicit true/false verdict on every facet [${slugs}]; a list of only the true facets is refused. ` +
    // The exact argument, with this Memex's own slugs, so it can be filled in rather
    // than reconstructed from prose.
    `Send exactly \`facetBallot: { none: false, verdict: { ${verdictShape} } }\`, ` +
    `or \`facetBallot: { none: true, verdict: {} }\` for no-facet work. ` +
    `Call the \`facets\` tool (verb 'list') to re-read the vocabulary.`
  );
}

/**
 * Validate a ballot against the owner's vocabulary (dec-5). Rejects, in order:
 *   • UNKNOWN_KEY  — a verdict key that is not in the live vocabulary,
 *   • CONTRADICTION — none:true alongside a facet marked true,
 *   • EMPTY        — nothing adjudicated (no none, no verdict),
 *   • INCOMPLETE   — a live facet left un-adjudicated (exhaustiveness is the point),
 *   • EMPTY-verdict — every facet false but none:true not set (set none to be explicit).
 */
export function validateBallot(input: BallotInput, vocab: VocabFacet[]): BallotCheck {
  const verdict = input.verdict ?? {};
  const none = input.none === true;
  const slugs = vocab.map((f) => f.key);
  const slugSet = new Set(slugs);

  // An empty vocabulary is vacuously complete — there is nothing to adjudicate, so
  // no ballot is required (a Memex whose owner has no facet vocabulary yet, including
  // every test fixture). The forced ballot only bites where a vocabulary exists.
  if (slugs.length === 0) return { ok: true };

  // Unknown keys first — a stale/hallucinated slug means the agent is working from
  // the wrong vocabulary, so re-hand before anything else.
  const unknown = Object.keys(verdict).filter((k) => !slugSet.has(k));
  if (unknown.length > 0) {
    return {
      ok: false,
      reason: "unknown_key",
      message: reHand(vocab, `Unknown facet key(s): ${unknown.join(", ")}.`),
    };
  }

  const hasTrue = slugs.some((s) => verdict[s] === true);

  if (none && hasTrue) {
    return {
      ok: false,
      reason: "contradiction",
      message: reHand(vocab, "Contradiction: none:true cannot accompany any facet marked true."),
    };
  }
  if (!none) {
    if (Object.keys(verdict).length === 0) {
      return { ok: false, reason: "empty", message: reHand(vocab, "Empty ballot: nothing was adjudicated, not even none.") };
    }
    const missing = slugs.filter((s) => typeof verdict[s] !== "boolean");
    if (missing.length > 0) {
      return {
        ok: false,
        reason: "incomplete",
        message: reHand(vocab, `Incomplete ballot: ${missing.length} facet(s) not adjudicated (${missing.join(", ")}).`),
      };
    }
    if (!hasTrue) {
      return {
        ok: false,
        reason: "empty",
        message: reHand(vocab, "Empty verdict: every facet is false but none:true was not set — set none:true to declare no-facet work."),
      };
    }
  }
  return { ok: true };
}

/**
 * Load the owner vocab (via facet-vocab.ts, resolved through the polymorphic owner)
 * and validate a ballot against it; throw a re-handing ValidationError on an invalid
 * ballot. Returns the vocab so the caller can store without re-loading. Call this
 * BEFORE creating the task / resolving the decision, so a rejected ballot never
 * leaves an orphan row behind.
 */
export async function validateBallotForMemex(memexId: string, input: BallotInput): Promise<VocabFacet[]> {
  const vocab = await vocabForMemex(memexId);
  const check = validateBallot(input, vocab);
  if (!check.ok) throw new ValidationError(check.message);
  return vocab;
}

/** The exact argument name the ballot must arrive under. */
const BALLOT_ARG = "facetBallot";

/** Fold an argument name to its comparable core: lowercase, alphanumerics only.
 *  `facet_ballot`, `facet-ballot`, and `FacetBallot` all fold to `facetballot`. */
function normaliseArgName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * spec-499 dec-2 — the received argument that was CLEARLY meant to be the ballot but
 * arrived under a name the schema doesn't declare, or undefined if there wasn't one.
 *
 * This only ever sees anything because tool schemas are registered as loose objects
 * (dec-1, mcp/tools.ts); with the default strip the misnamed key is deleted before the
 * handler runs and is indistinguishable from a ballot that was never sent.
 */
/** spec-565 ac-15 (issue-1) — argument names observed in prod that are plainly meant as
 *  the ballot but do not fold to it. DATA, grown from telemetry — never a rule inferred
 *  from shape.
 *
 *  `facets` is here because it is not an arbitrary typo: it is the name of the tool
 *  whose whole job is to hand back the vocabulary, and whose own description ends
 *  "cast these as the facetBallot argument on create_task / create_decision". An agent
 *  following the documented procedure holds a list it just received from something
 *  called `facets`, and reaches for that word. The most predictable wrong name there is.
 *
 *  Compared on the NORMALISED form, so `Facets` and `facet-s` land here too.
 *
 *  Deliberately NOT a prefix or fuzzy rule. `startsWith("facet")` catches `facets` and
 *  would also swallow a future legitimate `facetScope` — and a false positive here does
 *  not merely mislead, it REJECTS A VALID CALL. Add observed names one at a time. */
const BALLOT_ALIASES: ReadonlySet<string> = new Set(["facets"]);

export function nearMissBallotArg(receivedArgNames: string[]): string | undefined {
  return receivedArgNames.find((name) => {
    if (name === BALLOT_ARG) return false;
    const folded = normaliseArgName(name);
    return folded === normaliseArgName(BALLOT_ARG) || BALLOT_ALIASES.has(folded);
  });
}

/** Re-handing message for a ballot that is REQUIRED but ABSENT: leads with why it
 *  failed and hands the full ballot shape + vocabulary (via reHand).
 *
 *  spec-499 dec-2 — the lead DISCRIMINATES, because "absent" covers more than one
 *  situation and the old single message named only the one the server could see:
 *    • a near-miss key arrived (`facet_ballot`) → name what came and what was expected;
 *    • nothing ballot-shaped arrived → echo the argument NAMES that did (never their
 *      values — see the disclosure note in spec-499's Architecture lens), which is what
 *      makes a drop visible as evidence rather than inferred.
 *  Per spec-499 dec-3 a near-miss is named and REJECTED, never aliased into a ballot.
 *
 *  spec-565 dec-1 adds the second half of the diagnosis: every DECLARED optional that
 *  is also absent is named, so "no optional argument was sent" is stated rather than
 *  left to be inferred from a ballot-shaped complaint.
 *
 *  spec-565 dec-2 removed the third element this doc used to describe — the
 *  stale-tool-list hint kept on the no-near-miss branch. No branch names a cause the
 *  caller cannot check; every branch ends in a call the caller can make. */
function requireLead(
  vocab: VocabFacet[],
  opts: {
    noun: "task" | "decision";
    channel?: "mcp" | "in_app_agent";
    receivedArgNames?: string[];
    /** spec-565 dec-1 — the CONTENT-bearing optional parameters the calling tool
     *  declares, handed over by the handler (this module is tool-agnostic and must
     *  stay that way: both handlers import it, so reading a tool schema from here
     *  would invert a dependency that runs one way only).
     *
     *  Excludes `verbose`: it is the universal VERBOSE_FIELD present on every tool,
     *  and naming it in a diagnosis about missing CONTENT would misdescribe the fault.
     *  Exclusion is by construction — handlers pass content optionals — not by a
     *  filter here; if this ever needs filtering, the wrong list is being passed. */
    declaredOptionals: readonly string[];
  },
): string {
  // The ballot is forced at the CREATE site for both nouns (task create / decision(verb: "create"));
  // decision(verb: "resolve") only ever VALIDATES a provided ballot, so it never reaches this
  // absent-branch. Name the create tool so the remediation points at the right call.
  const tool = opts.noun === "task" ? 'task(verb: "create")' : 'decision(verb: "create")';
  const verb = "created";
  const received = opts.receivedArgNames ?? [];
  const preamble =
    `A facet ballot is REQUIRED on every ${opts.noun} in this Memex (it has a facet vocabulary) ` +
    `— the ${opts.noun} was NOT ${verb}.`;

  const nearMiss = nearMissBallotArg(received);
  if (nearMiss) {
    return reHand(
      vocab,
      `${preamble} An argument named \`${nearMiss}\` arrived, but \`${tool}\` expects ` +
        `\`${BALLOT_ARG}\` — it was DISCARDED because the name does not match. Re-send the ` +
        `same ballot under the exact name \`${BALLOT_ARG}\`.`,
    );
  }

  // spec-565 dec-1 — name EVERY absent optional, not just the ballot.
  //
  // The 2026-09-13 incident turned on this: nine `create_task` calls arrived with only
  // ref/title/description, and the refusal described a ballot problem because that is
  // the only parameter it knew about. The caller hunted a ballot-shaped fault for 42
  // minutes. Every fact needed to say "no optional argument arrived at all" was already
  // in hand — the received names on one side, the tool's declared optionals on the
  // other — and was simply never diffed.
  const receivedSet = new Set(received);
  const absentOptionals = opts.declaredOptionals.filter((n) => !receivedSet.has(n));
  const everyOptionalAbsent =
    opts.declaredOptionals.length > 0 &&
    absentOptionals.length === opts.declaredOptionals.length;
  const absenceShape =
    absentOptionals.length === 0
      ? ""
      : everyOptionalAbsent
        ? ` NONE of \`${tool}\`'s optional arguments arrived: ${absentOptionals.join(", ")}.`
        : ` Optional arguments absent from this call: ${absentOptionals.join(", ")}.`;

  // spec-565 dec-2 — the remedy is the caller's OWN next call, and nothing else.
  //
  // This used to end with "your MCP client may be on a cached tool list — reconnect/
  // reload the Memex MCP server, then retry" on every non-in_app_agent channel. That
  // sentence was deleted, not narrowed. Measured over 30 days of prod telemetry: the
  // gated variant ("show it only when some optional arrived") would still have fired on
  // 69 of 76 `create_decision` refusals, because on that verb it merely detects whether
  // `context` was sent — present on 98 % of calls. And the case it existed for has no
  // observed support: across 111 ballot-less failures the unexpected argument names
  // (`body`, `question`, `rationale`, `chosenOption`) were names that were NEVER
  // parameters of the tool — confabulation, not a stale schema serving an older one.
  //
  // Its cost is measured too. On 2026-09-13 a caller followed it three times (four MCP
  // session ids), re-sent the identical ballot-less call after each reconnect, and
  // abandoned a 14-task graph to a markdown file. The message named an action, the
  // caller took it, and it could never have helped.
  //
  // `channel` is deliberately still on the opts and deliberately not read here: the
  // message is now channel-INVARIANT, and keeping the field is what makes that
  // testable (ac-12) rather than merely asserted.
  return reHand(
    vocab,
    `${preamble} No \`${BALLOT_ARG}\` argument reached the server. ` +
      (received.length > 0
        ? `The arguments it did receive were: ${received.join(", ")}.`
        : `It received no arguments at all.`) +
      absenceShape +
      ` Re-send the call with \`${BALLOT_ARG}\` included.`,
  );
}

/**
 * Enforce the ballot contract at a create/resolve site (re-tightened from spec-423's
 * optional relaxation): where the Memex has a facet vocabulary the ballot is REQUIRED;
 * an empty-vocabulary Memex (including every bare test fixture) needs none. Throws a
 * re-handing ValidationError on an absent-but-required OR invalid ballot, BEFORE the
 * write, so a rejected ballot never leaves an orphan row. Returns the vocab so the
 * caller can store the routing without re-loading it.
 */
export async function requireBallotForMemex(
  memexId: string,
  input: {
    provided: boolean;
    ballot: BallotInput;
    /** spec-499 dec-2: the argument names the handler actually received, so an absent
     *  ballot can be diagnosed instead of merely reported. Callers pass
     *  `Object.keys(input)`; omitted, the message degrades to the un-echoed form. */
    receivedArgNames?: string[];
  },
  opts: {
    noun: "task" | "decision";
    channel?: "mcp" | "in_app_agent";
    /** spec-565 dec-1 — REQUIRED, and deliberately not optional. A verb added later
     *  that forgets it must fail `tsc`, not degrade silently to a ballot-only
     *  diagnosis [per std-50]. Only the create verbs reach this function: every
     *  always-provided caller uses `validateBallotForMemex` instead, so none of them
     *  carries a value it could never use. */
    declaredOptionals: readonly string[];
  },
): Promise<VocabFacet[]> {
  const vocab = await vocabForMemex(memexId);
  if (vocab.length === 0) return vocab; // no vocabulary → nothing to adjudicate
  if (!input.provided) {
    throw new ValidationError(
      requireLead(vocab, { ...opts, receivedArgNames: input.receivedArgNames }),
    );
  }
  const check = validateBallot(input.ballot, vocab);
  if (!check.ok) throw new ValidationError(check.message);
  return vocab;
}

/** The TRUE facet keys of a ballot, computed without a DB read. */
export function trueFacetsOf(input: BallotInput, vocab: VocabFacet[]): string[] {
  if (input.none) return [];
  return vocab.map((f) => f.key).filter((k) => input.verdict[k] === true);
}

// Normalise a ballot to the COMPLETE boolean map keyed on slug (none → all-false).
function completeVerdict(input: BallotInput, slugs: string[]): Record<string, boolean> {
  const verdict: Record<string, boolean> = {};
  for (const s of slugs) verdict[s] = input.none ? false : input.verdict[s] === true;
  return verdict;
}

/**
 * Store a (pre-validated) task ballot, upserting so a re-cast updates in place (one
 * ballot per task). Routes through mutate() emitting `task` updated on the owning Spec
 * so the React UI refetches the task's facet pills (dec-7).
 */
export async function storeTaskBallot(
  memexId: string,
  specDocId: string,
  taskId: string,
  input: BallotInput,
  vocab: VocabFacet[],
  ctx: RequestCtx = {},
): Promise<void> {
  const slugs = vocab.map((f) => f.key);
  const verdict = completeVerdict(input, slugs);
  await mutate(
    ctx,
    { memexId, docId: specDocId, entity: "task", action: "updated" },
    async () => {
      const [row] = await db
        .insert(taskFacetBallots)
        .values({ memexId, taskId, verdict, none: input.none === true, vocabularyKeys: slugs, ...(await resolveActorColumns(ctx)) })
        .onConflictDoUpdate({
          target: taskFacetBallots.taskId,
          set: { verdict, none: input.none === true, vocabularyKeys: slugs, updatedAt: new Date() },
        })
        .returning();
      return row;
    },
  );
}

/**
 * Store a (pre-validated) decision ballot. dec-6: this is WORK-SIDE routing data only
 * (like tasks) — never surfaced as binding precedent. Emits `decision` updated.
 */
export async function storeDecisionBallot(
  memexId: string,
  specDocId: string,
  decisionId: string,
  input: BallotInput,
  vocab: VocabFacet[],
  ctx: RequestCtx = {},
): Promise<void> {
  const slugs = vocab.map((f) => f.key);
  const verdict = completeVerdict(input, slugs);
  await mutate(
    ctx,
    { memexId, docId: specDocId, entity: "decision", action: "updated" },
    async () => {
      const [row] = await db
        .insert(decisionFacetBallots)
        .values({ memexId, decisionId, verdict, none: input.none === true, vocabularyKeys: slugs, ...(await resolveActorColumns(ctx)) })
        .onConflictDoUpdate({
          target: decisionFacetBallots.decisionId,
          set: { verdict, none: input.none === true, vocabularyKeys: slugs, updatedAt: new Date() },
        })
        .returning();
      return row;
    },
  );
}

/** Validate + store a task ballot in one step (handlers + tests). Returns true facets. */
export async function castTaskBallot(
  memexId: string,
  specDocId: string,
  taskId: string,
  input: BallotInput,
  ctx: RequestCtx = {},
): Promise<string[]> {
  const vocab = await validateBallotForMemex(memexId, input);
  await storeTaskBallot(memexId, specDocId, taskId, input, vocab, ctx);
  return trueFacetsOf(input, vocab);
}

/** Validate + store a decision ballot in one step (handlers + tests). Returns true facets. */
export async function castDecisionBallot(
  memexId: string,
  specDocId: string,
  decisionId: string,
  input: BallotInput,
  ctx: RequestCtx = {},
): Promise<string[]> {
  const vocab = await validateBallotForMemex(memexId, input);
  await storeDecisionBallot(memexId, specDocId, decisionId, input, vocab, ctx);
  return trueFacetsOf(input, vocab);
}

/** The task's stored TRUE facet keys ([] if none / no ballot). */
export async function taskBallotTrueFacets(taskId: string): Promise<string[]> {
  const [row] = await db.select().from(taskFacetBallots).where(eq(taskFacetBallots.taskId, taskId));
  if (!row) return [];
  return Object.entries(row.verdict as Record<string, boolean>).filter(([, v]) => v === true).map(([k]) => k);
}

/** The decision's stored TRUE facet keys ([] if none / no ballot). */
export async function decisionBallotTrueFacets(decisionId: string): Promise<string[]> {
  const [row] = await db.select().from(decisionFacetBallots).where(eq(decisionFacetBallots.decisionId, decisionId));
  if (!row) return [];
  return Object.entries(row.verdict as Record<string, boolean>).filter(([, v]) => v === true).map(([k]) => k);
}

function trueKeysOf(verdict: Record<string, boolean>): string[] {
  return Object.entries(verdict).filter(([, v]) => v === true).map(([k]) => k).sort();
}

/**
 * Batch: the TRUE facet keys for a set of tasks, keyed by task id (the doc-view
 * projection, t-8). Tasks with no ballot (or an all-false `none` ballot) are absent
 * from the map — the caller defaults to [].
 */
export async function facetKeysByTask(memexId: string, taskIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (taskIds.length === 0) return out;
  // Filter by memexId EXPLICITLY (not just RLS): on the read path the app.memex_id GUC
  // may be unset, and the runtime role is RLS-subject — an id-only query would return
  // nothing. Matches the standard_clause_facets query pattern.
  const rows = await db
    .select({ taskId: taskFacetBallots.taskId, verdict: taskFacetBallots.verdict })
    .from(taskFacetBallots)
    .where(and(eq(taskFacetBallots.memexId, memexId), inArray(taskFacetBallots.taskId, taskIds)));
  for (const r of rows) out.set(r.taskId, trueKeysOf(r.verdict as Record<string, boolean>));
  return out;
}

/** Batch: the TRUE facet keys for a set of decisions, keyed by decision id (t-8). */
export async function facetKeysByDecision(memexId: string, decisionIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (decisionIds.length === 0) return out;
  const rows = await db
    .select({ decisionId: decisionFacetBallots.decisionId, verdict: decisionFacetBallots.verdict })
    .from(decisionFacetBallots)
    .where(and(eq(decisionFacetBallots.memexId, memexId), inArray(decisionFacetBallots.decisionId, decisionIds)));
  for (const r of rows) out.set(r.decisionId, trueKeysOf(r.verdict as Record<string, boolean>));
  return out;
}
