// spec-628 t-1 — a Skill keeps its optional SKILL.md frontmatter (license,
// compatibility, metadata, allowed-tools) instead of silently dropping it.
//
// Driven through the service interface (createSkill / editSkill / getSkill /
// listSkills) against the real test DB, so the claim covers the write, the
// documents.skill_frontmatter column (0182) and the reconstruct read path together.
//
// AC coverage (spec-628):
//   ac-1, ac-6 — every optional key comes back from create, edit and getSkill, and a
//                reparse is deep-equal to the submitted frontmatter
//   ac-2       — no validator-allowed field is dropped without a signal (all stored)
//   ac-3, ac-9 — a new SKILL.md replaces the stored keys; a capabilities-only edit
//                keeps them
//   ac-4, ac-8 — a Skill whose column is NULL (every pre-0182 Skill) reads back
//                byte-identical to the pre-0182 output; the column is nullable
//                json (not jsonb, so authored key order survives), no default
//   ac-7, ac-10 — allowed-tools changes no capability flag, list item or agent
//                skill summary; the list item carries no optional key
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../../db/connection.js";
import { documents, memexes } from "../../db/schema.js";
import { makeTestMemex } from "../test-helpers.js";
import { createSkill, editSkill, getSkill, listSkills } from "./skills-service.js";
import { formatSkillCatalogueAppendix } from "./skill-catalogue.js";
import { parseSkillMd } from "./parse-skill-md.js";
import { reconstructSkillMd } from "./reconstruct-skill-md.js";

const ac = (n: number) => `mindset-prod/memex-building-itself/specs/spec-628/acs/ac-${n}`;

const DESCRIPTION = "Checks the optional frontmatter round-trip.";
const BODY = "# Frontmatter\n\nFollow these steps.";

/** Optional frontmatter lines, in authored order. `metadata` values are strings
 *  (the agentskills.io shape; parseSkillMd carries metadata values as strings). */
const FULL_OPTIONAL = [
  "license: MIT",
  "compatibility: Requires git and network access",
  "metadata:",
  "  author: skills-team",
  '  version: "1.2"',
  "allowed-tools:",
  "  - Read",
  "  - Bash(git:*)",
];

function skillMd(name: string, optional: readonly string[] = FULL_OPTIONAL): string {
  return ["---", `name: ${name}`, `description: ${DESCRIPTION}`, ...optional, "---", "", BODY, ""].join(
    "\n",
  );
}

/** Frontmatter as a reader of the SKILL.md sees it. Parsed-against-parsed, so the
 *  comparison never depends on a hand-written expectation of the parser's coercions. */
const frontmatterOf = (md: string) => parseSkillMd(md).frontmatter;

/** True when the Skill's column is SQL NULL (not a json `null` literal — both read
 *  back as JS null through the driver, so the predicate decides). */
async function columnIsSqlNull(handle: string): Promise<boolean> {
  const rows = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.memexId, memexId),
        eq(documents.handle, handle),
        isNull(documents.skillFrontmatter),
      ),
    );
  return rows.length === 1;
}

let memexId: string;

beforeAll(async () => {
  memexId = await makeTestMemex("skl-fm");
});

afterAll(async () => {
  await db.delete(memexes).where(inArray(memexes.id, [memexId])).catch(() => {});
});

describe("optional SKILL.md frontmatter round-trip (spec-628)", () => {
  it("returns license, compatibility, metadata and allowed-tools from create and getSkill", async () => {
    tagAc(ac(1));
    tagAc(ac(2));
    tagAc(ac(6));
    const submitted = skillMd("fm-create");

    const created = await createSkill(memexId, { skillMd: submitted });
    const fetched = await getSkill(memexId, created.handle);

    expect(frontmatterOf(created.skillMd)).toEqual(frontmatterOf(submitted));
    expect(frontmatterOf(fetched.skillMd)).toEqual(frontmatterOf(submitted));
    // The create result and the later read are the same SKILL.md, byte for byte.
    expect(created.skillMd).toBe(fetched.skillMd);
    // name / description stay authoritative from title / description.
    expect(fetched.name).toBe("fm-create");
    expect(fetched.description).toBe(DESCRIPTION);
    expect(parseSkillMd(fetched.skillMd).body).toBe(BODY);
  });

  it("stores the optional keys minus name and description, and NULL when there are none", async () => {
    tagAc(ac(6));
    tagAc(ac(8));
    const withExtras = await createSkill(memexId, { skillMd: skillMd("fm-stored") });
    const [row] = await db
      .select({ fm: documents.skillFrontmatter })
      .from(documents)
      .where(and(eq(documents.memexId, memexId), eq(documents.handle, withExtras.handle)));
    const { name: _n, description: _d, ...optional } = frontmatterOf(skillMd("fm-stored"));
    expect(row.fm).toEqual(optional);

    const plain = await createSkill(memexId, { skillMd: skillMd("fm-plain", []) });
    expect(await columnIsSqlNull(plain.handle)).toBe(true);
  });

  it("an edit with a new SKILL.md replaces the stored keys; one that drops a key removes it", async () => {
    tagAc(ac(1));
    tagAc(ac(3));
    tagAc(ac(9));
    const created = await createSkill(memexId, { skillMd: skillMd("fm-edit") });

    const withoutLicense = skillMd(
      "fm-edit",
      FULL_OPTIONAL.filter((line) => line !== "license: MIT"),
    );
    const edited = await editSkill(memexId, created.handle, { skillMd: withoutLicense });
    const fetched = await getSkill(memexId, created.handle);

    expect(frontmatterOf(edited.skillMd)).toEqual(frontmatterOf(withoutLicense));
    expect(frontmatterOf(fetched.skillMd)).toEqual(frontmatterOf(withoutLicense));
    expect(frontmatterOf(fetched.skillMd)).not.toHaveProperty("license");
    expect(edited.skillMd).toBe(fetched.skillMd);

    // A SKILL.md with no optional key at all clears the column back to NULL.
    await editSkill(memexId, created.handle, { skillMd: skillMd("fm-edit", []) });
    expect(await columnIsSqlNull(created.handle)).toBe(true);
    expect(frontmatterOf((await getSkill(memexId, created.handle)).skillMd)).toEqual({
      name: "fm-edit",
      description: DESCRIPTION,
    });
  });

  it("an edit without a SKILL.md (capabilities or files only) leaves the stored keys as they were", async () => {
    tagAc(ac(3));
    tagAc(ac(9));
    const submitted = skillMd("fm-caps");
    const created = await createSkill(memexId, { skillMd: submitted });
    const storedColumn = async () => {
      const [row] = await db
        .select({ fm: documents.skillFrontmatter })
        .from(documents)
        .where(and(eq(documents.memexId, memexId), eq(documents.handle, created.handle)));
      return row.fm;
    };
    const before = await storedColumn();
    expect(before).not.toBeNull();

    /** Each edit without skill_md must leave the column, the edit result and the
     *  later read exactly as they were. */
    const expectUnchanged = async (edited: { skillMd: string }) => {
      expect(await storedColumn()).toEqual(before);
      expect(edited.skillMd).toBe(created.skillMd);
      expect((await getSkill(memexId, created.handle)).skillMd).toBe(created.skillMd);
    };

    // Capabilities only (a doc-column UPDATE runs, without skill_md).
    const capsEdit = await editSkill(memexId, created.handle, {
      capabilities: { codebaseAccess: true, codeEditing: false, externalTools: true },
    });
    expect(capsEdit.capabilities.codebaseAccess).toBe(true);
    await expectUnchanged(capsEdit);

    // Files only: `skill(verb: "edit", files)` adds a file.
    const file = { path: "notes/readme.md", contentType: "text/markdown", text: "v1" };
    await expectUnchanged(await editSkill(memexId, created.handle, { files: [file] }));

    // `skill_file` has no service entry point of its own: its handler calls editSkill
    // with filePaths "existing-only" (replace) or removeFiles (delete).
    await expectUnchanged(
      await editSkill(memexId, created.handle, {
        files: [{ ...file, text: "v2" }],
        filePaths: "existing-only",
      }),
    );
    await expectUnchanged(
      await editSkill(memexId, created.handle, {
        removeFiles: [file.path],
        filePaths: "existing-only",
      }),
    );
  });

  it("a Skill whose column is NULL reads back byte-identical to the pre-0182 output", async () => {
    tagAc(ac(4));
    tagAc(ac(8));
    const created = await createSkill(memexId, { skillMd: skillMd("fm-legacy") });
    // Simulate a Skill written before 0182: the column is NULL.
    await db
      .update(documents)
      .set({ skillFrontmatter: null })
      .where(and(eq(documents.memexId, memexId), eq(documents.handle, created.handle)));
    expect(await columnIsSqlNull(created.handle)).toBe(true);

    const fetched = await getSkill(memexId, created.handle);
    // Exactly what get_skill returned before spec-628: name + description + body.
    expect(fetched.skillMd).toBe(
      reconstructSkillMd({ name: "fm-legacy", description: DESCRIPTION, body: BODY }),
    );

    // Still editable, still validated the same way.
    const edited = await editSkill(memexId, created.handle, {
      capabilities: { codebaseAccess: false, codeEditing: true, externalTools: false },
    });
    expect(edited.skillMd).toBe(fetched.skillMd);
  });

  it("emits the optional keys in exactly the authored order, top-level and nested", async () => {
    tagAc(ac(1));
    tagAc(ac(6));
    tagAc(ac(8));
    // Orders a sorting store would change: jsonb (the column's first draft) orders
    // keys by length then bytes, so `license` (7) would jump ahead of `metadata`
    // (8), `beta` ahead of `zeta`, and `license` ahead of `compatibility` (13).
    const createOrder = ["metadata:", "  zeta: z", "  beta: b", "license: MIT"];
    const editOrder = ["compatibility: Needs git", "metadata:", "  zeta: z2", "  beta: b2", "license: Apache-2.0"];
    const head = (optional: readonly string[]) =>
      ["---", "name: fm-order", `description: ${DESCRIPTION}`, ...optional, "---", ""].join("\n");

    const created = await createSkill(memexId, { skillMd: skillMd("fm-order", createOrder) });
    expect(created.skillMd.startsWith(head(createOrder))).toBe(true);
    expect((await getSkill(memexId, created.handle)).skillMd.startsWith(head(createOrder))).toBe(true);

    const edited = await editSkill(memexId, created.handle, {
      skillMd: skillMd("fm-order", editOrder),
    });
    expect(edited.skillMd.startsWith(head(editOrder))).toBe(true);
    expect((await getSkill(memexId, created.handle)).skillMd.startsWith(head(editOrder))).toBe(true);
  });

  it("documents.skill_frontmatter is a nullable json column with no default", async () => {
    tagAc(ac(8));
    const result = await db.execute(sql`
      SELECT data_type, is_nullable, column_default
        FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'documents'
         AND column_name = 'skill_frontmatter'`);
    const rows = (result as unknown as { rows?: unknown[] }).rows ?? (result as unknown as unknown[]);
    expect(rows).toEqual([{ data_type: "json", is_nullable: "YES", column_default: null }]);
  });

  it("allowed-tools changes no capability flag, list item or agent skill summary", async () => {
    tagAc(ac(7));
    tagAc(ac(10));
    const without = FULL_OPTIONAL.filter(
      (line) => !line.startsWith("allowed-tools") && !line.startsWith("  - "),
    );
    const created = await createSkill(memexId, { skillMd: skillMd("fm-tools", without) });

    const listItem = async () => {
      const item = (await listSkills(memexId)).find((s) => s.handle === created.handle);
      if (!item) throw new Error("skill missing from listSkills");
      const { lastUpdatedAt: _ignored, ...rest } = item;
      return rest;
    };
    const capsBefore = (await getSkill(memexId, created.handle)).capabilities;
    const itemBefore = await listItem();
    const summaryBefore = await formatSkillCatalogueAppendix(memexId);

    await editSkill(memexId, created.handle, { skillMd: skillMd("fm-tools") });
    const after = await getSkill(memexId, created.handle);
    expect(frontmatterOf(after.skillMd)).toHaveProperty("allowed-tools");

    expect(after.capabilities).toEqual(capsBefore);
    expect(await listItem()).toEqual(itemBefore);
    expect(await formatSkillCatalogueAppendix(memexId)).toBe(summaryBefore);
  });

  it("the list item carries no optional frontmatter key", async () => {
    tagAc(ac(10));
    const created = await createSkill(memexId, { skillMd: skillMd("fm-list") });
    const item = (await listSkills(memexId)).find((s) => s.handle === created.handle);
    expect(item).toBeDefined();
    expect(Object.keys(item!).sort()).toEqual(
      ["capabilities", "description", "handle", "lastUpdatedAt", "name", "ref"].sort(),
    );
    expect(await formatSkillCatalogueAppendix(memexId)).not.toMatch(/MIT|allowed-tools|Bash\(git/);
  });
});
