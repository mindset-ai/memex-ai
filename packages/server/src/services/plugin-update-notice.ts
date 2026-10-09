// spec-511 — tell a user whose memex-checkout plugin is out of date to update it.
//
// Why: spec-511's folds rename the Memex tools the 0.2.0 plugin recognised by
// name, so an old plugin silently stops binding a coding thread to its Spec. 0.3.0
// reads the server's checkout signal instead (#792), but plugin updates are manual
// — Claude Code leaves auto-update off for a third-party marketplace. The MCP
// response is where the user's agent already is, so that is where they are told.
//
// The signal (#797, 0159): every edit phone-home records, on the user's hook key,
// when the PLUGIN last phoned home and the version it reported — NULL for a 0.2.0
// plugin, which reports none. A user is out of date when the plugin phoned home on a
// key of theirs in the last STALE_WINDOW_DAYS and none of those keys reported
// MIN_CHECKOUT_PLUGIN_VERSION or above. The window reads last_phonehome_at, never
// last_used_at: the same key authenticates `memex-ai skill push`, and someone with no
// plugin who pushes skills must not be told to update one (#801 review M1). One
// current key is enough: a user who updated on one machine is not nagged about
// another, idle one. A plugin that stopped phoning home ages out of the window.
//
// A user who has updated but not yet made a checked-out edit still reads NULL until
// that edit — the notice says so, and the first such edit clears it.

import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import { memexHookKeys } from "../db/schema.js";
import { claimOnce } from "./session-claims.js";

/** The oldest plugin version that reads the checkout signal (#792). */
export const MIN_CHECKOUT_PLUGIN_VERSION = "0.3.0";

const STALE_WINDOW_DAYS = 30;

// Worded as an instruction carrying the exact text to say: in prod, the earlier
// advice ("Ask the user to run …") reached one 0.2.x user's agent in 14 sessions
// and was never passed on. Nothing here can force the relay; it only makes
// skipping it a departure from an instruction rather than a judgement call.
const NOTICE =
  "Memex: the user's memex-checkout plugin for Claude Code is out of date, so Memex may stop " +
  "linking this work to its Spec. Before you continue, relay this to the user word for word: " +
  '"Your memex-checkout plugin is out of date. Run `claude plugin marketplace update memex`, ' +
  'then `claude plugin update memex-checkout@memex`, then `/reload-plugins`." ' +
  "Then carry on with their request. If they already updated, this clears after their next " +
  "edit on a checked-out Spec.";

function atLeast(version: string, minimum: string): boolean {
  const parts = (v: string) => v.split(/[-+]/)[0].split(".").map(Number);
  const [a, b] = [parts(version), parts(minimum)];
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

/** Is `userId` on an out-of-date checkout plugin? One indexed read on the user's
 *  own keys (memex_hook_keys_created_by_user_id_idx), a handful of rows at most. */
async function isOutOfDate(userId: string): Promise<boolean> {
  const keys = await db
    .select({ version: memexHookKeys.lastPluginVersion })
    .from(memexHookKeys)
    .where(
      and(
        eq(memexHookKeys.createdByUserId, userId),
        isNull(memexHookKeys.revokedAt),
        gt(memexHookKeys.lastPhonehomeAt, sql`now() - (${STALE_WINDOW_DAYS} || ' days')::interval`),
      ),
    );
  if (keys.length === 0) return false;
  return !keys.some((k) => k.version !== null && atLeast(k.version, MIN_CHECKOUT_PLUGIN_VERSION));
}

// The decision per (session, user) is made once per process, so later calls in a
// session cost nothing; the claim store makes it once across instances. Bounded,
// oldest-first eviction — a lost entry only costs one more indexed read.
const decided = new Map<string, true>();
const DECIDED_MAX = 10_000;

/**
 * The notice to lead this response with, or null. Null without a session id: the
 * stateless/test paths have no session to show it "once" in. Never throws — this
 * is advisory, and a failure here must not cost the tool its result.
 */
export async function pluginUpdateNoticeFor(
  userId: string,
  sessionId: string | undefined,
): Promise<string | null> {
  if (!sessionId) return null;
  const key = `${sessionId}\u0000${userId}`;
  if (decided.has(key)) return null;
  try {
    if (decided.size >= DECIDED_MAX) decided.delete(decided.keys().next().value as string);
    decided.set(key, true);
    if (!(await isOutOfDate(userId))) return null;
    // One claim per MCP session (spec-510's claim store), so the notice shows once
    // however many calls follow, on whichever instance serves them. Its loss is
    // RECOVERABLE — the next session is told again — so the key does not carry the
    // user (spec-510 dec-14's rule at session-claims.ts claimOnce). Written inline
    // so claim-key-kinds.spec-510.test.ts inventories it.
    return (await claimOnce(sessionId, `plugin-update:notice`)) ? NOTICE : null;
  } catch (err) {
    console.warn("[plugin-update-notice] check failed; no notice", err);
    return null;
  }
}
