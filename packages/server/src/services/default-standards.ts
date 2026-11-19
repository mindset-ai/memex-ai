// Default Standards — seed + backfill (spec-184 t-2 / t-3 / t-4; content replaced by spec-634).
//
// Seeds a new Memex with three portable coding standards — testing, security, and errors
// and logging (spec-634 issue-5) — so a new user lands with a non-empty Standards list of
// rules for their own codebase. The canonical content lives ONCE in
// db/default-standards.fixture.ts; this module maps it through the existing clause-first
// standard primitives (createDocDraft → addSectionWithClauses — each already
// wraps mutate() + emits on the unified bus, std-8).
//
// dec-3: defaults are ORDINARY editable/deletable standard rows — NO is_demo/is_default
// marker, NO reset. Idempotency therefore keys off "the Memex already has ≥1 standard"
// (the zero-Standards guard), which is shared by the signup seed and the deploy backfill
// and which also implements dec-4's "backfill empty Standards lists only" scope: because
// there is no marker, we can't tell our seeded Standards from a user's own, so a Memex
// with ANY standard is left untouched.
//
// Mirrors services/handhold-demo.ts (deleted) (the spec-178 sibling), minus the marker/reset/
// self-heal machinery that an is_demo flag would afford — see dec-3.

import { and, eq } from "drizzle-orm";
import { db, runWithMemexId } from "../db/connection.js";
import { docSections, documents, namespaces, memexes } from "../db/schema.js";
import { createDocDraft } from "./documents.js";
import { addSectionWithClauses } from "./clauses.js";
import {
  DEFAULT_STANDARDS,
  DEFAULT_STANDARD_FACET_KEYS,
} from "../db/default-standards.fixture.js";
import { vocabForMemex } from "./facet-vocab.js";

const STANDARD_DOC_TYPE = "standard";

/**
 * spec-634 ac-12: the defaults are refused, before anything is written, by a Memex whose
 * facet vocabulary cannot hold their verdicts. Without this the clause batch validator
 * accepts any verdict on a vocabulary-less Memex and persists none, which is how a
 * ballotless default used to be born.
 */
export class DefaultStandardsRefusedError extends Error {
  constructor(memexId: string, missing: readonly string[], vocabularyEmpty: boolean) {
    super(
      vocabularyEmpty
        ? `Default Standards not seeded into Memex ${memexId}: it has no facet vocabulary, so ` +
            `their facet verdicts could not be stored. Seed its facets first, then retry.`
        : `Default Standards not seeded into Memex ${memexId}: its facet vocabulary has no ` +
            `${missing.join(", ")} facet, which the defaults' verdicts name. Restore the facet, ` +
            `then retry.`,
    );
    this.name = "DefaultStandardsRefusedError";
  }
}

async function assertVocabularyHoldsDefaults(memexId: string): Promise<void> {
  const keys = new Set((await vocabForMemex(memexId)).map((f) => f.key));
  const missing = DEFAULT_STANDARD_FACET_KEYS.filter((key) => !keys.has(key));
  if (missing.length > 0) throw new DefaultStandardsRefusedError(memexId, missing, keys.size === 0);
}

// Count this Memex's standard documents (any status). The seed/backfill guard: a Memex
// with ANY standard is left untouched (dec-3 no marker → we can't distinguish ours from
// the user's; dec-4 scopes seeding to empty Standards lists only).
async function countStandards(memexId: string): Promise<number> {
  const rows = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.memexId, memexId), eq(documents.docType, STANDARD_DOC_TYPE)));
  return rows.length;
}

/**
 * Idempotently seed the default Standards into `memexId`.
 *
 * NO-OP when the Memex already has any standard (the zero-Standards guard) — so signup
 * retries, the deploy backfill, and repeated calls are all safe, and a user-authored
 * Standard is never overwritten (dec-3 / dec-4 empty-list scope). Each default is built
 * clause-first (createDocDraft is born sectionless for standards per spec-161; each
 * section's content is the ordered join of its clauses) so the seeded rows render with
 * cl-N exactly like an authored Standard — the form we're teaching by example.
 *
 * Best-effort + LOCK-FREE by design (the same pattern the spec-178 handhold seeder runs in
 * production). The guard is a read-then-write, so a TRUE concurrent double-fire on the SAME
 * Memex — a signup landing in the ~few-ms window of the deploy backfill processing that
 * exact Memex — could in principle both pass the guard and double-seed.
 *
 * ⚠️ Do NOT "fix" that with a held advisory lock. We tried (spec-184 review): holding one
 * DB connection across the seed's clause-first writes — each of which grabs its OWN pool
 * connection — starves the small connection pool under signup load and deadlocks the server
 * test suite. The race is extremely rare (spec-177's signup concurrency handling already
 * collapses the double-submit case to a single seed, leaving only signup×backfill on the
 * same Memex in a tiny window, once per deploy) and partly self-limiting (two racing seeds
 * tend to collide on the minted std-N handle, and the loser is swallowed by the best-effort
 * caller). Worst case: a user sees a duplicate Standard they can delete. If it ever needs
 * hardening, the pool-safe fix is a partial unique index on
 * (memex_id, lower(title)) WHERE doc_type='standard' — a DB constraint, NOT a held lock.
 *
 * Partial-seed note: not self-healing (no marker, dec-3). A crash mid-loop leaves a partial
 * set the guard then treats as seeded — whole Standards missing, which is dec-3's accepted
 * simplicity cost. It no longer leaves a section rendering from pre-seeded content: since
 * spec-514 dec-1 a section and its clauses are created by one service call that validates
 * first, so the crash window this used to paper over is gone.
 */
export async function seedDefaultStandards(memexId: string): Promise<void> {
  if ((await countStandards(memexId)) > 0) return;
  await assertVocabularyHoldsDefaults(memexId);

  for (const std of DEFAULT_STANDARDS) {
    // spec-161: a standard is born sectionless — the `purpose` arg is ignored for the
    // 'standard' docType, so content arrives entirely as clauses below. addSectionWithClauses
    // preserves the posture this seeder depends on: each underlying primitive still opens
    // its OWN short mutate()-wrapped transaction on the pool (std-8 bus emission intact)
    // and releases the connection between calls — so concurrent detached seeds never
    // accumulate HELD connections (the pool-starvation failure mode above). That is
    // exactly why spec-514 dec-1 ordered the two calls rather than merging them into one
    // transaction.
    const created = await createDocDraft(memexId, std.title, "", STANDARD_DOC_TYPE);
    for (const section of std.sections) {
      // spec-437 dec-1 / spec-634 ac-12: each default clause carries its fixture verdict,
      // persisted against the vocabulary checked above.
      //
      // spec-514 dec-1: one call, which validates the whole batch before the section row
      // exists. This used to pre-seed the section's content to the clause join as a guard
      // against crashing between the two primitives — a workaround written at THIS call
      // site, which is precisely why the agent-facing section(verb: "add") handler never inherited
      // the protection and shipped the orphaned-section bug. The guarantee lives in the
      // service now, so the workaround is not just redundant but misleading.
      await addSectionWithClauses(
        memexId,
        created.id,
        section.sectionType,
        section.clauses.map((body, i) => ({ body, facets: section.facets[i] })),
        section.title,
      );
    }
  }
}

/**
 * spec-629: seed whatever part of the default set this Memex is missing, matched by Standard
 * title and section title. Workspace setup retries through this after a partial failure, so
 * unlike seedDefaultStandards it completes a partly-seeded set instead of stopping at the
 * first Standard it finds. The caller holds the seed lease, so runs do not overlap.
 */
export async function seedMissingDefaultStandards(memexId: string): Promise<void> {
  const rows = await db
    .select({ id: documents.id, title: documents.title, sectionTitle: docSections.title })
    .from(documents)
    .leftJoin(docSections, eq(docSections.docId, documents.id))
    .where(and(eq(documents.memexId, memexId), eq(documents.docType, STANDARD_DOC_TYPE)));

  await assertVocabularyHoldsDefaults(memexId);
  for (const std of DEFAULT_STANDARDS) {
    const existing = rows.filter((row) => row.title === std.title);
    const docId =
      existing[0]?.id ?? (await createDocDraft(memexId, std.title, "", STANDARD_DOC_TYPE)).id;
    const present = new Set(existing.map((row) => row.sectionTitle));
    for (const section of std.sections) {
      if (present.has(section.title ?? null)) continue;
      await addSectionWithClauses(
        memexId,
        docId,
        section.sectionType,
        section.clauses.map((body, i) => ({ body, facets: section.facets[i] })),
        section.title,
      );
    }
  }
}

/**
 * Backfill: seed the defaults into every PERSONAL Memex that has no Standards yet
 * (spec-184 t-4 / dec-4). Iterates personal namespaces (kind='user') joined to their
 * memexes and calls seedDefaultStandards on each — the per-Memex zero-Standards guard
 * makes re-runs (every CI/CD deploy) safe and cheap, skips any Memex a user has already
 * started curating, and never touches team/org Memexes. Returns the count of Memexes
 * seeded on THIS run (Memexes that already had Standards are skipped, not counted).
 *
 * spec-634: what it seeds is the current default set (the three coding standards), since
 * the seeder has one fixture. A Memex whose vocabulary cannot hold the verdicts is refused,
 * logged with the refusal, counted in `memexesRefused`, and the loop moves on to the next.
 */
export async function backfillDefaultStandards(): Promise<{
  memexesSeeded: number;
  memexesRefused: number;
}> {
  const personalMemexes = await db
    .select({ memexId: memexes.id })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(namespaces.kind, "user"));

  let memexesSeeded = 0;
  let memexesRefused = 0;
  for (const { memexId } of personalMemexes) {
    // spec-440: run the per-memex read (countStandards) + seed (seedDefaultStandards →
    // documents/standard_clauses/clause_refs) inside the tenant context so they carry
    // app.memex_id and satisfy RLS under the runtime memex_app role. Deploy-wired
    // (deploy.sh); correct regardless of the connecting role with this wrapper.
    await runWithMemexId(memexId, async () => {
      const before = await countStandards(memexId);
      try {
        await seedDefaultStandards(memexId);
      } catch (err) {
        if (!(err instanceof DefaultStandardsRefusedError)) throw err;
        memexesRefused += 1;
        console.error("[default-standards backfill] refused", err);
        return;
      }
      // Count only Memexes that had ZERO Standards and therefore got the fresh seed.
      if (before === 0) memexesSeeded += 1;
    });
  }
  return { memexesSeeded, memexesRefused };
}
