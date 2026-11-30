// spec-511 t-12: add_section, update_section, edit_section, retitle_section and
// delete_section fold into one `section` tool, which also gains restore (dec-3, c-15).
// Each verb refuses another verb's arguments instead of dropping them, so an agent can
// never report a change that never landed; the in-app path does not run the zod schema
// (spec-511 issue-5), so the handler checks what each verb needs itself. Exercised
// through executeServerTool, and every refusal is checked against the stored rows.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, ne } from "drizzle-orm";
import { db } from "../db/connection.js";
import { docSections, memexes } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createDocDraft } from "../services/documents.js";
import { addSection, deleteSection } from "../services/sections.js";
import { executeServerTool } from "../agent/tools.js";

let memexId: string;
let userId: string;
let docId: string;
let specRef: string;

// spec-664: a new Spec starts in specify, whose responses carry the phase footer; these
// tests pin the tool's own line, so the footer is read off.
const toolLine = (out: string): string => out.split("\n\n##### MEMEX FOOTER")[0]!;
const call = (input: Record<string, unknown>): Promise<string> =>
  executeServerTool(memexId, "section", input, userId).then(toolLine);

/** A fresh section on the Spec, and its canonical ref. */
async function seedSection(sectionType: string, content = "Alpha beta gamma."): Promise<{ id: string; ref: string }> {
  const section = await addSection(memexId, docId, sectionType, content, `Title ${sectionType}`);
  return { id: section.id, ref: `${specRef}/sections/s-${section.seq}` };
}

const row = async (id: string) => (await db.select().from(docSections).where(eq(docSections.id, id)))[0];
const liveCount = async () =>
  (await db.select().from(docSections).where(and(eq(docSections.docId, docId), ne(docSections.status, "deleted")))).length;

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("sec");
  memexId = seeded.memexId;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
  const doc = await createDocDraft(memexId, "Section fold", "Exercises the section tool.", "spec");
  docId = doc.id;
  specRef = `${seeded.slug}/main/specs/${doc.handle}`;
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

describe("section(verb: add)", () => {
  it("adds a section on the document named by ref and answers with its ref", async () => {
    const before = await liveCount();
    const out = await call({ verb: "add", ref: specRef, sectionType: "risks", content: "What can go wrong." });
    expect(out).toMatch(/^Added "Risks" section \(ref: .+\/sections\/s-\d+\)\.$/);
    expect(await liveCount()).toBe(before + 1);
  });

  it("refuses a section ref: add takes the document's ref, and writes nothing", async () => {
    const s = await seedSection("not-a-doc");
    const before = await liveCount();
    await expect(call({ verb: "add", ref: s.ref, sectionType: "nested", content: "x" })).rejects.toThrow(
      /section\(verb: "add"\) expects a doc-level ref; got section/,
    );
    expect(await liveCount()).toBe(before);
  });

  it("refuses an edit argument rather than dropping it, and writes nothing", async () => {
    const before = await liveCount();
    await expect(
      call({ verb: "add", ref: specRef, sectionType: "stray", content: "x", oldText: "x", newText: "y" }),
    ).rejects.toThrow(/does not take `oldText`, `newText`/);
    expect(await liveCount()).toBe(before);
  });
});

describe("section(verb: update)", () => {
  it("replaces the body of the section named by ref", async () => {
    const s = await seedSection("update-me");
    await call({ verb: "update", ref: s.ref, content: "Rewritten." });
    expect((await row(s.id)).content).toBe("Rewritten.");
  });

  it("accepts an empty content, which clears the body, as update_section did", async () => {
    const s = await seedSection("update-clear");
    await call({ verb: "update", ref: s.ref, content: "" });
    expect((await row(s.id)).content).toBe("");
  });

  it("needs content to be present, and changes nothing without it", async () => {
    const s = await seedSection("update-missing");
    await expect(call({ verb: "update", ref: s.ref })).rejects.toThrow(/needs `content`/);
    expect((await row(s.id)).content).toBe("Alpha beta gamma.");
  });

  it("refuses a doc ref: every verb but add takes a section ref", async () => {
    await expect(call({ verb: "update", ref: specRef, content: "x" })).rejects.toThrow(
      /section\(verb: "update"\) expects a section ref; got spec/,
    );
  });

  it("refuses a title, which it would have dropped, points to retitle, and changes nothing", async () => {
    const s = await seedSection("keep-title");
    await expect(call({ verb: "update", ref: s.ref, content: "New body.", title: "New heading" })).rejects.toThrow(
      /does not take `title`\. The heading is changed with section\(verb: "retitle"\)\./,
    );
    const r = await row(s.id);
    expect(r.title).toBe("Title keep-title");
    expect(r.content).toBe("Alpha beta gamma.");
  });

  it("refuses a find/replace pair and points to edit", async () => {
    const s = await seedSection("no-pair");
    await expect(
      call({ verb: "update", ref: s.ref, content: "x", oldText: "Alpha", newText: "Omega" }),
    ).rejects.toThrow(/does not take `oldText`, `newText`\. A find\/replace is section\(verb: "edit"\)\./);
    expect((await row(s.id)).content).toBe("Alpha beta gamma.");
  });
});

describe("section(verb: edit)", () => {
  it("replaces exactly the one match", async () => {
    const s = await seedSection("edit-me");
    const out = await call({ verb: "edit", ref: s.ref, oldText: "beta", newText: "delta" });
    expect(out).toMatch(/^Section edited: 1 occurrence\(s\) replaced/);
    expect((await row(s.id)).content).toBe("Alpha delta gamma.");
  });

  it("accepts an empty newText, which deletes the match", async () => {
    const s = await seedSection("edit-delete");
    await call({ verb: "edit", ref: s.ref, oldText: " beta", newText: "" });
    expect((await row(s.id)).content).toBe("Alpha gamma.");
  });

  it("needs newText to be present, and changes nothing without it", async () => {
    const s = await seedSection("edit-missing");
    await expect(call({ verb: "edit", ref: s.ref, oldText: "beta" })).rejects.toThrow(/needs `newText`/);
    expect((await row(s.id)).content).toBe("Alpha beta gamma.");
  });

  it("refuses a whole body and points to update", async () => {
    const s = await seedSection("edit-content");
    await expect(
      call({ verb: "edit", ref: s.ref, oldText: "beta", newText: "delta", content: "Whole new body." }),
    ).rejects.toThrow(/does not take `content`\. The whole body is replaced with section\(verb: "update"\)\./);
    expect((await row(s.id)).content).toBe("Alpha beta gamma.");
  });
});

describe("section(verb: retitle)", () => {
  it("changes the heading and leaves the body untouched", async () => {
    const s = await seedSection("retitle-me");
    await call({ verb: "retitle", ref: s.ref, title: "Renamed" });
    const r = await row(s.id);
    expect(r.title).toBe("Renamed");
    expect(r.content).toBe("Alpha beta gamma.");
  });

  it("refuses a body rather than dropping it, and changes nothing", async () => {
    const s = await seedSection("retitle-content");
    await expect(call({ verb: "retitle", ref: s.ref, title: "Renamed", content: "x" })).rejects.toThrow(
      /does not take `content`/,
    );
    expect((await row(s.id)).title).toBe("Title retitle-content");
  });

  it("stamps who retitled it [per std-32]", async () => {
    const s = await seedSection("retitle-actor");
    await call({ verb: "retitle", ref: s.ref, title: "Attributed" });
    expect((await row(s.id)).actorUserId).toBe(userId);
  });
});

describe("section(verb: delete) and section(verb: restore)", () => {
  it("delete hides the section; restore brings it back with its s-N, its status and the end of the order", async () => {
    const s = await seedSection("round-trip");
    const before = await row(s.id);
    await call({ verb: "delete", ref: s.ref });
    expect((await row(s.id)).status).toBe("deleted");

    const out = await call({ verb: "restore", ref: s.ref });
    expect(out).toMatch(/^Section restored \(ref: .+\/sections\/s-\d+\) "Title round-trip", appended at the end of the document\.$/);
    const after = await row(s.id);
    expect(after.status).toBe(before.status);
    expect(after.seq).toBe(before.seq);
    const live = await db
      .select()
      .from(docSections)
      .where(and(eq(docSections.docId, docId), ne(docSections.status, "deleted")));
    expect(after.position).toBe(Math.max(...live.map((r) => r.position)));
  });

  // Each write is checked on its own: a section seeded and deleted without a ctx
  // carries no actor, so only the verb under test can have stamped it [per std-32].
  it("delete stamps who deleted it", async () => {
    const s = await seedSection("delete-actor");
    expect((await row(s.id)).actorUserId).toBeNull();
    await call({ verb: "delete", ref: s.ref });
    expect((await row(s.id)).actorUserId).toBe(userId);
  });

  it("restore stamps who restored it", async () => {
    const s = await seedSection("restore-actor");
    await deleteSection(memexId, s.id);
    expect((await row(s.id)).actorUserId).toBeNull();
    await call({ verb: "restore", ref: s.ref });
    expect((await row(s.id)).actorUserId).toBe(userId);
  });

  it("restore numbers from the live sections only, so a deleted row's stale position leaves no gap", async () => {
    const a = await seedSection("gap-a");
    const b = await seedSection("gap-b");
    await call({ verb: "delete", ref: a.ref });
    // b now sits one place lower; deleting it leaves its stale position on the row.
    await call({ verb: "delete", ref: b.ref });
    const live = await db
      .select()
      .from(docSections)
      .where(and(eq(docSections.docId, docId), ne(docSections.status, "deleted")));
    const liveMax = Math.max(...live.map((r) => r.position));
    await call({ verb: "restore", ref: a.ref });
    expect((await row(a.id)).position).toBe(liveMax + 1);
  });

  it("add numbers from the live sections only, so a deleted last section leaves no gap", async () => {
    const last = await seedSection("gap-last");
    await call({ verb: "delete", ref: last.ref });
    const live = await db
      .select()
      .from(docSections)
      .where(and(eq(docSections.docId, docId), ne(docSections.status, "deleted")));
    const liveMax = Math.max(...live.map((r) => r.position));
    const out = await call({ verb: "add", ref: specRef, sectionType: "after-gap", content: "x" });
    const seq = Number(/sections\/s-(\d+)/.exec(out)![1]);
    const [added] = await db
      .select()
      .from(docSections)
      .where(and(eq(docSections.docId, docId), eq(docSections.seq, seq)));
    expect(added.position).toBe(liveMax + 1);
  });

  it("restore refuses a section that is not deleted, and changes nothing", async () => {
    const s = await seedSection("still-live");
    const before = await row(s.id);
    await expect(call({ verb: "restore", ref: s.ref })).rejects.toThrow(/Only deleted sections can be restored/);
    expect((await row(s.id)).position).toBe(before.position);
  });

  it("delete refuses any argument but ref, and leaves the section live", async () => {
    const s = await seedSection("delete-alone");
    await expect(call({ verb: "delete", ref: s.ref, content: "x" })).rejects.toThrow(/does not take `content`/);
    expect((await row(s.id)).status).not.toBe("deleted");
  });
});

describe("section dispatch", () => {
  it.each([undefined, "remove", "constructor", "__proto__"])(
    "refuses verb %s before any lookup or write",
    async (verb) => {
      const s = await seedSection(`verb-${String(verb)}`);
      await expect(call({ verb, ref: s.ref })).rejects.toThrow(/^Invalid arguments for tool section: /);
      expect((await row(s.id)).status).not.toBe("deleted");
    },
  );
});
