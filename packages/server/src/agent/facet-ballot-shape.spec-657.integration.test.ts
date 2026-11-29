// spec-657 dec-2 — a refused ballot shows the exact shape to send, with this Memex's
// own facet slugs (ac-10, ac-2).
//
// Both refusals a create can meet, missing and incomplete, on both nouns that force a
// ballot, driven through the real dispatch so the handler wiring is covered too.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { eq } from "drizzle-orm";
import { db } from "../db/connection.js";
import { users, namespaces, orgs, orgMemberships, memexes, documents, facets } from "../db/schema.js";
import { executeServerTool } from "./tools.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-657/acs/ac-${n}`;

let userId: string;
let memexId: string;
let specRef: string;

const uniq = `x657-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
const SLUGS = ["xs-security", "xs-perf", "xs-db-migrations"];

beforeAll(async () => {
  const [u] = await db.insert(users).values({ email: `${uniq}@memex.ai` } as never).returning();
  userId = u!.id;
  const [ns] = await db.insert(namespaces).values({ slug: uniq, kind: "org" }).returning();
  const [org] = await db.insert(orgs).values({ namespaceId: ns!.id, name: `Test ${uniq}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org!.id }).where(eq(namespaces.id, ns!.id));
  const [mx] = await db.insert(memexes).values({ namespaceId: ns!.id, slug: "main", name: "Main" }).returning();
  memexId = mx!.id;
  await db.insert(orgMemberships).values({ userId, orgId: org!.id, role: "administrator" });
  for (const key of SLUGS) {
    await db.insert(facets).values({ ownerType: "org", ownerId: org!.id, key, description: key });
  }
  await db
    .insert(documents)
    .values({ memexId, handle: "spec-1", title: "Ballot shape spec", docType: "spec", status: "build" })
    .returning();
  specRef = `${uniq}/main/specs/spec-1`;
});

afterAll(async () => {
  await db.delete(documents).where(eq(documents.memexId, memexId)).catch(() => {});
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
  await db.delete(users).where(eq(users.id, userId)).catch(() => {});
});

async function refusal(tool: "task" | "decision", ballot: unknown): Promise<string> {
  const input: Record<string, unknown> =
    tool === "task"
      ? { verb: "create", ref: specRef, title: "t", description: "d" }
      : { verb: "create", ref: specRef, title: "d" };
  if (ballot !== undefined) input.facetBallot = ballot;
  try {
    await executeServerTool(memexId, tool, input, userId);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error(`${tool} create was not refused`);
}

/** The exact shape, with every one of this Memex's slugs. */
function showsExactShape(message: string) {
  const verdict = [...SLUGS].sort().map((s) => `"${s}": true|false`).join(", ");
  expect(message).toContain(`facetBallot: { none: false, verdict: { ${verdict} } }`);
  expect(message).toContain("facetBallot: { none: true, verdict: {} }");
}

describe("spec-657 dec-2 — a refused ballot shows the exact shape (ac-10, ac-2)", () => {
  for (const tool of ["task", "decision"] as const) {
    it(`${tool} create with no ballot`, async () => {
      tagAc(AC(10));
      tagAc(AC(2));
      const message = await refusal(tool, undefined);
      expect(message).toMatch(/REQUIRED/);
      showsExactShape(message);
    });

    it(`${tool} create with an incomplete ballot`, async () => {
      tagAc(AC(10));
      tagAc(AC(2));
      const message = await refusal(tool, { none: false, verdict: { "xs-security": true } });
      expect(message).toMatch(/^Incomplete ballot/);
      showsExactShape(message);
    });
  }
});
