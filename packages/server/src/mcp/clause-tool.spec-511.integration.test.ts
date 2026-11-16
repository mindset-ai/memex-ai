// spec-511 t-12: add_clause, edit_clause and delete_clause fold into one `clause` tool,
// which also gains restore (dec-3, c-15). Each verb refuses another verb's arguments
// instead of dropping them, so an agent can never report a change that never landed;
// the in-app path does not run the zod schema (spec-511 issue-5), so the handler checks
// what each verb needs itself. Exercised through executeServerTool, and every refusal
// is checked against the stored rows.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, asc, eq, ne } from "drizzle-orm";
import { db } from "../db/connection.js";
import { clauseRefs, docSections, memexes, standardClauses } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createStandard } from "../services/standards.js";
import { deleteClause } from "../services/clauses.js";
import { deleteSection } from "../services/sections.js";
import { executeServerTool } from "../agent/tools.js";

let memexId: string;
let userId: string;
let stdRef: string;
let stdHandle: string;
let docId: string;

const call = (input: Record<string, unknown>): Promise<string> =>
  executeServerTool(memexId, "clause", input, userId);

/** A fresh standard section, and its canonical ref. */
async function seedSection(sectionType: string): Promise<{ id: string; ref: string }> {
  const out = await executeServerTool(
    memexId,
    "section",
    { verb: "add", ref: stdRef, sectionType, clauses: [`First ${sectionType}.`] },
    userId,
  );
  const seq = Number(/sections\/s-(\d+)/.exec(out)![1]);
  const [row] = await db
    .select()
    .from(docSections)
    .where(and(eq(docSections.docId, docId), eq(docSections.seq, seq)));
  return { id: row.id, ref: `${stdRef}/sections/s-${seq}` };
}

/** Add a clause through the tool; returns its row id and cl-N ref. */
async function addClause(sectionRef: string, body: string): Promise<{ id: string; ref: string }> {
  const out = await call({ verb: "add", ref: sectionRef, body });
  const seq = Number(/clauses\/cl-(\d+)/.exec(out)![1]);
  const [row] = await db
    .select()
    .from(standardClauses)
    .where(and(eq(standardClauses.docId, docId), eq(standardClauses.seq, seq)));
  return { id: row.id, ref: `${stdRef}/clauses/cl-${seq}` };
}

const clause = async (id: string) =>
  (await db.select().from(standardClauses).where(eq(standardClauses.id, id)))[0];
const sectionContent = async (id: string) =>
  (await db.select().from(docSections).where(eq(docSections.id, id)))[0].content;
const liveBodies = async (sectionId: string) =>
  (
    await db
      .select()
      .from(standardClauses)
      .where(and(eq(standardClauses.sectionId, sectionId), ne(standardClauses.status, "deleted")))
      .orderBy(asc(standardClauses.position), asc(standardClauses.seq))
  ).map((c) => c.body);
const refCount = async (clauseId: string) =>
  (await db.select().from(clauseRefs).where(eq(clauseRefs.sourceClauseId, clauseId))).length;

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("cla");
  memexId = seeded.memexId;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
  const std = await createStandard(memexId, {
    title: "Clause fold",
    sections: [{ sectionType: "seed", content: "Seed." }],
  });
  docId = std.id;
  stdHandle = std.handle;
  stdRef = `${seeded.slug}/main/standards/${stdHandle}`;
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

describe("clause(verb: add)", () => {
  it("appends a clause to the standard section named by ref and answers with its cl-N", async () => {
    const s = await seedSection("add-append");
    const out = await call({ verb: "add", ref: s.ref, body: "Second rule." });
    expect(out).toMatch(/^Added clause cl-\d+ \(ref: .+\/clauses\/cl-\d+\)\.$/);
    expect(await liveBodies(s.id)).toEqual(["First add-append.", "Second rule."]);
  });

  it("inserts at position, moving the live siblings down", async () => {
    const s = await seedSection("add-insert");
    await call({ verb: "add", ref: s.ref, body: "Goes first.", position: 1 });
    expect(await liveBodies(s.id)).toEqual(["Goes first.", "First add-insert."]);
  });

  it("refuses a clause ref: add takes the section's ref, and writes nothing", async () => {
    const s = await seedSection("add-wrong-ref");
    const c = await addClause(s.ref, "A rule.");
    await expect(call({ verb: "add", ref: c.ref, body: "x" })).rejects.toThrow(
      /clause\(verb: "add"\) expects a standard section ref; got clause/,
    );
    expect(await liveBodies(s.id)).toEqual(["First add-wrong-ref.", "A rule."]);
  });

  it("needs body to be present, and writes nothing without it", async () => {
    const s = await seedSection("add-no-body");
    await expect(call({ verb: "add", ref: s.ref })).rejects.toThrow(/needs `body`/);
    expect(await liveBodies(s.id)).toEqual(["First add-no-body."]);
  });
});

describe("clause(verb: edit)", () => {
  it("replaces the body of the clause named by ref and regenerates the section", async () => {
    const s = await seedSection("edit-me");
    const c = await addClause(s.ref, "Old wording.");
    const out = await call({ verb: "edit", ref: c.ref, body: "New wording." });
    expect(out).toMatch(/^Clause cl-\d+ updated \(ref: .+\/clauses\/cl-\d+\)\.$/);
    expect((await clause(c.id)).body).toBe("New wording.");
    expect(await sectionContent(s.id)).toContain("New wording.");
  });

  it("refuses a position rather than dropping it, and changes nothing", async () => {
    const s = await seedSection("edit-position");
    const c = await addClause(s.ref, "Stays put.");
    const before = await clause(c.id);
    await expect(call({ verb: "edit", ref: c.ref, body: "Moved?", position: 1 })).rejects.toThrow(
      /does not take `position`\. `position` places a new clause; an edited clause keeps its place\./,
    );
    const after = await clause(c.id);
    expect(after.body).toBe("Stays put.");
    expect(after.position).toBe(before.position);
  });

  it("needs body to be present, and changes nothing without it", async () => {
    const s = await seedSection("edit-no-body");
    const c = await addClause(s.ref, "Unchanged.");
    await expect(call({ verb: "edit", ref: c.ref })).rejects.toThrow(/needs `body`/);
    expect((await clause(c.id)).body).toBe("Unchanged.");
  });

  it("refuses a section ref: edit takes a clause's cl-N", async () => {
    const s = await seedSection("edit-section-ref");
    await expect(call({ verb: "edit", ref: s.ref, body: "x" })).rejects.toThrow(
      /clause\(verb: "edit"\) expects a clause ref \(cl-N\); got section/,
    );
  });
});

describe("clause(verb: delete) and clause(verb: restore)", () => {
  it("delete drops the clause from the section; restore brings it back with its cl-N, its place and its text", async () => {
    const s = await seedSection("round-trip");
    const c = await addClause(s.ref, "Middle rule.");
    await addClause(s.ref, "Last rule.");
    const before = await clause(c.id);

    expect(await call({ verb: "delete", ref: c.ref })).toBe(
      `Clause cl-${before.seq} deleted (ref: ${c.ref}). clause(verb: "restore") brings it back.`,
    );
    expect((await clause(c.id)).status).toBe("deleted");
    expect(await sectionContent(s.id)).not.toContain("Middle rule.");

    const out = await call({ verb: "restore", ref: c.ref });
    expect(out).toMatch(/^Clause cl-\d+ restored \(ref: .+\/clauses\/cl-\d+\), back in its place in the section\.$/);
    const after = await clause(c.id);
    expect(after.status).toBe(before.status);
    expect(after.seq).toBe(before.seq);
    expect(await liveBodies(s.id)).toEqual(["First round-trip.", "Middle rule.", "Last rule."]);
    expect(await sectionContent(s.id)).toContain("Middle rule.");
  });

  it("an insert at the deleted clause's slot lands before it, as it would had the clause been live", async () => {
    const s = await seedSection("reclaim");
    const c = await addClause(s.ref, "Second.");
    await call({ verb: "delete", ref: c.ref });
    // Inserting at 2 moves every row from 2 on down one, the deleted one included
    // (#815 review M1), so the restored clause comes back after the newcomer.
    await call({ verb: "add", ref: s.ref, body: "Newcomer.", position: 2 });
    await call({ verb: "restore", ref: c.ref });
    expect(await liveBodies(s.id)).toEqual(["First reclaim.", "Newcomer.", "Second."]);
    // dec-5: live ordinals stay unique, so no order is left to the seq tiebreaker.
    const positions = (
      await db
        .select()
        .from(standardClauses)
        .where(and(eq(standardClauses.sectionId, s.id), ne(standardClauses.status, "deleted")))
    ).map((r) => r.position);
    expect(new Set(positions).size).toBe(positions.length);
  });

  it("restore keeps the clause's place relative to its neighbours when a clause was inserted before it meanwhile", async () => {
    const s = await seedSection("before");
    await addClause(s.ref, "B.");
    const c = await addClause(s.ref, "C.");
    await call({ verb: "delete", ref: c.ref });
    // An insert ahead of the deleted clause renumbers every live row after it.
    await call({ verb: "add", ref: s.ref, body: "N.", position: 1 });
    await call({ verb: "restore", ref: c.ref });
    expect(await liveBodies(s.id)).toEqual(["N.", "First before.", "B.", "C."]);
  });

  it("restore puts back a clause whose frozen position a live clause has since taken, ahead of it and without a tie", async () => {
    const s = await seedSection("legacy");
    const c = await addClause(s.ref, "Old.");
    await call({ verb: "delete", ref: c.ref });
    const frozen = (await clause(c.id)).position;
    // A clause deleted before deleted rows shifted with their neighbours kept a
    // frozen position that a live insert could then take. Recreate that state.
    const live = await addClause(s.ref, "Took its slot.");
    await db.update(standardClauses).set({ position: frozen }).where(eq(standardClauses.id, live.id));
    await call({ verb: "restore", ref: c.ref });
    expect(await liveBodies(s.id)).toEqual(["First legacy.", "Old.", "Took its slot."]);
    expect((await clause(c.id)).position).toBe(frozen);
    expect((await clause(live.id)).position).toBe(frozen + 1);
  });

  it("restore materializes the clause's handle mentions again, which delete dropped", async () => {
    const s = await seedSection("refs");
    const c = await addClause(s.ref, `See ${stdHandle} for the rule.`);
    expect(await refCount(c.id)).toBeGreaterThan(0);
    await call({ verb: "delete", ref: c.ref });
    expect(await refCount(c.id)).toBe(0);
    await call({ verb: "restore", ref: c.ref });
    expect(await refCount(c.id)).toBeGreaterThan(0);
  });

  it("restore refuses a clause that is not deleted, and changes nothing", async () => {
    const s = await seedSection("still-live");
    const c = await addClause(s.ref, "Live.");
    const before = await clause(c.id);
    await expect(call({ verb: "restore", ref: c.ref })).rejects.toThrow(/Only deleted clauses can be restored/);
    expect((await clause(c.id)).position).toBe(before.position);
  });

  it("restore refuses while the clause's section is deleted, names the section restore, and changes nothing", async () => {
    const s = await seedSection("hidden-section");
    const c = await addClause(s.ref, "Orphan.");
    await deleteClause(memexId, c.id);
    await deleteSection(memexId, s.id);
    await expect(call({ verb: "restore", ref: c.ref })).rejects.toThrow(
      /section s-\d+ is deleted\. Restore the section first with section\(verb: "restore"\)/,
    );
    expect((await clause(c.id)).status).toBe("deleted");
  });

  it("delete refuses any argument but ref, and leaves the clause live", async () => {
    const s = await seedSection("delete-alone");
    const c = await addClause(s.ref, "Keep me.");
    for (const [arg, value] of [["body", "x"], ["position", 1], ["facets", []], ["testability", { isObligation: true, testable: false }]] as const) {
      await expect(call({ verb: "delete", ref: c.ref, [arg]: value })).rejects.toThrow(
        new RegExp(`does not take \`${arg}\``),
      );
    }
    expect((await clause(c.id)).status).not.toBe("deleted");
  });

  it("restore refuses any argument but ref, and leaves the clause deleted", async () => {
    const s = await seedSection("restore-alone");
    const c = await addClause(s.ref, "Stay down.");
    await call({ verb: "delete", ref: c.ref });
    for (const [arg, value] of [["body", "x"], ["position", 1], ["facets", []], ["testability", { isObligation: true, testable: false }]] as const) {
      await expect(call({ verb: "restore", ref: c.ref, [arg]: value })).rejects.toThrow(
        new RegExp(`does not take \`${arg}\``),
      );
    }
    expect((await clause(c.id)).status).toBe("deleted");
  });
});

describe("clause dispatch", () => {
  it.each([undefined, "update", "constructor", "__proto__"])(
    "refuses verb %s before any lookup or write",
    async (verb) => {
      const s = await seedSection(`verb-${String(verb)}`);
      const c = await addClause(s.ref, "Untouched.");
      await expect(call({ verb, ref: c.ref })).rejects.toThrow(/^Invalid arguments for tool clause: /);
      expect((await clause(c.id)).status).not.toBe("deleted");
    },
  );
});
