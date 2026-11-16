// spec-605 ac-10 — the drift inbox cursor pages through every item exactly once.
//
// Three properties of the cursor itself, below the agent and the web page:
//   - it holds created_at at the column's microsecond precision, so a row filed in the
//     same millisecond as a page's last row is read on the next page, not skipped;
//   - a cursor the inbox did not issue (cut short, edited, invented) is refused, never
//     read as "start again from the newest item";
//   - `rowCursors[i]` resumes after `items[i]`, which is what lets a reader that shows
//     part of a page continue from the last row it showed.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { docComments, documents } from "../db/schema.js";
import { createStandard, flagDrift } from "./standards.js";
import { INVALID_DRIFT_CURSOR_CODE, listDriftInbox } from "./drift-inbox.js";
import { makeTestMemex } from "./test-helpers.js";
import { ValidationError } from "../types/errors.js";

const AC_10 = "mindset-prod/memex-building-itself/specs/spec-605/acs/ac-10";
const createdDocIds: string[] = [];

let memexId: string;
let sectionId: string;

beforeAll(async () => {
  memexId = await makeTestMemex("drift-605-cursor");
  const std = await createStandard(memexId, { title: "Cursor rules", sections: [{ sectionType: "do", content: "Do X." }] });
  createdDocIds.push(std.id);
  sectionId = std.sections[0].id;
});

afterAll(async () => {
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
});

async function stamp(commentId: string, at: string): Promise<void> {
  await db.update(docComments).set({ createdAt: sql`${at}::timestamptz` }).where(eq(docComments.id, commentId));
}

describe("the drift inbox cursor (spec-605 ac-10)", () => {
  it("reads a row filed in the same millisecond as the page's last row on the next page", async () => {
    tagAc(AC_10);
    const older = await flagDrift(memexId, sectionId, "older, same millisecond");
    const newer = await flagDrift(memexId, sectionId, "newer, same millisecond");
    // One millisecond, two microsecond instants: a cursor that kept milliseconds only
    // would place both rows at or after it and skip the older one.
    await stamp(older.id, "2031-01-01T00:00:00.123456Z");
    await stamp(newer.id, "2031-01-01T00:00:00.123789Z");

    const first = await listDriftInbox(memexId, { limit: 1 });
    expect(first.items.map((i) => i.commentId)).toStrictEqual([newer.id]);
    expect(first.nextCursor).not.toBeNull();
    const second = await listDriftInbox(memexId, { limit: 1, cursor: first.nextCursor });
    expect(second.items.map((i) => i.commentId)).toStrictEqual([older.id]);
  });

  it("refuses a cursor it did not issue instead of starting again from the newest item", async () => {
    tagAc(AC_10);
    const forged = [
      "not-a-cursor",
      Buffer.from("2031-01-01T00:00:00.000Z|not-a-uuid", "utf8").toString("base64url"),
      Buffer.from("yesterday|00000000-0000-0000-0000-000000000000", "utf8").toString("base64url"),
      // Well-formed but off the calendar: JavaScript rolls it over to 2 March.
      Buffer.from("2031-02-30T00:00:00.100000Z|00000000-0000-0000-0000-000000000000", "utf8").toString("base64url"),
    ];
    for (const cursor of forged) {
      const refused = await listDriftInbox(memexId, { cursor }).catch((e: unknown) => e);
      expect(refused, cursor).toBeInstanceOf(ValidationError);
      expect((refused as ValidationError).code).toBe(INVALID_DRIFT_CURSOR_CODE);
      expect((refused as ValidationError).message).toContain("could not be read");
    }
  });

  it("each row's cursor resumes immediately after that row", async () => {
    tagAc(AC_10);
    for (let i = 0; i < 4; i++) await flagDrift(memexId, sectionId, `ordinal ${i}`);
    const page = await listDriftInbox(memexId, { limit: 4 });
    expect(page.rowCursors).toHaveLength(page.items.length);
    const resumed = await listDriftInbox(memexId, { limit: 2, cursor: page.rowCursors[0] });
    expect(resumed.items.map((i) => i.commentId)).toStrictEqual(page.items.slice(1, 3).map((i) => i.commentId));
  });
});
