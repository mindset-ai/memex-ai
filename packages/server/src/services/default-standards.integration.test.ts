// Integration tests for the default-Standards seed (spec-184 t-2). spec-654 dec-1 deleted
// the personal-Memex seed + backfill and their zero-Standards guard; the one seeder left is
// workspace setup's seedMissingDefaultStandards, exercised here.
// DB-backed by design: the seeder composes the real clause-first standard
// primitives (createDocDraft → addSection → addClausesToSection), so a pure unit test
// would pass while the clause composition / content-join silently broke. These assert
// against the same rows the Standards list + standard read paths consume.
//
// Emission no-ops locally without MEMEX_EMIT_KEY — irrelevant here: the ac-11 test
// observes the in-process bus directly (bus.subscribe), not the /api/test-events POST.

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { and, asc, eq, ne, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import {
  documents,
  docSections,
  standardClauses,
  standardClauseFacets,
  facets,
  namespaces,
  memexes,
  users,
} from "../db/schema.js";
import { seedMissingDefaultStandards } from "./default-standards.js";
import { seedDefaultFacetsForOwner } from "./default-facets.js";
import { ownerForMemex } from "./shared/memex-ownership.js";
import * as defaultStandardsModule from "./default-standards.js";
import { createDocDraft } from "./documents.js";
import { updateClause } from "./clauses.js";
import { makeTestMemex } from "./test-helpers.js";
import { bus, type ChangeEvent } from "./bus.js";
import { DEFAULT_STANDARDS, DEFAULT_STANDARDS_COUNT } from "../db/default-standards.fixture.js";
import { tagAc } from "@memex-ai-ac/vitest";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-184";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const memexIds: string[] = [];
const userNamespaceIds: string[] = [];
const createdUserIds: string[] = [];

function uniqueSlug(prefix: string): string {
  const tail = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}-${tail}`.toLowerCase().slice(0, 39);
}

// A personal (kind='user') namespace + memex — makeTestMemex makes an org-kind one,
// which the backfill (namespaces.kind='user') must NOT pick up. Mirrors the handhold
// integration test's helper. spec-634: it owns the default facet vocabulary, as a
// provisioned personal Memex does, because the seeder refuses a Memex without one.
async function makePersonalMemex(): Promise<{ memexId: string }> {
  const [user] = await db
    .insert(users)
    .values({ email: `${uniqueSlug("ds-user")}@example.com`, name: "DS User" })
    .returning();
  createdUserIds.push(user.id);
  const [ns] = await db
    .insert(namespaces)
    .values({ slug: uniqueSlug("ds-ns"), kind: "user", ownerUserId: user.id })
    .returning();
  userNamespaceIds.push(ns.id);
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId: ns.id, slug: "personal", name: "Personal" })
    .returning();
  memexIds.push(memex.id);
  await seedDefaultFacetsForOwner({ ownerType: "memex", ownerId: memex.id });
  return { memexId: memex.id };
}

async function standardDocs(memexId: string) {
  return db
    .select()
    .from(documents)
    .where(and(eq(documents.memexId, memexId), eq(documents.docType, "standard")));
}

afterAll(async () => {
  for (const memexId of memexIds) {
    await db.delete(documents).where(eq(documents.memexId, memexId)).catch(() => {});
  }
  for (const nsId of userNamespaceIds) {
    await db.delete(namespaces).where(eq(namespaces.id, nsId)).catch(() => {});
  }
  if (createdUserIds.length) {
    await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
  }
});

describe("seedMissingDefaultStandards — facet verdicts (spec-437 dec-1)", () => {
  let memexId: string;

  beforeAll(async () => {
    // spec-437 dec-1: the vocabulary exists before the standards seed (makePersonalMemex
    // seeds it through the non-env-gated owner path), so every verdict persists.
    ({ memexId } = await makePersonalMemex());
    expect((await ownerForMemex(memexId))?.ownerType).toBe("memex");
    await seedMissingDefaultStandards(memexId);
  });

  it("seeds every default clause with a deliberate verdict; security rules tagged, none governs nothing (ac-1)", async () => {
    tagAc(AC(1));
    const clauses = await db
      .select({ id: standardClauses.id, body: standardClauses.body })
      .from(standardClauses)
      .innerJoin(documents, eq(documents.id, standardClauses.docId))
      .where(and(eq(documents.memexId, memexId), eq(documents.docType, "standard")));
    expect(clauses.length).toBeGreaterThan(0);
    // No clause is left ballotless: each has at least one standard_clause_facets row
    // (a named-facet member row, or a single facet_id NULL "governs nothing" marker).
    for (const c of clauses) {
      const ballot = await db
        .select()
        .from(standardClauseFacets)
        .where(eq(standardClauseFacets.clauseId, c.id));
      expect(ballot.length, `clause "${c.body.slice(0, 48)}" has no verdict`).toBeGreaterThan(0);
    }
    // The least-privilege rule clause is tagged `security`.
    const securityClause = clauses.find((c) => c.body.includes("least privilege"));
    expect(securityClause, "expected the least-privilege rule clause").toBeTruthy();
    const secBallot = await db
      .select({ key: facets.key })
      .from(standardClauseFacets)
      .leftJoin(facets, eq(facets.id, standardClauseFacets.facetId))
      .where(eq(standardClauseFacets.clauseId, securityClause!.id));
    expect(secBallot.map((b) => b.key)).toContain("security");
    // spec-634 ac-12: every default is a coding rule, so no clause carries the
    // "governs nothing" marker (a NULL facet_id row).
    const markers = await db
      .select({ id: standardClauseFacets.clauseId })
      .from(standardClauseFacets)
      .where(and(inArray(standardClauseFacets.clauseId, clauses.map((c) => c.id)), isNull(standardClauseFacets.facetId)));
    expect(markers).toHaveLength(0);
  });
});

describe("seedMissingDefaultStandards — the default Standards", () => {
  let memexId: string;

  beforeAll(async () => {
    ({ memexId } = await makePersonalMemex());
    await seedMissingDefaultStandards(memexId);
  });

  it("seeds exactly the default Standards into a fresh Memex (ac-7)", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-654/acs/ac-8");
    tagAc(AC(7));
    tagAc(AC(1)); // scope ac-1: a new user's Standards list is never empty
    const docs = await standardDocs(memexId);
    expect(docs).toHaveLength(DEFAULT_STANDARDS_COUNT);
    expect(new Set(docs.map((d) => d.title))).toEqual(
      new Set(DEFAULT_STANDARDS.map((s) => s.title)),
    );
    // Ordinary standard rows: docType='standard', not demo-flagged.
    expect(docs.every((d) => d.docType === "standard")).toBe(true);
    expect(docs.every((d) => d.isDemo === false)).toBe(true);
  });

  it("builds each Standard clause-first: sections match the fixture and content is the clause join (ac-8)", async () => {
    tagAc(AC(8));
    tagAc(AC(2)); // scope ac-2: each default is a well-formed Rule+Rationale+Scope example
    tagAc(AC(16)); // the seeded rows match the committed fixture verbatim — it is the single source
    const docs = await standardDocs(memexId);
    const byTitle = new Map(docs.map((d) => [d.title, d]));

    for (const std of DEFAULT_STANDARDS) {
      const doc = byTitle.get(std.title);
      expect(doc, `expected a seeded standard titled "${std.title}"`).toBeDefined();

      const sections = await db
        .select()
        .from(docSections)
        .where(eq(docSections.docId, doc!.id))
        .orderBy(asc(docSections.seq));
      // Section types appear in fixture order.
      expect(sections.map((s) => s.sectionType)).toEqual(
        std.sections.map((s) => s.sectionType),
      );

      for (const fixtureSection of std.sections) {
        const section = sections.find((s) => s.sectionType === fixtureSection.sectionType)!;
        const clauses = await db
          .select()
          .from(standardClauses)
          .where(
            and(eq(standardClauses.sectionId, section.id), ne(standardClauses.status, "deleted")),
          )
          .orderBy(asc(standardClauses.position));
        // One clause row per fixture clause, bodies verbatim.
        expect(clauses.map((c) => c.body)).toEqual(fixtureSection.clauses);
        // Clause-first invariant: section content === ordered join of its clauses.
        expect(section.content).toBe(fixtureSection.clauses.join("\n\n"));
      }
    }
  });

  it("is idempotent — re-seeding an already-seeded Memex adds nothing and keeps the same rows (ac-10)", async () => {
    tagAc(AC(10));
    const before = await standardDocs(memexId);
    expect(before).toHaveLength(DEFAULT_STANDARDS_COUNT);
    await seedMissingDefaultStandards(memexId);
    await seedMissingDefaultStandards(memexId);
    const after = await standardDocs(memexId);
    expect(after).toHaveLength(DEFAULT_STANDARDS_COUNT);
    // The very same rows — no churn (ids stable), so no duplicate Standards.
    expect(new Set(after.map((d) => d.id))).toEqual(new Set(before.map((d) => d.id)));
  });
});

describe("seedMissingDefaultStandards — emits on the unified bus (std-8 / ac-11)", () => {
  it("every seed write goes through mutate(): document/section/clause created events fire", async () => {
    tagAc(AC(11));
    const { memexId } = await makePersonalMemex();

    const events: ChangeEvent[] = [];
    const unsub = bus.subscribe({ memexId }, (e) => {
      events.push(e);
    });
    try {
      await seedMissingDefaultStandards(memexId);
    } finally {
      unsub();
    }

    const docCreated = events.filter((e) => e.entity === "document" && e.action === "created");
    expect(docCreated).toHaveLength(DEFAULT_STANDARDS_COUNT); // one per Standard
    expect(events.some((e) => e.entity === "section" && e.action === "created")).toBe(true);
    expect(events.some((e) => e.entity === "clause" && e.action === "created")).toBe(true);
  });
});

describe("default Standards leave no marker and no reset surface (dec-3)", () => {
  it("no is_default/is_seed marker column on documents; seeded Standards are ordinary rows (ac-12)", async () => {
    tagAc(AC(12));
    const cols = (await db.execute(sql`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'documents'
    `)) as unknown as { column_name: string }[];
    const names = cols.map((c) => c.column_name);
    expect(names.some((n) => /is_default|is_seed/i.test(n))).toBe(false);

    // Seeded Standards carry no demo/seed flag — they are ordinary editable rows.
    const { memexId } = await makePersonalMemex();
    await seedMissingDefaultStandards(memexId);
    const docs = await standardDocs(memexId);
    expect(docs).toHaveLength(DEFAULT_STANDARDS_COUNT);
    expect(docs.every((d) => d.isDemo === false)).toBe(true);
  });

  it("the service exposes the workspace seed only — no backfill, reset, clear or teardown surface (ac-13, spec-654 ac-5)", () => {
    tagAc(AC(13));
    tagAc("mindset-prod/memex-building-itself/specs/spec-654/acs/ac-5");
    const names = Object.keys(defaultStandardsModule);
    expect(names).toContain("seedMissingDefaultStandards");
    expect(names).not.toContain("seedDefaultStandards");
    expect(names.some((n) => /backfill/i.test(n))).toBe(false);
    expect(names.some((n) => /reset|clear|teardown|wipe|restore/i.test(n))).toBe(false);
  });

  it("a user's edit to a seeded Standard persists — nothing reverts it (ac-13)", async () => {
    tagAc(AC(13));
    tagAc(AC(6)); // scope ac-6: a default is an owned, editable row in this Memex only
    const { memexId } = await makePersonalMemex();
    await seedMissingDefaultStandards(memexId);

    const doc = (await standardDocs(memexId)).find((d) => d.title === DEFAULT_STANDARDS[0].title)!;
    const [ruleSection] = await db
      .select()
      .from(docSections)
      .where(and(eq(docSections.docId, doc.id), eq(docSections.sectionType, "rule")));
    const [firstClause] = await db
      .select()
      .from(standardClauses)
      .where(eq(standardClauses.sectionId, ruleSection.id))
      .orderBy(asc(standardClauses.position))
      .limit(1);

    await updateClause(memexId, firstClause.id, "EDITED BY THE USER.");

    // Re-seeding is the only "restore-ish" path; it must no-op (the Memex already has
    // Standards), so the user's edit stands.
    await seedMissingDefaultStandards(memexId);
    const [reread] = await db
      .select()
      .from(standardClauses)
      .where(eq(standardClauses.id, firstClause.id));
    expect(reread.body).toBe("EDITED BY THE USER.");
  });
});
