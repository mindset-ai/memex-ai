// Default Standards — the workspace seed (spec-184; content replaced by spec-634, extended
// by spec-654).
//
// Seeds a new workspace Memex with the default coding Standards (db/default-standards
// .fixture.ts) through the existing clause-first primitives (createDocDraft →
// addSectionWithClauses — each already wraps mutate() + emits on the unified bus, std-8).
//
// dec-3: defaults are ORDINARY editable/deletable standard rows — NO is_demo/is_default
// marker, NO reset. So existing Memexes never receive new defaults (spec-654 dec-3): we
// cannot tell our seeded Standards from a team's own.
//
// spec-654 dec-1: the personal-Memex seed (seedDefaultStandards) and its per-deploy
// backfill (backfillDefaultStandards) are deleted. Personal Memexes are legacy since
// spec-629; workspace setup (seedMissingDefaultStandards below) is the one seeder.

import { and, eq } from "drizzle-orm";
import { db } from "../db/connection.js";
import { docSections, documents } from "../db/schema.js";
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

/**
 * spec-629: seed whatever part of the default set this Memex is missing, matched by Standard
 * title and section title.
 *
 * Pool posture (spec-184 review, spec-514 dec-1): each addSectionWithClauses call opens its
 * OWN short mutate()-wrapped transaction on the pool and releases the connection between
 * calls, so concurrent seeds never accumulate HELD connections. Holding one connection
 * across the whole seed starved the small pool under signup load and deadlocked the server
 * test suite; that is why the calls are ordered, never merged into one transaction. Workspace setup retries through this after a partial failure, so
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
