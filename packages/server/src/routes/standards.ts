// HTTP routes for the Standard clause-coverage view in the React UI (spec-151 t-7).
//
// Tenant-scoped (mounted under /api/:namespace/:memex/standards in app.ts). The
// GET resolves the readable memex (public read / private 404 via
// resolveReadableMemexId, std-7) and defers to services/clause-coverage.ts.
//
// Endpoints:
//   GET /doc/:docId/clause-coverage — per-clause coverage + verification for a
//     standard (which clauses have ≥1 test, latest green, CI-backed vs local),
//     plus the aggregate counts (denominator = testable obligations). Mirrors
//     the AC tab's GET /acs/doc/:docId.
//   GET /disciplines — the Memex's discipline vocabulary (spec-669).
//   GET /agent-preview?q=&facets= — what the coding agent would be told for a
//     description of some work: the agent's own lookup, shown (spec-669 dec-9).
//   GET /search?q=&exact=1 — the Standards whose wording contains a literal phrase,
//     each quoting that clause (spec-669).
//   PATCH /doc/:docId/plain-terms — a person edits a Standard's short name and its
//     plain-language sentence (spec-669 dec-1).

import { Hono } from "hono";
import { listClausesForStandardWithVerification } from "../services/clause-coverage.js";
import { listFacetsForMemex } from "../services/facet-vocab.js";
import { previewAgentStandards, searchStandards } from "../services/standards-search.js";
import { setStandardPlainTerms } from "../services/standards.js";
import { ValidationError } from "../types/errors.js";
import { type SessionEnv } from "../middleware/session.js";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import { requireMemexId, resolveReadableMemexId } from "./shared.js";
import { parseJsonBodyOrNull } from "./validation.js";
import { restCtx } from "./_actor-ctx.js";
import { mountStandardSessionPolicy } from "./session-policy.js";

type Env = MemexResolverEnv & SessionEnv;

const standardsRouter = new Hono<Env>();
mountStandardSessionPolicy(standardsRouter);

standardsRouter.get("/doc/:docId/clause-coverage", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  const docId = c.req.param("docId");
  const coverage = await listClausesForStandardWithVerification(memexId, docId);
  return c.json(coverage);
});

// spec-669 (dec-5): the discipline vocabulary the Standards page builds its tiles from,
// in the vocabulary's own order. The list read says which disciplines each Standard is
// in; this says which disciplines EXIST, so the page can also name the ones no Standard
// covers yet. Same read policy as the Standards themselves (public read / private 404,
// std-7); the owner is resolved server-side from the Memex, never supplied by the caller.
standardsRouter.get("/disciplines", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  const vocabulary = await listFacetsForMemex(memexId);
  return c.json(vocabulary.map((f) => ({ key: f.key, name: f.name ?? f.key, description: f.description })));
});

// spec-669 (dec-3, dec-9): the Standards page's two searches. Each runs when a person
// submits the search box, never per keystroke. Same read policy as ⌘K's search route:
// anyone who can read the Memex may search it, an anonymous reader of a public one
// included; a private Memex is 404 to outsiders (std-7). The text goes to the embedding
// provider and the re-ranker, so its length is bounded here.
const SEARCH_QUERY_MAX = 500;

function boundedQuery(raw: string | undefined): string {
  const query = raw ?? "";
  if (query.length > SEARCH_QUERY_MAX) {
    throw new ValidationError(`Search text is too long: at most ${SEARCH_QUERY_MAX} characters.`);
  }
  return query;
}

// "What will my agent be told?" (dec-9). `facets` absent: the disciplines are suggested.
// `facets=` (empty) or `facets=a,b`: exactly those are used.
standardsRouter.get("/agent-preview", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  const query = boundedQuery(c.req.query("q"));
  const facetsParam = c.req.query("facets");
  const facetKeys =
    facetsParam === undefined
      ? null
      : facetsParam
          .split(",")
          .map((k) => k.trim())
          .filter((k) => k.length > 0);
  return c.json(await previewAgentStandards(memexId, query, { facetKeys }));
});

// The exact-wording fallback: the literal phrase in a clause's wording. No provider call.
standardsRouter.get("/search", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  const query = boundedQuery(c.req.query("q"));
  return c.json(await searchStandards(memexId, query, { exact: true }));
});

// spec-669 (dec-1): a person edits how a Standard reads on the Standards page. The
// write is the same service the `standard` tool's `describe` verb calls, so the limits
// and the mutate() emission are the ones the coding agent gets (std-8). A session is
// required (the strict layer of the session policy); the Memex comes from the URL, and
// a Standard in another Memex is 404 (std-7). A field left out is unchanged; an empty
// one is cleared.
standardsRouter.patch("/doc/:docId/plain-terms", async (c) => {
  const memexId = requireMemexId(c);
  const body = await parseJsonBodyOrNull<{ shortName?: unknown; plainSummary?: unknown }>(c);
  const field = (value: unknown, name: string): string | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== "string") throw new ValidationError(`\`${name}\` must be text.`);
    return value;
  };
  const updated = await setStandardPlainTerms(
    memexId,
    c.req.param("docId"),
    { shortName: field(body?.shortName, "shortName"), plainSummary: field(body?.plainSummary, "plainSummary") },
    restCtx(c),
  );
  return c.json({ id: updated.id, shortName: updated.shortName, plainSummary: updated.plainSummary });
});

export { standardsRouter };
