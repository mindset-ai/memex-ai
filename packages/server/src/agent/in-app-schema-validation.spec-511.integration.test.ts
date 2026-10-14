// spec-511 t-18 (issue-5): an in-app agent call is validated against the tool's own zod
// schema before its handler runs, exactly as MCP's SDK validates `inputSchema` before
// dispatch. Before the fix, `/tools/execute` checked the input only as a record and
// `executeServerTool` handed it straight to the handler, so a wrongly typed argument
// reached the write path and a zod default never applied. Every verb tool had to
// re-check its own input to stay safe; this puts the check where MCP has it.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { memexes, tasks } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createDocDraft, updateDocStatus } from "../services/documents.js";
import { executeServerTool } from "./tools.js";
import { toolSpecs } from "./tool-specs.js";

const AC_IN_APP_SCHEMA = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-34";

let memexId: string;
let slug: string;
let userId: string;

const run = (tool: string, input: Record<string, unknown>): Promise<string> =>
  executeServerTool(memexId, tool, input, userId);

async function makeSpec(title: string) {
  const doc = await createDocDraft(memexId, title, "purpose", "spec");
  await updateDocStatus(memexId, doc.id, "build");
  return { id: doc.id, ref: `${slug}/main/specs/${doc.handle}` };
}

const taskRows = (docId: string) => db.select().from(tasks).where(eq(tasks.docId, docId));

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("isv");
  memexId = seeded.memexId;
  slug = seeded.slug;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

describe("in-app tool calls are validated against the tool's zod schema (spec-511 issue-5)", () => {
  it("every server tool refuses a wrongly typed argument before its handler runs", async () => {
    tagAc(AC_IN_APP_SCHEMA);
    const reachedHandler: string[] = [];
    for (const spec of toolSpecs) {
      if (!("verbose" in spec.schema)) continue;
      const outcome = await run(spec.name, { verbose: "yes" }).then(
        (text) => `answered: ${text.slice(0, 80)}`,
        (err: Error) => err.message,
      );
      if (!outcome.startsWith(`Invalid arguments for tool ${spec.name}:`)) {
        reachedHandler.push(`${spec.name} → ${outcome.slice(0, 120)}`);
      }
    }
    expect(reachedHandler, reachedHandler.join("\n")).toEqual([]);
  });

  it("a wrongly typed write argument is refused and nothing is written", async () => {
    tagAc(AC_IN_APP_SCHEMA);
    const spec = await makeSpec("Typed write");
    await run("task", { verb: "create", ref: spec.ref, title: "Keep me", description: "d" });
    const [before] = await taskRows(spec.id);
    const ref = `${spec.ref}/tasks/t-${before.seq}`;

    await expect(run("task", { verb: "update", ref, acceptanceCriteria: "not a list" })).rejects.toThrow(
      /^Invalid arguments for tool task: /,
    );
    const [after] = await taskRows(spec.id);
    expect(after.acceptanceCriteria).toEqual(before.acceptanceCriteria);
  });

  it("the handler receives the parsed input, so a zod default applies as it does on MCP", async () => {
    tagAc(AC_IN_APP_SCHEMA);
    const spec = await makeSpec("Defaults");
    await run("task", {
      verb: "create",
      ref: spec.ref,
      title: "Checklist",
      description: "d",
      acceptanceCriteria: [{ description: "first" }],
    });
    const [row] = await taskRows(spec.id);
    expect(row.acceptanceCriteria).toEqual([{ description: "first", done: false }]);
  });
});
