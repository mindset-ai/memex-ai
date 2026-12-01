// spec-511 t-12: add_comment and update_comment fold into one `comment` tool, with
// verbs add and resolve. Each verb refuses the other verb's arguments instead of
// dropping them, so an agent can never report text that was never stored. `status`
// survives only so an old update_comment call stays honest: "resolved" is
// accepted, any other value is refused, as update_comment's z.literal refused it.
// Exercised through executeServerTool, the in-app path, which does not run the zod
// schema (spec-511 issue-5), so the handler's own checks are what is proven. Every
// refusal is checked against the stored rows.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/connection.js";
import { docComments, memexes } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createDocDraft } from "../services/documents.js";
import { addSection } from "../services/sections.js";
import { addComment } from "../services/comments.js";
import { executeServerTool } from "../agent/tools.js";

let memexId: string;
let userId: string;
let sectionId: string;
let sectionRef: string;
let specRef: string;

// spec-664: a new Spec starts in specify, whose responses carry the phase footer; these
// tests pin the tool's own line, so the footer is read off.
const toolLine = (out: string): string => out.split("\n\n##### MEMEX FOOTER")[0]!;
const call = (input: Record<string, unknown>): Promise<string> =>
  executeServerTool(memexId, "comment", input, userId).then(toolLine);

const commentsOnSection = () =>
  db.query.docComments.findMany({
    where: and(eq(docComments.memexId, memexId), eq(docComments.sectionId, sectionId)),
  });

/** A fresh open comment, and its canonical ref. */
async function seedComment(content: string): Promise<{ id: string; ref: string }> {
  const c = await addComment(memexId, sectionId, "tester", content, { type: "discussion" });
  return { id: c.id, ref: `${specRef}/comments/c-${c.seq}` };
}

const resolvedAt = async (id: string) =>
  (await db.query.docComments.findFirst({ where: eq(docComments.id, id) }))!.resolvedAt;

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("cmt");
  memexId = seeded.memexId;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
  const doc = await createDocDraft(memexId, "Comment fold", "Exercises the comment tool.", "spec");
  specRef = `${seeded.slug}/main/specs/${doc.handle}`;
  const section = await addSection(memexId, doc.id, "design", "Body.");
  sectionId = section.id;
  sectionRef = `${specRef}/sections/s-${section.seq}`;
});

afterAll(async () => {
  await db.delete(docComments).where(eq(docComments.memexId, memexId)).catch(() => {});
  await db.delete(memexes).where(inArray(memexes.id, [memexId])).catch(() => {});
});

describe("comment(verb: add)", () => {
  it("posts a comment and answers with its ref", async () => {
    const before = (await commentsOnSection()).length;
    const out = await call({ verb: "add", ref: sectionRef, content: "Why retry forever?", type: "question" });
    expect(out).toMatch(/^Comment added \(ref: .+\/comments\/c-\d+\)\.$/);
    const after = await commentsOnSection();
    expect(after.length).toBe(before + 1);
    expect(after.some((c) => c.content === "Why retry forever?" && c.commentType === "question")).toBe(true);
  });

  it("needs content, and writes nothing without it", async () => {
    const before = (await commentsOnSection()).length;
    await expect(call({ verb: "add", ref: sectionRef })).rejects.toThrow(/needs `content`/);
    expect((await commentsOnSection()).length).toBe(before);
  });

  it("refuses a resolution or a status rather than dropping them, and writes nothing", async () => {
    const before = (await commentsOnSection()).length;
    await expect(
      call({ verb: "add", ref: sectionRef, content: "x", resolution: "done" }),
    ).rejects.toThrow(/does not take `resolution`.*comment\(verb: "resolve"\)/);
    await expect(
      call({ verb: "add", ref: sectionRef, content: "x", status: "resolved" }),
    ).rejects.toThrow(/does not take `status`/);
    expect((await commentsOnSection()).length).toBe(before);
  });
});

describe("comment(verb: resolve)", () => {
  it("resolves a comment by its ref alone", async () => {
    const c = await seedComment("resolve me");
    const out = await call({ verb: "resolve", ref: c.ref, resolution: "Answered in s-3." });
    expect(out).toBe(`Comment resolved (ref: ${c.ref}).`);
    expect(await resolvedAt(c.id)).not.toBeNull();
  });

  it("accepts the old update_comment shape, status 'resolved'", async () => {
    const c = await seedComment("old shape");
    await call({ verb: "resolve", ref: c.ref, status: "resolved" });
    expect(await resolvedAt(c.id)).not.toBeNull();
  });

  it("refuses any other status, as update_comment did, and leaves the comment open", async () => {
    const c = await seedComment("stays open");
    await expect(call({ verb: "resolve", ref: c.ref, status: "open" })).rejects.toThrow(
      /status "open" is not supported/,
    );
    expect(await resolvedAt(c.id)).toBeNull();
  });

  it("refuses content meant for add, and leaves the comment open", async () => {
    const c = await seedComment("no edit through resolve");
    await expect(
      call({ verb: "resolve", ref: c.ref, content: "rewritten" }),
    ).rejects.toThrow(/does not take `content`.*comment\(verb: "add"\)/);
    expect(await resolvedAt(c.id)).toBeNull();
    const row = await db.query.docComments.findFirst({ where: eq(docComments.id, c.id) });
    expect(row!.content).toBe("no edit through resolve");
  });
});

describe("comment dispatch", () => {
  it.each([undefined, "purge", "constructor", "__proto__"])(
    "refuses verb %s before any lookup or write",
    async (verb) => {
      const c = await seedComment(`verb ${String(verb)}`);
      const before = (await commentsOnSection()).length;
      await expect(call({ verb, ref: c.ref, content: "x" })).rejects.toThrow(/^Invalid arguments for tool comment: /);
      expect((await commentsOnSection()).length).toBe(before);
      expect(await resolvedAt(c.id)).toBeNull();
    },
  );
});
