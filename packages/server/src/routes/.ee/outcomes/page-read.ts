// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-4 (dec-2, dec-5; ac-11, ac-14, ac-20, ac-22) — the read behind the hidden
// Outcome page. Mounted at /api/:namespace/:memex/measured-outcomes (OUTCOME_PAGE_SEGMENT):
//
//   GET /:handle    → 200 OutcomePageRead (packages/shared/src/.ee/outcomes), behaviours in
//                     criterion order, each with its count of people and of events in the
//                     window, target, daily series and last event time, and the health line.
//
// ONE ANSWER FOR EVERY REFUSAL [per std-7]. The Memex not on OUTCOME_PAGE_MEMEXES (the
// allow-list, empty by default: page-allowlist.ts), an anonymous caller, a signed-in caller
// who is not a member (canWriteMemex), Milestones switched off, a handle that is not an
// Outcome, an archived one and a missing one all get the same 404 with the same body, so the
// answer never says whether the Outcome exists or why it is hidden. Members only whatever
// the Memex's visibility (dec-2): a public Memex's readers get the 404 too.
//
// The permissive session runs first so an anonymous caller reaches the gate and gets the
// 404 rather than a 401, which would say the address is real. memexResolver has already
// answered an unknown namespace or Memex with its own 404.

import { Hono, type Context } from "hono";
import type { OutcomePageRead } from "@memex/shared";
import { publicSessionMiddleware, type SessionEnv } from "../../../middleware/session.js";
import type { MemexResolverEnv } from "../../../middleware/memex-resolver.js";
import { canWriteMemex } from "../../../mcp/auth.js";
import { memexSlugsById } from "../../../mcp/refs.js";
import { runWithMemexId } from "../../../db/connection.js";
import { assertMilestonesEnabled, findMilestone } from "../../../services/milestones/index.js";
import { outcomePageEnabledFor } from "../../../services/.ee/outcomes/page-allowlist.js";
import { readOutcomePage } from "../../../services/.ee/outcomes/outcome-view.js";
import { NotFoundError } from "../../../types/errors.js";

type Env = MemexResolverEnv & SessionEnv;

/** The one not-found every refusal gets: same status, same body. */
const notFound = () => new NotFoundError("Not found");

const outcomePageReadRouter = new Hono<Env>();
outcomePageReadRouter.use("/*", publicSessionMiddleware);

/** The Outcome this member may read, or the one not-found. */
async function readableOutcome(c: Context<Env>, handle: string): Promise<{ memexId: string; outcome: { id: string; handle: string; title: string } }> {
  const memex = c.get("memex");
  const userId = (c.get("currentUserId") as string | null | undefined) ?? null;
  if (!memex || !userId) throw notFound();
  const slugs = await memexSlugsById(memex.id).catch(() => null);
  if (!slugs || !outcomePageEnabledFor(slugs.namespace, slugs.memex)) throw notFound();
  if (!(await canWriteMemex(userId, memex.id).catch(() => false))) throw notFound();
  try {
    return await runWithMemexId(memex.id, async () => {
      await assertMilestonesEnabled(memex.id);
      const head = await findMilestone(memex.id, handle);
      return { memexId: memex.id, outcome: { id: head.id, handle: head.handle, title: head.title } };
    });
  } catch (err) {
    if (err instanceof NotFoundError) throw notFound();
    throw err;
  }
}

outcomePageReadRouter.get("/:handle", async (c) => {
  const { memexId, outcome } = await readableOutcome(c, c.req.param("handle"));
  const read: OutcomePageRead = await readOutcomePage(memexId, outcome);
  return c.json(read);
});

export { outcomePageReadRouter };
