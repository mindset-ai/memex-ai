// spec-455 t-5 — `spec(verb: "place")`: give Specs a place in their Memex's one board
// order, relative to another Spec. The runtime half of the `place` verb the shared
// manifest declares (std-16); lifecycle.ts wires it into the `spec` tool's verb table.
//
// No placement logic lives here. This module turns the tool's arguments into the
// three things placeSpecs takes — the Memex, the handles, the drop point — and
// renders the confirmation. Everything about keys, ties and resolution is the
// service's (services/board-placement.ts).
//
// ARGUMENTS. `ref` is the Spec placed (the lead of a group); `refs` adds further
// Specs that follow it, in the order given. Exactly one drop point: `after` or
// `before` (a canonical Spec ref) or `top: true`. Canonical refs only (std-10): a
// bare `spec-N` is refused, like every other identity argument on this surface.
// There is no position, index or key argument, and anything the verb does not
// declare is refused naming the three choices — never silently dropped.
//
// TENANCY (std-5, std-7, std-36). The Memex comes from the lead ref's namespace and
// memex through ctx.resolveMemex — the surface's own membership + write gate, with
// no default. Every other ref must name that same Memex: one that names another is
// the service's own not-found for its handle, the same words an absent or archived
// Spec gets, so the response never says which. Handles are then resolved by
// placeSpecs inside that Memex only, under its RLS context. The handler resolves no
// document itself: an absent Spec and an archived one must not answer differently
// here before the service has spoken.
//
// NOT SPEC TRAFFIC, deliberately. Because no ref goes through ctx.resolveRef, the
// spec-traffic seam records no target Spec: a placement auto-assigns nobody, moves
// no phase, and carries no per-Spec guidance envelope. A board reorder is a
// decision about the team's queue, not work on any one Spec — so it should not
// read as activity on (or a checkout of) the Specs it moves.

import { parseRef } from "../../services/refs.js";
import { assertRefNotUuid, memexSlugsById } from "../../mcp/refs.js";
import { placeSpecs, type PlacementTarget } from "../../services/board-placement.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import { formatState, fullDocState } from "./doc-state.js";
import { reqCtx, type ToolCtx } from "./tool-contract.js";

/** Every argument `place` reads. Anything else is refused, not ignored. */
const PLACE_ARGS = new Set(["verb", "ref", "refs", "after", "before", "top", "verbose"]);

const CHOICES = "exactly one of `after`, `before` or `top: true`";

interface SpecRefParts {
  readonly memexPath: string;
  readonly handle: string;
}

/** A canonical, doc-level Spec ref, split into its Memex and handle — no lookup. */
function specRefParts(value: unknown, argName: string): SpecRefParts {
  if (typeof value !== "string" || value.length === 0) {
    throw new ValidationError(`\`${argName}\` must be a canonical Spec ref, e.g. \`<namespace>/<memex>/specs/spec-N\`.`);
  }
  assertRefNotUuid(value, argName);
  const parsed = parseRef(value);
  if (!parsed.ok) {
    throw new ValidationError(`Invalid ${argName} "${value}": ${parsed.reason}`);
  }
  if (parsed.ref.docType !== "specs" || parsed.ref.child) {
    throw new ValidationError(
      `\`spec(verb: "place")\` places Specs: \`${argName}\` must be a Spec ref (\`<namespace>/<memex>/specs/spec-N\`), got "${value}".`,
    );
  }
  return { memexPath: `${parsed.ref.namespace}/${parsed.ref.memex}`, handle: parsed.ref.docHandle };
}

function refusedArgs(input: Record<string, unknown>): void {
  const stray = Object.keys(input).filter((k) => input[k] !== undefined && !PLACE_ARGS.has(k));
  if (stray.length > 0) {
    throw new ValidationError(
      `\`spec(verb: "place")\` does not take ${stray.map((a) => `\`${a}\``).join(", ")}. ` +
        `Placement is relative, never a position, index or key: name the drop point with ${CHOICES}.`,
    );
  }
}

type Anchor = { readonly side: "after" | "before"; readonly ref: SpecRefParts } | { readonly side: "top" };

function anchorOf(input: Record<string, unknown>): Anchor {
  const given = (["after", "before", "top"] as const).filter((k) => input[k] !== undefined);
  if (given.length !== 1) {
    throw new ValidationError(`\`spec(verb: "place")\` takes ${CHOICES}; got ${given.length}.`);
  }
  if (given[0] === "top") {
    if (input.top !== true) throw new ValidationError(`\`top\` must be true — name the drop point with ${CHOICES}.`);
    return { side: "top" };
  }
  return { side: given[0], ref: specRefParts(input[given[0]], given[0]) };
}

function groupOf(input: Record<string, unknown>): SpecRefParts[] {
  const rest = input.refs;
  if (rest !== undefined && (!Array.isArray(rest) || rest.length === 0)) {
    throw new ValidationError("`refs` must be a non-empty array of Spec refs (omit it to place `ref` alone).");
  }
  const values = [input.ref, ...((rest as unknown[] | undefined) ?? [])];
  return values.map((v, i) => specRefParts(v, i === 0 ? "ref" : `refs[${i - 1}]`));
}

function confirmation(placed: readonly string[], anchor: Anchor, anchorRef: string | null): string {
  const what = placed.join(", ");
  const where = anchor.side === "top" ? "at the top of the board" : `directly ${anchor.side} ${anchorRef}`;
  const inOrder = placed.length > 1 ? ", in that order" : "";
  return (
    `ref: ${placed[0]} — placed ${what} ${where}${inOrder}. ` +
    "Placement is relative and the last write wins: anyone's later placement moves them again."
  );
}

export async function placeVerb(input: Record<string, unknown>, ctx: ToolCtx): Promise<string> {
  refusedArgs(input);
  // The identity arguments first, so a UUID or malformed ref gets its own refusal.
  const group = groupOf(input);
  const anchor = anchorOf(input);

  // std-5: the Memex is the one the lead ref names, through the surface's own gate.
  const memexPath = group[0].memexPath;
  const memexId = await ctx.resolveMemex(memexPath);
  const slugs = await memexSlugsById(memexId);
  const home = slugs ? `${slugs.namespace}/${slugs.memex}` : null;
  // A ref in any other Memex is not-found by its own handle — the service's words.
  // This also holds the in-app surface, whose resolveMemex returns its bound Memex
  // whatever the ref says, to that one Memex.
  for (const r of [...group, ...(anchor.side === "top" ? [] : [anchor.ref])]) {
    if (r.memexPath !== home) throw new NotFoundError(`Spec ${r.handle} not found`);
  }

  const where: PlacementTarget =
    anchor.side === "top"
      ? { top: true }
      : anchor.side === "after"
        ? { after: anchor.ref.handle }
        : { before: anchor.ref.handle };
  const result = await placeSpecs(
    reqCtx(ctx),
    memexId,
    group.map((r) => r.handle),
    where,
  );

  if (ctx.verbose) {
    const state = await fullDocState(memexId, result.placed[0].handle);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  const refOf = (handle: string) => `${home}/specs/${handle}`;
  return confirmation(
    result.placed.map((p) => refOf(p.handle)),
    anchor,
    anchor.side === "top" ? null : refOf(anchor.ref.handle),
  );
}
