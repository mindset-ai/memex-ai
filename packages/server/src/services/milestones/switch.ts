// spec-590 — the Milestones switch, resolved in ONE place for every surface.
//
// `memexes.milestones_enabled` (dec-11, default off) decides whether a Memex has
// milestones at all. The MCP tool list is the same for every Memex, so each surface
// checks the switch after resolving the Memex (t-12 over MCP, t-13 over REST, the
// milestone service's own writes here) and refuses with the one fixed sentence below —
// actionable (std-34) and revealing no milestone data.
//
// Switching off HIDES milestones; it never unprotects them. The tag service's
// bound-tag guards and scope history (tag-binding.ts) deliberately do NOT consult this.

import { eq } from "drizzle-orm";
import { MILESTONES_DISABLED_CODE, MILESTONES_DISABLED_MESSAGE } from "@memex/shared";
import { db } from "../../db/connection.js";
import { memexes } from "../../db/schema.js";
import { NotFoundError } from "../../types/errors.js";

/** The one refusal every milestone surface returns while the switch is off. It lives in
 *  @memex/shared so the web app's switched-off page shows the same sentence (t-14). */
export { MILESTONES_DISABLED_MESSAGE };

/** Machine-readable code on the refusal, so a surface can map it without matching text (@memex/shared). */
export { MILESTONES_DISABLED_CODE };

/** Whether Milestones is switched on for the Memex. An unknown Memex reads as off. */
export async function milestonesEnabled(memexId: string): Promise<boolean> {
  const [row] = await db
    .select({ enabled: memexes.milestonesEnabled })
    .from(memexes)
    .where(eq(memexes.id, memexId))
    .limit(1);
  return row?.enabled === true;
}

/** Throws the fixed refusal (a NotFoundError: off reads as "milestones do not exist"). */
export async function assertMilestonesEnabled(memexId: string): Promise<void> {
  if (!(await milestonesEnabled(memexId))) {
    throw new NotFoundError(MILESTONES_DISABLED_MESSAGE, MILESTONES_DISABLED_CODE);
  }
}
