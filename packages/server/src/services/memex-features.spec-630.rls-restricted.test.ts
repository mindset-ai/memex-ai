// spec-630: the content scan under the restricted runtime role, where a read without tenant
// context would silently see nothing and a repair would never turn anything on (std-36).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db, runWithMemexId } from "../db/connection.js";
import { createDocDraft } from "./documents.js";
import { createIssue } from "./issues.js";
import { getFeatureContent } from "./memex-features.js";
import { makeTestMemex } from "./test-helpers.js";

let memexId: string;
let otherMemexId: string;

beforeAll(async () => {
  memexId = await makeTestMemex("s630-rls");
  otherMemexId = await makeTestMemex("s630-rls-other");
  await runWithMemexId(memexId, async () => {
    const doc = await createDocDraft(memexId, "A Spec", "Why");
    await createIssue({ memexId, docId: doc.id, title: "Open", body: "b", type: "bug" });
  });
});
afterAll(async () => {
  await db.execute(sql`DELETE FROM memexes WHERE id IN (${memexId}, ${otherMemexId})`).catch(() => {});
});

describe("getFeatureContent under RLS", () => {
  it("sees this Memex's content and no other's", async () => {
    expect((await getFeatureContent(memexId)).issues).toBe(true);
    expect((await getFeatureContent(otherMemexId)).issues).toBe(false);
  });
});
