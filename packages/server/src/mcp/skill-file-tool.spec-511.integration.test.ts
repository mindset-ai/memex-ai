// spec-511 t-11 (dec-3 c-15, option 2): the Skill write surface splits along what
// destroys bytes. skill(verb: "edit") only ADDS auxiliary files — an existing path or
// a removal is refused before any write — and skill_file(delete | replace), annotated
// destructive, is the one tool that removes or overwrites a file. Exercised through
// the real handlers and the real Skills service over a seeded Memex, so the refusals
// are proven to leave the stored files and the SKILL.md untouched.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { inArray } from "drizzle-orm";
import { db } from "../db/connection.js";
import { memexes } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { resolveWorkspaceForRead } from "./auth.js";
import { skillsTools } from "../agent/handlers/skills.js";
import type { ToolCtx, ToolSpec } from "../agent/handlers/tool-contract.js";
import { reconstructSkillMd } from "../services/skills/reconstruct-skill-md.js";

const AC_8 = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-8";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

let memexId: string;
let ns: string;
let userId: string;

const specByName = (name: string): ToolSpec => {
  const s = skillsTools.find((t) => t.name === name);
  if (!s) throw new Error(`skills tool ${name} not found`);
  return s;
};

function ctx(): ToolCtx {
  return {
    userId,
    channel: "mcp",
    verbose: false,
    resolveMemex: async (memex?: string) =>
      (await resolveWorkspaceForRead(userId, memex, undefined)).memexId,
  } as unknown as ToolCtx;
}

const call = (name: string, input: Record<string, unknown>): Promise<string> =>
  specByName(name).handler(input, ctx());

const text = (path: string, body: string) => ({ path, text: body });

/** A fresh Skill per test, carrying two text auxiliary files whose contents are "A1" and "B1". */
async function seedSkill(name: string): Promise<string> {
  const created = await call("skill", {
    verb: "create",
    memex: `${ns}/main`,
    skill_md: reconstructSkillMd({ name, description: "Seed. Use when: testing files.", body: "Seed body." }),
    files: [text("a.md", "A1"), text("b.md", "B1")],
  });
  return `${ns}/main/skills/${created.match(/skills\/(skill-\d+)/)![1]}`;
}

const fileText = (ref: string, path: string) => call("get_skill", { ref, path });
const toc = (ref: string) => call("get_skill", { ref });

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("skf");
  memexId = seeded.memexId;
  ns = seeded.slug;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
});

afterAll(async () => {
  await db.delete(memexes).where(inArray(memexes.id, [memexId])).catch(() => {});
});

describe("skill(verb: edit) only adds files (spec-511 dec-3)", () => {
  it("adds a file at a new path", async () => {
    tagAc(AC_8);
    const ref = await seedSkill("edit-adds");
    await call("skill", { verb: "edit", ref, files: [text("c.md", "C1")] });
    expect(await fileText(ref, "c.md")).toContain("C1");
  });

  it("refuses a path that exists, before writing the SKILL.md sent with it", async () => {
    tagAc(AC_8);
    const ref = await seedSkill("edit-refuses-existing");
    await expect(
      call("skill", {
        verb: "edit",
        ref,
        skill_md: reconstructSkillMd({ name: "edit-refuses-existing", description: "Changed. Use when: never.", body: "Changed body." }),
        files: [text("c.md", "C1"), text("a.md", "A2")],
      }),
    ).rejects.toThrow(/already exist on the Skill: a\.md\..*skill_file\(verb: "replace"/s);
    expect(await fileText(ref, "a.md")).toContain("A1");
    const after = await toc(ref);
    expect(after).toContain("Seed body.");
    expect(after).not.toContain("c.md");
  });

  it("refuses remove_files instead of ignoring it, and removes nothing", async () => {
    tagAc(AC_8);
    const ref = await seedSkill("edit-refuses-remove");
    await expect(
      call("skill", { verb: "edit", ref, remove_files: ["a.md"] }),
    ).rejects.toThrow(/skill_file\(verb: "delete", ref, paths\)/);
    expect(await fileText(ref, "a.md")).toContain("A1");
  });

  it("refuses the same path twice in one call", async () => {
    const ref = await seedSkill("edit-refuses-repeat");
    await expect(
      call("skill", { verb: "edit", ref, files: [text("c.md", "C1"), text("c.md", "C2")] }),
    ).rejects.toThrow(/repeated: c\.md/);
    expect(await toc(ref)).not.toContain("c.md");
  });
});

describe("skill_file removes or overwrites existing files (spec-511 dec-3)", () => {
  it("is the only Skill tool annotated destructive", () => {
    tagAc(AC_8);
    expect(specByName("skill_file").annotations.destructiveHint).toBe(true);
    expect(specByName("skill").annotations.destructiveHint).toBe(false);
  });

  it("replace overwrites existing files and leads with the Skill ref", async () => {
    tagAc(AC_8);
    const ref = await seedSkill("file-replace");
    const out = await call("skill_file", { verb: "replace", ref, files: [text("a.md", "A2")] });
    expect(out.startsWith(`ref: ${ref}\n`)).toBe(true);
    expect(out).toContain("Overwrote 1 file(s)");
    expect(out).not.toMatch(UUID);
    expect(await fileText(ref, "a.md")).toContain("A2");
    expect(await fileText(ref, "b.md")).toContain("B1");
  });

  it("replace refuses a path that does not exist, and overwrites none of the others", async () => {
    tagAc(AC_8);
    const ref = await seedSkill("file-replace-missing");
    await expect(
      call("skill_file", { verb: "replace", ref, files: [text("a.md", "A2"), text("new.md", "N")] }),
    ).rejects.toThrow(/do not exist on the Skill: new\.md\..*skill\(verb: "edit"/s);
    expect(await fileText(ref, "a.md")).toContain("A1");
  });

  it("delete removes the named files", async () => {
    tagAc(AC_8);
    const ref = await seedSkill("file-delete");
    const out = await call("skill_file", { verb: "delete", ref, paths: ["a.md"] });
    expect(out).toContain(`ref: ${ref}\nRemoved 1 file(s)`);
    const after = await toc(ref);
    expect(after).not.toContain("a.md");
    expect(after).toContain("b.md");
  });

  it("delete refuses a path that does not exist, and removes none of the others", async () => {
    tagAc(AC_8);
    const ref = await seedSkill("file-delete-missing");
    await expect(
      call("skill_file", { verb: "delete", ref, paths: ["a.md", "nope.md"] }),
    ).rejects.toThrow(/do not exist on the Skill: nope\.md/);
    expect(await toc(ref)).toContain("a.md");
  });

  it.each([
    [{ verb: "delete" }, /needs `paths`/],
    [{ verb: "replace" }, /needs `files`/],
    [{ verb: "delete", paths: ["a.md"], files: [text("a.md", "x")] }, /takes `paths`, not `files`/],
    [{ verb: "replace", files: [text("a.md", "x")], paths: ["a.md"] }, /takes `files`, not `paths`/],
    [{ verb: "purge", paths: ["a.md"] }, /Unknown verb "purge" for `skill_file`/],
    [{ verb: "delete", paths: ["a.md", "a.md"] }, /repeated: a\.md/],
  ])("refuses %j before touching the Skill", async (args, message) => {
    const ref = await seedSkill(`file-shape-${Math.random().toString(36).slice(2, 8)}`);
    await expect(call("skill_file", { ref, ...args })).rejects.toThrow(message);
    expect(await fileText(ref, "a.md")).toContain("A1");
  });
});

describe("skill refuses an unknown verb instead of archiving (in-app path skips zod)", () => {
  it("leaves the Skill active", async () => {
    const ref = await seedSkill("unknown-verb");
    await expect(call("skill", { verb: "purge", ref })).rejects.toThrow(/Unknown verb "purge" for `skill`/);
    expect(await toc(ref)).toContain("Seed body.");
  });
});
