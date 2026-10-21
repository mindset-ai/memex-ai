// spec-590 dec-14 (ac-46) — the MCP ref resolver under the RESTRICTED `memex_app` role
// (std-36 cl-25).
//
// Since t-21, `resolveRefForUser` gates the Memex a ref names and then runs the canonical
// resolver inside `runWithMemexId` of that Memex. That wrapper is now the ONLY place an
// MCP ref resolve gets its RLS tenant: the dispatcher's old best-effort pre-fill is gone.
// Under the owner connection (every other suite) RLS is bypassed, so dropping the wrapper
// would leave CI green while production answered "not found" to every ref tool. This file
// runs only under vitest.rls.config.ts, as the role production uses, and proves:
//   - with no ambient tenant, a doc ref and a child ref resolve;
//   - with ANOTHER tenant ambient, the ref still resolves in the Memex it names;
//   - the MCP tools that ride it — `get`, `list({ of: 'tasks' })`, a `task` update —
//     succeed end to end, and the update's row write lands.
// Drizzle queries run lazily on `then`, so every direct read here is awaited INSIDE its
// runWithMemexId callback.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../db/connection.js";
import { tasks } from "../db/schema.js";
import { createMcpServer, resolveRefForUser } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { createTask } from "../services/tasks.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC_46 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-46";
const TASK_TITLE = "Resolve me under RLS";

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

async function call(userId: string, tool: string, args: Record<string, unknown>): Promise<string> {
  const registry = (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
  const r = await registry[tool].handler(args, {} as unknown);
  const text = r.content.map((c) => c.text).join("\n");
  expect(r.isError, `${tool}: ${text}`).toBeFalsy();
  return text;
}

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let specRef: string;
let taskRef: string;
let taskId: string;

beforeAll(async () => {
  a = await seedMilestoneMemex("s590rrls-a");
  b = await seedMilestoneMemex("s590rrls-b");
  const spec = await seedSpec(a.memexId);
  const task = await runWithMemexId(a.memexId, async () => await createTask(a.memexId, spec.id, TASK_TITLE, "Task body."));
  taskId = task.id;
  const slugs = (await memexSlugsById(a.memexId))!;
  specRef = `${slugs.namespace}/${slugs.memex}/specs/${spec.handle}`;
  taskRef = `${specRef}/tasks/t-${task.seq}`;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-590 ac-46: resolveRefForUser sets the RLS tenant it resolves under", () => {
  it("with no ambient tenant, a doc ref and a child ref resolve", async () => {
    tagAc(AC_46);
    const doc = await resolveRefForUser(a.actor.id, specRef);
    expect(doc.entity.kind).toBe("spec");
    expect(doc.memexId).toBe(a.memexId);
    const child = await resolveRefForUser(a.actor.id, taskRef);
    expect(child.entity.kind).toBe("task");
    expect(child.memexId).toBe(a.memexId);
  });

  it("with another tenant's context ambient, the ref still resolves in the Memex it names", async () => {
    tagAc(AC_46);
    const resolved = await runWithMemexId(b.memexId, async () => await resolveRefForUser(a.actor.id, taskRef));
    expect(resolved.entity.kind).toBe("task");
    expect(resolved.memexId).toBe(a.memexId);
  });

  it("MCP get, list({ of: 'tasks' }) and a task update succeed, and the update's write lands", async () => {
    tagAc(AC_46);
    expect(await call(a.actor.id, "get", { ref: specRef })).toContain(specRef);
    expect(await call(a.actor.id, "list", { of: "tasks", ref: specRef })).toContain(TASK_TITLE);
    await call(a.actor.id, "task", { verb: "update", ref: taskRef, status: "in_progress" });
    const [row] = await runWithMemexId(
      a.memexId,
      async () => await db.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, taskId)),
    );
    expect(row?.status).toBe("in_progress");
  });
});
