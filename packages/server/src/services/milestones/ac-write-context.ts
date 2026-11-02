// spec-591 t-3 — what the milestone-AC writes share, inside the module only:
// acceptance.ts (accept / withdraw), evidence.ts (covering Specs, notes), acs.ts (edit) and
// spec-608's remove-ac.ts. The plain-text and seq checks they hoist above their writes
// (std-53), the AC they act on (read under the milestone's row lock, a removed one refused),
// the rule that each act names a person, and the rule that the people-only acts come from
// the milestone page.
//
// Nothing here writes. Every INSERT / UPDATE stays lexically inside its writer's
// mutate() callback, where the std-8 static scan can see it.

import { and, eq } from "drizzle-orm";
import { AC_ALREADY_REMOVED_CODE } from "@memex/shared";
import { milestoneAcs, type MilestoneAc } from "../../db/schema.js";
import { ConflictError, NotFoundError, ValidationError } from "../../types/errors.js";
import type { Tx, WriteActor } from "./write-context.js";

// C0 controls other than tab / newline / carriage return, and DEL: never in plain text.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

/**
 * Optional plain text on a milestone AC (an exception, an acceptance note, an evidence
 * note): trimmed; absent or blank is none; over `max`, non-text or carrying control
 * characters is refused. Multi-line is fine. Never parsed as markdown or HTML.
 */
export function cleanAcText(raw: unknown, field: string, max: number): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") throw new ValidationError(`${field} must be text`);
  const text = raw.trim();
  if (text.length === 0) return null;
  if (text.length > max) throw new ValidationError(`${field} must be at most ${max.toLocaleString("en-GB")} characters`);
  if (CONTROL_CHARS.test(text)) throw new ValidationError(`${field} must be plain text`);
  return text;
}

/** A milestone AC's seq as a caller sends it: a positive integer. */
export function cleanAcSeq(seq: unknown): number {
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 1) {
    throw new ValidationError("Name the milestone AC by its number, ac-N");
  }
  return seq;
}

/** spec-608 dec-2: the refusal every write on a removed milestone AC meets (a 409). */
export function acRemovedRefusal(m: { readonly handle: string }, seq: number): ConflictError {
  return new ConflictError(
    `ac-${seq} on ${m.handle} was removed, so it can't change. Its record keeps what it said when it was removed.`,
    AC_ALREADY_REMOVED_CODE,
  );
}

/**
 * The milestone AC `seq` names on milestone `m`, read under m's row lock. spec-608 dec-2: a
 * removed AC is refused (acRemovedRefusal), so no edit, acceptance or evidence write ever
 * changes its record; the removal itself reads it with `includeRemoved` to say "already
 * removed" in its own words.
 */
export async function findMilestoneAc(
  tx: Tx,
  memexId: string,
  m: { readonly id: string; readonly handle: string },
  seq: number,
  opts: { readonly includeRemoved?: boolean } = {},
): Promise<MilestoneAc> {
  const [row] = await tx
    .select()
    .from(milestoneAcs)
    .where(and(eq(milestoneAcs.milestoneId, m.id), eq(milestoneAcs.memexId, memexId), eq(milestoneAcs.seq, seq)))
    .limit(1);
  if (!row) throw new NotFoundError(`Milestone AC ac-${seq} not found on ${m.handle}`);
  if (row.status === "removed" && !opts.includeRemoved) throw acRemovedRefusal(m, seq);
  return row;
}

/** An attestation names a person (dec-5): refused before the write when nobody is named. */
export function assertAttributed(actor: WriteActor, what: string): void {
  if (!actor.actorUserId || !actor.actorName) {
    throw new ValidationError(`${what} must be done by a signed-in person; this request names nobody.`);
  }
}

/**
 * dec-7: accepting, withdrawing and removing an evidence note are people's acts, on the
 * milestone page; acceptance has no MCP path and there is no remove argument. So are the
 * other sign-off acts (s-3, t-16): a stage move (stage.ts), settling a leftover
 * (leftovers.ts) and settling an issue (settle-issue.ts) call this too. The page
 * writes through REST (`rest_ui`), so every other channel (mcp, in_app_agent, server) is
 * refused here, in the service, before the transaction opens (std-53) — a later surface
 * that reached this function would be refused too, not trusted.
 */
export function assertFromMilestonePage(actor: WriteActor, what: string): void {
  if (actor.channel !== "rest_ui") {
    throw new ValidationError(`${what} is done by a person, on the milestone page; it can't be done from here.`);
  }
}
