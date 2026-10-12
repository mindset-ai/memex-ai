import { Hono } from "hono";
import { restCtx } from "./_actor-ctx.js";
import {
  createDecision,
  listDecisions,
  resolveDecision,
  reopenDecision,
  approveDecision,
  rejectDecision,
  getDecisionByHandle,
  AmbiguousDecisionHandleError,
  SpecParentMismatchError,
} from "../services/decisions.js";
import { facetKeysByDecision } from "../services/facet-ballot.js";
import { type SessionEnv } from "../middleware/session.js";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import { requireMemexId, resolveReadableMemexId } from "./shared.js";
import { mountStandardSessionPolicy } from "./session-policy.js";

type Env = MemexResolverEnv & SessionEnv;
const decisionsRouter = new Hono<Env>();
// spec-377 (was spec-111 t-10) — the standard per-verb session policy: GET reads
// go behind the permissive public session (anonymous-friendly; each handler gates
// the memex via resolveReadableMemexId → public read / private 404). Every
// mutating verb stays strict so a non-member can never reach a write.
mountStandardSessionPolicy(decisionsRouter);



// t-18 (UI: standard view + drift indicators) → t-20 W-A (qualified handles)
// → t-7 (Spec-qualified canonical form): standards reference decisions by
// handle without knowing the parent docId. The handle path accepts three forms:
//   - bare              `dec-7`        (legacy; may collide across docs in the
//                                       same account → 409 with candidates)
//   - doc-qualified     `doc-3:dec-7`  (legacy qualified form, t-20 W-A)
//   - Spec-qualified    `mis-3:dec-7`  (NEW canonical, t-7 — same lookup as
//                                       doc-qualified plus a parent-kind
//                                       assertion; 409 if parent isn't a Spec.
//                                       Prefix `mis-` is a pre-Spec historical
//                                       form preserved under b-105 allowlist.)
//
// Routed BEFORE `/:id/resolve` etc. so Hono picks the literal path first;
// `by-handle` is not a valid UUID and not a handle for `:id`, so there's no
// overlap risk. The `:handle` segment Hono URL-decodes for us, so the qualified
// `mis-3%3Adec-7` from the client arrives here as `mis-3:dec-7`.
// b-42 t-2: `?docId=<uuid>` query optionally scopes the lookup to the parent
// doc (mirrors the tasks/by-handle change in the same MR). The React UI passes
// the current doc context for bare `[per dec-N]` references in section /
// comment markdown so memexes with multiple Specs each carrying a dec-1 don't
// 409 on link clicks. Qualified handles (`doc-N:dec-M`, `mis-N:dec-M`) already
// encode the parent and ignore the query.
decisionsRouter.get("/by-handle/:handle", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  const handle = c.req.param("handle");
  const docId = c.req.query("docId");
  try {
    const result = await getDecisionByHandle(memexId, handle, docId);
    return c.json(result);
  } catch (err) {
    // Special-case the disambiguation 409 so the response payload can carry the
    // candidate qualified handles. Other DomainError types fall through to the
    // central error handler (NotFoundError → 404, ValidationError → 400, etc.).
    if (err instanceof AmbiguousDecisionHandleError) {
      return c.json(
        {
          error: err.message,
          code: err.code,
          candidates: err.candidates,
        },
        409,
      );
    }
    // t-7: surface the parent-kind mismatch for `mis-N:dec-M` cites that point
    // at a non-Spec parent. Carries the actual docType so the caller can
    // decide whether to rewrite to `doc-N:dec-M` (legacy) or pick a different
    // Spec.
    if (err instanceof SpecParentMismatchError) {
      return c.json(
        {
          error: err.message,
          code: err.code,
          docHandle: err.docHandle,
          actualDocType: err.actualDocType,
        },
        409,
      );
    }
    throw err;
  }
});

decisionsRouter.get("/doc/:docId", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  const docId = c.req.param("docId");
  // `?include=deleted` opts into the Deleted-tab query path (b-97 scope ac-3).
  // Default is "hide deleted" so legacy callers (Spec board, candidate UI)
  // see exactly what they used to.
  const includeDeleted = c.req.query("include") === "deleted";
  const result = await listDecisions(memexId, docId, { includeDeleted });
  // spec-423 t-8 (dec-7) — attach each decision's cast facet keys for the pills.
  const facets = await facetKeysByDecision(memexId, result.map((d) => d.id));
  return c.json(result.map((d) => ({ ...d, facetKeys: facets.get(d.id) ?? [] })));
});

decisionsRouter.post("/doc/:docId", async (c) => {
  const memexId = requireMemexId(c);
  const docId = c.req.param("docId");
  const { title, context, source } = await c.req.json<{
    title: string;
    context?: string;
    // Optional provenance — defaults to 'human' (the REST surface is human-authored).
    // Agent-driven proposals flow through `propose_decision` (MCP) which sets 'agent'.
    source?: "human" | "agent";
  }>();
  const sourceArg: "human" | "agent" =
    source === "agent" ? "agent" : "human";
  const result = await createDecision(memexId, docId, title, context, sourceArg, restCtx(c));
  return c.json(result, 201);
});

// std-5 exemption: decision-UUID lookup. The memex is derived from the
// decision's FK, not the caller's membership set. Flat `/api/decisions/:id/*`
// stays functional for entity-keyed access; multi-membership callers must use
// the path-prefixed mount.
decisionsRouter.post("/:id/resolve", async (c) => {
  const memexId = requireMemexId(c);
  const id = c.req.param("id");
  // spec-247 dec-5: `resolution` is optional — when omitted alongside a
  // chosenOptionIndex, the service defaults the prose to the chosen option's
  // label (persist-on-select sends only the index).
  const { resolution, chosenOptionIndex } = await c.req.json<{
    resolution?: string;
    chosenOptionIndex?: number;
  }>();
  const result = await resolveDecision(memexId, id, resolution, chosenOptionIndex, restCtx(c));
  return c.json(result);
});

decisionsRouter.post("/:id/reopen", async (c) => {
  const memexId = requireMemexId(c);
  const id = c.req.param("id");
  const result = await reopenDecision(memexId, id, restCtx(c));
  return c.json(result);
});

// t-16: approve/reject endpoints for the candidate workflow. These wrap the
// strict-transition service helpers from t-5 (`candidate → open` / `candidate
// → rejected`). Existing MCP tools (`decision(verb: "approve")`, `decision(verb: "reject")`)
// already cover the agent surface; these REST endpoints back the human-
// reviewer UI in the candidate decisions tab.
decisionsRouter.post("/:id/approve", async (c) => {
  const memexId = requireMemexId(c);
  const id = c.req.param("id");
  const result = await approveDecision(memexId, id, restCtx(c));
  return c.json(result);
});

decisionsRouter.post("/:id/reject", async (c) => {
  const memexId = requireMemexId(c);
  const id = c.req.param("id");
  const { reason } = await c.req.json<{ reason: string }>();
  const result = await rejectDecision(memexId, id, reason, restCtx(c));
  return c.json(result);
});

export { decisionsRouter };
