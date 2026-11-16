// spec-627 t-3 — the write guard in parseAndValidate refuses a Skill whose body
// would not be stored as submitted.
//
// A correct parser never trips the guard, so the parser is mocked: while
// `parser.truncate` is on, parseSkillMd reproduces the skills-ref defect (the
// body ends at the next `---`). The guard must then refuse BEFORE any row is
// written. With the flag off the real parser runs, which proves the positive
// path: a body with a table and a rule round-trips through create and read.
//
// AC coverage (spec-627):
//   ac-1 — a body containing `---` is stored and read back as submitted
//   ac-3 — a create/edit that would alter the body is refused, never a success
//   ac-8 — parseAndValidate refuses with a ValidationError before any write
//   ac-9 — with the parser forced to drop content, no document row and no
//          skill-file manifest row exists afterwards
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

const parser = vi.hoisted(() => ({ truncate: false, dropStart: false }));

vi.mock("./parse-skill-md.js", async () => {
  const actual =
    await vi.importActual<typeof import("./parse-skill-md.js")>("./parse-skill-md.js");
  return {
    parseSkillMd: (raw: string) => {
      const parsed = actual.parseSkillMd(raw);
      if (parser.truncate) {
        // The old skills-ref behaviour: the body stops at the next `---`.
        return { ...parsed, body: parsed.body.split("---")[0].trim() };
      }
      if (parser.dropStart) {
        // The mirror defect: everything up to and including the body's first
        // `---` rule is dropped, so the kept part still follows a `---` line.
        const lines = parsed.body.split("\n");
        const rule = lines.findIndex((line) => line === "---");
        if (rule === -1) return parsed;
        return { ...parsed, body: lines.slice(rule + 1).join("\n").trim() };
      }
      return parsed;
    },
  };
});

import { db } from "../../db/connection.js";
import { documents, docSections, memexes, skillFiles } from "../../db/schema.js";
import { ValidationError } from "../../types/errors.js";
import { makeTestMemex } from "../test-helpers.js";
import { createSkill, editSkill, getSkill } from "./skills-service.js";
import { parseSkillMd } from "./parse-skill-md.js";

const AC = {
  storedWhole: "mindset-prod/memex-building-itself/specs/spec-627/acs/ac-1",
  refused: "mindset-prod/memex-building-itself/specs/spec-627/acs/ac-3",
  guard: "mindset-prod/memex-building-itself/specs/spec-627/acs/ac-8",
  guardFires: "mindset-prod/memex-building-itself/specs/spec-627/acs/ac-9",
} as const;

const BODY = [
  "Intro paragraph.",
  "",
  "| Item | Example |",
  "|---|---|",
  "| one | a---b |",
  "",
  "---",
  "",
  "## After the rule",
  "",
  "Closing text.",
].join("\n");

function skillMd(name: string, body = BODY): string {
  return ["---", `name: ${name}`, "description: Checks the body guard.", "---", "", body, ""].join("\n");
}

let memexId: string;

beforeAll(async () => {
  memexId = await makeTestMemex("skl-guard");
});

afterEach(() => {
  parser.truncate = false;
  parser.dropStart = false;
});

afterAll(async () => {
  await db.delete(memexes).where(inArray(memexes.id, [memexId])).catch(() => {});
});

/** Every Skill document and every skill-file manifest row in the test Memex. A
 *  refused create must leave both counts unchanged. */
async function skillRowCounts() {
  const docs = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.memexId, memexId), eq(documents.docType, "skill")));
  const files = await db
    .select({ id: skillFiles.id })
    .from(skillFiles)
    .innerJoin(documents, eq(skillFiles.skillDocId, documents.id))
    .where(eq(documents.memexId, memexId));
  return { docs: docs.length, files: files.length };
}

describe("Skill body guard (spec-627 t-3)", () => {
  it("refuses a create whose body the parser would truncate, and writes nothing", async () => {
    tagAc(AC.refused);
    tagAc(AC.guard);
    tagAc(AC.guardFires);
    const before = await skillRowCounts();
    parser.truncate = true;

    const create = createSkill(memexId, {
      skillMd: skillMd("guard-create"),
      files: [{ path: "notes/readme.md", contentType: "text/markdown", text: "aux" }],
    });

    await expect(create).rejects.toBeInstanceOf(ValidationError);
    await expect(create).rejects.toThrow(/not saved.*body would be altered/i);

    expect(await skillRowCounts()).toEqual(before);
  });

  it("refuses a create whose parser drops the start of the body up to a `---` rule", async () => {
    tagAc(AC.refused);
    tagAc(AC.guard);
    tagAc(AC.guardFires);
    const before = await skillRowCounts();
    parser.dropStart = true;

    const create = createSkill(memexId, { skillMd: skillMd("guard-drop-start") });

    await expect(create).rejects.toBeInstanceOf(ValidationError);
    await expect(create).rejects.toThrow(/not saved.*body would be altered/i);

    expect(await skillRowCounts()).toEqual(before);
  });

  it("refuses an edit whose body the parser would truncate, leaving the stored body untouched", async () => {
    tagAc(AC.refused);
    tagAc(AC.guard);

    const created = await createSkill(memexId, { skillMd: skillMd("guard-edit", "Original body.") });
    parser.truncate = true;

    await expect(
      editSkill(memexId, created.handle, { skillMd: skillMd("guard-edit") }),
    ).rejects.toThrow(/not saved.*body would be altered/i);

    parser.truncate = false;
    const read = await getSkill(memexId, created.handle);
    expect(parseSkillMd(read.skillMd).body).toBe("Original body.");
  });

  it("stores a body with a table and a rule whole, and reads it back byte-for-byte", async () => {
    tagAc(AC.storedWhole);
    tagAc(AC.guard);

    const created = await createSkill(memexId, { skillMd: skillMd("guard-positive") });
    expect(parseSkillMd(created.skillMd).body).toBe(BODY);

    const [section] = await db
      .select({ content: docSections.content })
      .from(docSections)
      .innerJoin(documents, eq(docSections.docId, documents.id))
      .where(and(eq(documents.memexId, memexId), eq(documents.title, "guard-positive")));
    expect(section.content).toBe(BODY);

    const read = await getSkill(memexId, created.handle);
    expect(parseSkillMd(read.skillMd).body).toBe(BODY);
  });
});
