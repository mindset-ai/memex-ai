// spec-654 (t-1) — the design-ux discipline reaches every existing facet owner, and the
// narrowed accessibility wording replaces the old default only where nobody edited it.
//
// Owners are built as they look in production today (the 16 pre-spec-654 defaults, with the
// old accessibility wording), then the deploy backfill runs. Assertions are per owner, so
// other workers' owners that the set-based backfill also touches never matter (std-37).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "../db/connection.js";
import { facets, memexes, namespaces } from "../db/schema.js";
import { DEFAULT_FACETS, PREVIOUS_ACCESSIBILITY_DEFAULT } from "../db/default-facets.fixture.js";
import { backfillDesignUxFacet, seedDefaultFacetsForOwner, DESIGN_UX_KEY } from "./default-facets.js";
import { makeTestMemex, makePersonalTestMemex } from "./test-helpers.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-654/acs/ac-${n}`;

type Owner = { ownerType: "org" | "memex"; ownerId: string };
const memexIds: string[] = [];

async function orgOwnerFor(memexId: string): Promise<Owner> {
  const [row] = await db
    .select({ orgId: namespaces.ownerOrgId })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(memexes.id, memexId))
    .limit(1);
  return { ownerType: "org", ownerId: row!.orgId! };
}

/** An owner as production holds it before spec-654: 16 defaults, old accessibility wording. */
async function preSpec654Owner(owner: Owner): Promise<void> {
  await seedDefaultFacetsForOwner(owner);
  await db
    .delete(facets)
    .where(and(eq(facets.ownerType, owner.ownerType), eq(facets.ownerId, owner.ownerId), eq(facets.key, DESIGN_UX_KEY)));
  await db
    .update(facets)
    .set({ name: PREVIOUS_ACCESSIBILITY_DEFAULT.name, description: PREVIOUS_ACCESSIBILITY_DEFAULT.description })
    .where(and(eq(facets.ownerType, owner.ownerType), eq(facets.ownerId, owner.ownerId), eq(facets.key, "accessibility")));
}

async function rowsOf(owner: Owner) {
  return db
    .select({ key: facets.key, name: facets.name, description: facets.description, ord: facets.ord })
    .from(facets)
    .where(and(eq(facets.ownerType, owner.ownerType), eq(facets.ownerId, owner.ownerId)))
    .orderBy(asc(facets.ord), asc(facets.key));
}

const designUx = DEFAULT_FACETS.find((f) => f.key === DESIGN_UX_KEY)!;
const accessibility = DEFAULT_FACETS.find((f) => f.key === "accessibility")!;

let org: Owner;
let personal: Owner;
let edited: Owner;
let pruned: Owner;

beforeAll(async () => {
  const orgMemex = await makeTestMemex("dux-org");
  const editedMemex = await makeTestMemex("dux-edit");
  const prunedMemex = await makeTestMemex("dux-prune");
  const personalMemex = await makePersonalTestMemex("dux-pers");
  memexIds.push(orgMemex, editedMemex, prunedMemex, personalMemex);

  org = await orgOwnerFor(orgMemex);
  edited = await orgOwnerFor(editedMemex);
  pruned = await orgOwnerFor(prunedMemex);
  personal = { ownerType: "memex", ownerId: personalMemex };
  for (const o of [org, edited, pruned, personal]) await preSpec654Owner(o);

  // An owner who rewrote accessibility in their own words.
  await db
    .update(facets)
    .set({ description: "Our own accessibility rubric." })
    .where(and(eq(facets.ownerType, "org"), eq(facets.ownerId, edited.ownerId), eq(facets.key, "accessibility")));
  // An owner who deliberately removed a default.
  await db
    .delete(facets)
    .where(and(eq(facets.ownerType, "org"), eq(facets.ownerId, pruned.ownerId), eq(facets.key, "dependencies")));

  await backfillDesignUxFacet();
});

afterAll(async () => {
  const owners = [org, edited, pruned].filter(Boolean).map((o) => o.ownerId);
  if (owners.length) await db.delete(facets).where(inArray(facets.ownerId, owners)).catch(() => {});
  if (personal) await db.delete(facets).where(eq(facets.ownerId, personal.ownerId)).catch(() => {});
  const rows = await db.select().from(memexes).where(inArray(memexes.id, memexIds));
  await db.delete(namespaces).where(inArray(namespaces.id, rows.map((m) => m.namespaceId))).catch(() => {});
});

describe("the vocabulary itself (ac-6, ac-1)", () => {
  it("has 17 defaults including design-ux, and accessibility no longer claims the design system (ac-6, ac-1)", () => {
    tagAc(AC(6));
    tagAc(AC(1));
    expect(DEFAULT_FACETS).toHaveLength(17);
    expect(designUx.name).toBe("Design & UX");
    expect(accessibility.name).toBe("Accessibility");
    expect(`${accessibility.name} ${accessibility.description}`).not.toMatch(/design system|design-system/i);
  });
});

describe("backfillDesignUxFacet (ac-7, ac-3)", () => {
  it("adds design-ux after an owner's last facet, for orgs and personal Memexes alike (ac-7, ac-3)", async () => {
    tagAc(AC(7));
    tagAc(AC(3));
    for (const owner of [org, personal]) {
      const rows = await rowsOf(owner);
      expect(rows).toHaveLength(17);
      const added = rows.find((r) => r.key === DESIGN_UX_KEY)!;
      expect(added).toMatchObject({ name: designUx.name, description: designUx.description });
      expect(added.ord).toBe(Math.max(...rows.filter((r) => r.key !== DESIGN_UX_KEY).map((r) => r.ord)) + 1);
    }
  });

  it("narrows accessibility where it still read the old default (ac-7)", async () => {
    tagAc(AC(7));
    const a11y = (await rowsOf(org)).find((r) => r.key === "accessibility")!;
    expect(a11y).toMatchObject({ name: accessibility.name, description: accessibility.description });
  });

  it("leaves an owner's own accessibility wording alone (ac-7, ac-3)", async () => {
    tagAc(AC(7));
    tagAc(AC(3));
    const a11y = (await rowsOf(edited)).find((r) => r.key === "accessibility")!;
    expect(a11y.description).toBe("Our own accessibility rubric.");
    expect(a11y.name).toBe(PREVIOUS_ACCESSIBILITY_DEFAULT.name);
  });

  it("never re-adds a default the owner removed — only design-ux is added (ac-7, ac-3)", async () => {
    tagAc(AC(7));
    tagAc(AC(3));
    const keys = (await rowsOf(pruned)).map((r) => r.key);
    expect(keys).not.toContain("dependencies");
    expect(keys).toContain(DESIGN_UX_KEY);
    expect(keys).toHaveLength(16);
  });

  it("is idempotent: a second run changes nothing for these owners (ac-7)", async () => {
    tagAc(AC(7));
    const before = await Promise.all([org, personal, edited, pruned].map(rowsOf));
    await backfillDesignUxFacet();
    const after = await Promise.all([org, personal, edited, pruned].map(rowsOf));
    expect(after).toEqual(before);
  });
});
