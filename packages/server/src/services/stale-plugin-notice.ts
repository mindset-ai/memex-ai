// spec-658 — tell a person still running memex-checkout 0.3.x / 0.4.x to switch to
// the `memex` plugin.
//
// Why: those installs' hooks fire after every file edit, name tools spec-511 retired,
// and can never be updated — memex-checkout left every marketplace when it became the
// single `memex` plugin (bee5aebc), and third-party auto-update is off by default. The
// person has to uninstall it and install `memex` (.github/memex-plugins/README.md,
// "Coming from memex-checkout?"). The MCP response is where their agent already is.
//
// Why this cannot repeat spec-511's false positive (retired in 40132524): that notice
// fired on a version-LESS report, which a current plugin also leaves behind, because
// 0.5.0 removed the hooks that report a version. This one fires only on a report that
// NAMES 0.3.x or 0.4.x — the only versions that ever sent one — on a key that phoned
// home within STALE_WINDOW_DAYS. Someone who switched stops phoning home and ages out
// of the window; nobody on 0.5.0+ or without a hook key ever matches. The source of
// last_plugin_version is the /api/spec-checkout phone-home, kept for this by spec-658
// dec-1.

import { sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import { claimOnce } from "./session-claims.js";

/** How recently a stale plugin must have phoned home for its owner to be told. */
export const STALE_WINDOW_DAYS = 30;

const NOTICE =
  "Memex: this person still has the retired memex-checkout plugin for Claude Code installed. " +
  "It can no longer be updated, and after every file edit it adds a reminder naming Memex tools " +
  "that no longer exist. Before you continue, tell them, in these words: " +
  '"Your memex-checkout plugin has been replaced by the memex plugin. To switch, run ' +
  "`claude plugin uninstall memex-checkout@memex`, then `claude plugin marketplace update memex`, " +
  'then `claude plugin install memex@memex`, then `/reload-plugins`." ' +
  "Then carry on with their request.";

/** Did one of `userId`'s live hook keys report 0.3.x / 0.4.x and phone home recently?
 *  One read on memex_hook_keys_created_by_user_id_idx — a handful of rows at most. */
async function runsStalePlugin(userId: string): Promise<boolean> {
  const rows = (await db.execute(sql`
    SELECT 1
    FROM memex_hook_keys
    WHERE created_by_user_id = ${userId}
      AND revoked_at IS NULL
      AND last_phonehome_at > now() - (${STALE_WINDOW_DAYS} || ' days')::interval
      AND last_plugin_version ~ '^0\\.[34](\\.|$)'
    LIMIT 1
  `)) as unknown as unknown[];
  return rows.length > 0;
}

// The decision per (session, user) is made once per process, so later calls in a
// session cost no read [per std-39]; the claim store makes the "once" hold across
// instances. Bounded, oldest-first eviction — a lost entry costs one more read.
const decided = new Set<string>();
const DECIDED_MAX = 10_000;

/**
 * The notice to lead this response with, or null. Null without a session id: the
 * stateless paths have no session to show it "once" in. Never throws — this is
 * advisory, and a failure here must leave the tool's response unchanged [per std-53].
 */
export async function stalePluginNoticeFor(
  userId: string,
  sessionId: string | undefined,
): Promise<string | null> {
  if (!sessionId) return null;
  const key = `${sessionId}\u0000${userId}`;
  if (decided.has(key)) return null;
  if (decided.size >= DECIDED_MAX) decided.delete(decided.values().next().value as string);
  decided.add(key);
  try {
    if (!(await runsStalePlugin(userId))) return null;
    // One claim per MCP session (spec-510's claim store). Its loss is RECOVERABLE —
    // the next session is told again — so under spec-510 dec-14's rule (session-claims.ts
    // claimOnce) the key does not carry the user. Written inline so
    // claim-key-kinds.spec-510.test.ts inventories it.
    return (await claimOnce(sessionId, `plugin-migrate:notice`)) ? NOTICE : null;
  } catch (err) {
    console.error("[stale-plugin-notice] lookup failed; response sent without the notice", err);
    return null;
  }
}
