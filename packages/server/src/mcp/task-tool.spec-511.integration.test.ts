// spec-511 t-13: create_task and update_task fold into one `task` tool, verbs create
// and update; the hard delete keeps a tool of its own, task_delete, so its
// destructiveHint never rides on the additive verbs [per std-54]. The two verbs share
// one schema, so create's required title/description are no longer schema-required:
// the handler refuses a create without them, and refuses update-only arguments on a
// create, before any lookup or write. The in-app path does not run the zod schema
// (spec-511 issue-5), so these checks are the ones that hold there. Exercised through
// executeServerTool, and every refusal is checked against the stored rows.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { resolveRetiredCall, retiredToolNames, toolManifest } from "@memex/shared";
import { db } from "../db/connection.js";
import { memexes, tasks } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createDocDraft, updateDocStatus } from "../services/documents.js";
import { executeServerTool } from "../agent/tools.js";
import { toolSpecs } from "../agent/tool-specs.js";

const AC_DESTRUCTIVE = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-8";
const AC_ALIAS = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-11";

let memexId: string;
let slug: string;
let userId: string;

const run = (tool: string, input: Record<string, unknown>): Promise<string> =>
  executeServerTool(memexId, tool, input, userId);

/** Run an OLD name exactly as the alias layer rewrites it. */
function runRetired(name: string, args: Record<string, unknown>): Promise<string> {
  const resolved = resolveRetiredCall(name, args);
  if (resolved?.kind !== "dispatch") throw new Error(`${name} does not dispatch`);
  return run(resolved.tool, resolved.arguments);
}

async function makeSpec(title: string, status: "specify" | "build" = "build") {
  const doc = await createDocDraft(memexId, title, "purpose", "spec");
  await updateDocStatus(memexId, doc.id, status);
  return { id: doc.id, ref: `${slug}/main/specs/${doc.handle}` };
}

const taskRows = (docId: string) => db.select().from(tasks).where(eq(tasks.docId, docId));

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("tkt");
  memexId = seeded.memexId;
  slug = seeded.slug;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

describe("the task tool's surface", () => {
  it("one `task` tool with create and update, and the hard delete in task_delete alone", () => {
    tagAc(AC_DESTRUCTIVE);
    const task = toolManifest.find((e) => e.name === "task")!;
    expect(Object.keys(task.verbs).sort()).toEqual(["create", "update"]);
    expect(Object.values(task.verbs).every((v) => !v.destructive)).toBe(true);
    const del = toolManifest.find((e) => e.name === "task_delete")!;
    expect(Object.keys(del.verbs)).toEqual(["delete"]);
    expect(del.verbs.delete.destructive).toBe(true);
    // The registered specs carry the same truth the client sees.
    expect(toolSpecs.find((s) => s.name === "task")!.annotations?.destructiveHint).toBe(false);
    expect(toolSpecs.find((s) => s.name === "task_delete")!.annotations?.destructiveHint).toBe(true);
    // Every verb keeps the home phase its old tool had (spec-464 dec-7/8/9).
    expect(task.verbs.create.homePhase).toBe("build");
    expect(task.verbs.update.homePhase).toBe("build");
    expect(del.verbs.delete.homePhase).toBe("build");
  });

  it("the three old names alias to it and are gone from the surface", () => {
    tagAc(AC_ALIAS);
    expect(retiredToolNames.create_task).toMatchObject({ tool: "task", verb: "create" });
    expect(retiredToolNames.update_task).toMatchObject({ tool: "task", verb: "update" });
    expect(retiredToolNames.delete_task).toMatchObject({ tool: "task_delete", verb: "delete" });
    for (const gone of ["create_task", "update_task", "delete_task"]) {
      expect(toolManifest.some((e) => e.name === gone), `${gone} is still a live tool`).toBe(false);
    }
  });

  it("refuses an unknown verb, prototype keys included, and writes nothing", async () => {
    const spec = await makeSpec("Unknown verb");
    for (const verb of ["delete", "constructor", "__proto__", undefined]) {
      await expect(
        run("task", { verb, ref: spec.ref, title: "t", description: "d" }),
      ).rejects.toThrow(/^Invalid arguments for tool task: /);
    }
    expect(await taskRows(spec.id)).toHaveLength(0);
  });
});

describe("task(verb: create)", () => {
  it("creates a task and answers with its ref", async () => {
    const spec = await makeSpec("Create");
    const out = await run("task", { verb: "create", ref: spec.ref, title: "Ship it", description: "Do the work." });
    expect(out).toMatch(new RegExp(`^Task created: ref: ${spec.ref}/tasks/t-1 "Ship it"`));
    const rows = await taskRows(spec.id);
    expect(rows.map((r) => r.title)).toEqual(["Ship it"]);
  });

  it("needs a title and a description — create_task's required set — and writes nothing", async () => {
    const spec = await makeSpec("Needs");
    await expect(run("task", { verb: "create", ref: spec.ref, description: "d" })).rejects.toThrow(
      /`task\(verb: "create"\)` needs `title`/,
    );
    await expect(run("task", { verb: "create", ref: spec.ref, title: "t" })).rejects.toThrow(
      /`task\(verb: "create"\)` needs `description`/,
    );
    await expect(run("task", { verb: "create", ref: spec.ref, title: "", description: "" })).rejects.toThrow(
      /needs `title` and `description`/,
    );
    expect(await taskRows(spec.id)).toHaveLength(0);
  });

  it("refuses update-only arguments instead of dropping them, and writes nothing", async () => {
    const spec = await makeSpec("Forbids");
    for (const stray of [
      { status: "complete" },
      { addBlockerRef: `${spec.ref}/tasks/t-9` },
      { removeBlockerRef: `${spec.ref}/tasks/t-9` },
    ]) {
      await expect(
        run("task", { verb: "create", ref: spec.ref, title: "t", description: "d", ...stray }),
      ).rejects.toThrow(/`task\(verb: "create"\)` does not take/);
    }
    expect(await taskRows(spec.id)).toHaveLength(0);
  });

  it("is refused ahead of build by the phase gate, per verb, and writes nothing", async () => {
    const spec = await makeSpec("Ahead of build", "specify");
    await expect(
      run("task", { verb: "create", ref: spec.ref, title: "t", description: "d" }),
    ).rejects.toThrow();
    expect(await taskRows(spec.id)).toHaveLength(0);
  });

  it("an explicit null sectionRef on create is no sectionRef at all", async () => {
    const spec = await makeSpec("Null section");
    await run("task", { verb: "create", ref: spec.ref, title: "t", description: "d", sectionRef: null });
    const [row] = await taskRows(spec.id);
    expect(row.sectionRef ?? null).toBeNull();
  });
});

describe("task(verb: update)", () => {
  it("updates the status and the title in one call", async () => {
    const spec = await makeSpec("Update");
    await run("task", { verb: "create", ref: spec.ref, title: "Before", description: "d" });
    const out = await run("task", { verb: "update", ref: `${spec.ref}/tasks/t-1`, status: "in_progress", title: "After" });
    expect(out).toContain(`${spec.ref}/tasks/t-1`);
    const [row] = await taskRows(spec.id);
    expect(row).toMatchObject({ status: "in_progress", title: "After" });
  });

  it("needs only a ref, and still reports a call that changes nothing", async () => {
    const spec = await makeSpec("Update no-op");
    await run("task", { verb: "create", ref: spec.ref, title: "Same", description: "d" });
    await expect(run("task", { verb: "update" })).rejects.toThrow(/^Invalid arguments for tool task: [^]*→ at ref/);
    expect(await run("task", { verb: "update", ref: `${spec.ref}/tasks/t-1` })).toMatch(/^No-op: pass at least one of/);
  });

  it("refuses a document ref: update takes a task", async () => {
    const spec = await makeSpec("Update wrong kind");
    await expect(run("task", { verb: "update", ref: spec.ref, status: "complete" })).rejects.toThrow(
      /task\(verb: "update"\) expects a task ref/,
    );
  });
});

describe("the old names keep working through the alias layer (ac-11)", () => {
  it("create_task, update_task and delete_task reach the same rows as the new names", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-511/acs/ac-24"); // old names dispatch to their replacement (scope)
    tagAc(AC_ALIAS);
    const spec = await makeSpec("Aliases");
    await runRetired("create_task", { ref: spec.ref, title: "Old create", description: "d" });
    await runRetired("update_task", { ref: `${spec.ref}/tasks/t-1`, status: "complete" });
    expect((await taskRows(spec.id)).map((r) => [r.title, r.status])).toEqual([["Old create", "complete"]]);

    const out = await runRetired("delete_task", { ref: `${spec.ref}/tasks/t-1` });
    expect(out).toMatch(/Task ref: .*\/tasks\/t-1 "Old create" deleted\./);
    expect(await taskRows(spec.id)).toHaveLength(0);
  });
});
