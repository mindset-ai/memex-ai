// spec-579 t-1 — create_task / update_task record the ACs a task serves.
//
// Driven through executeServerTool, the real MCP handler path: ref resolution at the
// boundary, validation, the write, and the response. Every assertion reads state back
// from task_satisfies_ac rather than trusting the response.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { tagAc } from "@memex-ai-ac/vitest";
import { BASE_SCAFFOLD, toHandoffEssence, toolManifest } from "@memex/shared";
import { db } from "../db/connection.js";
import {
  acs,
  documents,
  issues,
  memexes,
  namespaces,
  orgMemberships,
  orgs,
  taskSatisfiesAc,
  tasks,
  users,
} from "../db/schema.js";
import { createAc, listAcsForBriefWithVerification } from "./acs.js";
import { listTasks } from "./tasks.js";
import { createDecision } from "./decisions.js";
import { acceptAcSupersession, proposeAcSupersession } from "./ac-supersession.js";
import { convertIssueToTask, createIssue, maybeAutoResolveIssuesForAcUid } from "./issues.js";
import { seedTestEvent } from "./test-helpers.js";
import { executeServerTool } from "../agent/tools.js";
import { formatState, fullDocState } from "../agent/handlers/doc-state.js";

const AC = "mindset-prod/memex-building-itself/specs/spec-579/acs";
const uniq = `x579-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase();

let userId: string;
let memexId: string;
let specId: string;
let otherSpecId: string;
const specRef = `${uniq}/main/specs/spec-1`;
const acRef = (seq: number, spec = "spec-1") => `${uniq}/main/specs/${spec}/acs/ac-${seq}`;
const acIds: Record<number, string> = {};
let otherSpecAcSeq: number;

async function linkedAcIds(taskId: string): Promise<string[]> {
  const rows = await db
    .select({ acId: taskSatisfiesAc.acId })
    .from(taskSatisfiesAc)
    .where(eq(taskSatisfiesAc.taskId, taskId));
  return rows.map((r) => r.acId).sort();
}

async function taskBySeq(seq: number) {
  const t = await db.query.tasks.findFirst({ where: and(eq(tasks.docId, specId), eq(tasks.seq, seq)) });
  if (!t) throw new Error(`t-${seq} not found`);
  return t;
}

const call = (name: string, input: Record<string, unknown>) =>
  executeServerTool(memexId, name, input, userId);

beforeAll(async () => {
  const [u] = await db.insert(users).values({ email: `${uniq}@memex.ai` } as never).returning();
  userId = u.id;
  const [ns] = await db.insert(namespaces).values({ slug: uniq, kind: "org" }).returning();
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `Test ${uniq}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [mx] = await db.insert(memexes).values({ namespaceId: ns.id, slug: "main", name: "Main" }).returning();
  memexId = mx.id;
  await db.insert(orgMemberships).values({ userId, orgId: org.id, role: "administrator" });

  const [spec] = await db
    .insert(documents)
    .values({ memexId, handle: "spec-1", title: "Linked tasks", docType: "spec", status: "build" })
    .returning();
  specId = spec.id;
  const [other] = await db
    .insert(documents)
    .values({ memexId, handle: "spec-2", title: "Another spec", docType: "spec", status: "build" })
    .returning();
  otherSpecId = other.id;

  for (const statement of ["First criterion", "Second criterion", "Third criterion"]) {
    const a = await createAc({ memexId, briefId: specId, kind: "implementation", statement });
    acIds[a.seq] = a.id;
  }
  const proposed = await createAc({
    memexId,
    briefId: specId,
    kind: "implementation",
    statement: "Not yet agreed",
    status: "proposed",
  });
  acIds[proposed.seq] = proposed.id;
  const foreign = await createAc({ memexId, briefId: otherSpecId, kind: "implementation", statement: "Elsewhere" });
  otherSpecAcSeq = foreign.seq;
});

afterAll(async () => {
  await db.delete(documents).where(eq(documents.memexId, memexId)).catch(() => {});
  const [row] = await db.select({ ns: memexes.namespaceId }).from(memexes).where(eq(memexes.id, memexId));
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
  if (row) await db.delete(namespaces).where(eq(namespaces.id, row.ns)).catch(() => {});
  await db.delete(users).where(eq(users.id, userId)).catch(() => {});
});

describe("spec-579 ac-6: servesAcs is stored, replaced, cleared or left alone", () => {
  it("create_task stores one link per AC and echoes the set", async () => {
    tagAc(`${AC}/ac-6`);
    tagAc(`${AC}/ac-1`);
    const out = await call("task", {
      verb: "create",
      ref: specRef,
      title: "Linked on create",
      description: "d",
      servesAcs: [acRef(1), acRef(2)],
    });
    expect(out).toMatch(/serves ac-1, ac-2/);
    const t = await taskBySeq(1);
    expect(await linkedAcIds(t.id)).toEqual([acIds[1], acIds[2]].sort());
  });

  it("update_task replaces the set exactly, [] clears it, and omitting it changes nothing", async () => {
    tagAc(`${AC}/ac-6`);
    const t = await taskBySeq(1);
    const taskRef = `${specRef}/tasks/t-1`;

    const replaced = await call("task", { verb: "update", ref: taskRef, servesAcs: [acRef(3)] });
    expect(replaced).toMatch(/serves ac-3/);
    expect(await linkedAcIds(t.id)).toEqual([acIds[3]]);

    await call("task", { verb: "update", ref: taskRef, title: "Renamed" });
    expect(await linkedAcIds(t.id)).toEqual([acIds[3]]);

    const cleared = await call("task", { verb: "update", ref: taskRef, servesAcs: [] });
    expect(cleared).toMatch(/serves no acceptance criterion/);
    expect(await linkedAcIds(t.id)).toEqual([]);
  });
});

describe("spec-579 ac-8: only active ACs of the task's own Spec can be linked", () => {
  it("refuses unknown, foreign and non-active refs before writing anything, naming each", async () => {
    tagAc(`${AC}/ac-8`);
    tagAc(`${AC}/ac-1`);
    const before = await db.select().from(tasks).where(eq(tasks.docId, specId));
    const err = await call("task", {
      verb: "create",
      ref: specRef,
      title: "Should not exist",
      description: "d",
      servesAcs: [acRef(1), acRef(99), acRef(otherSpecAcSeq, "spec-2"), acRef(4)],
    }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    const msg = (err as Error).message;
    expect(msg).toContain(acRef(99));
    expect(msg).toContain(acRef(otherSpecAcSeq, "spec-2"));
    expect(msg).toContain(acRef(4));
    expect(msg).toMatch(/not active \(proposed\)/);
    expect(msg).not.toContain(`${acRef(1)}:`);
    // Unknown and foreign refs get the same wording: nothing is revealed about other Specs.
    // (spec-656 ac-10: that wording now shows the expected form instead of "not found".)
    expect(msg.match(/not an acceptance criterion of this spec/gi)?.length).toBe(2);
    const after = await db.select().from(tasks).where(eq(tasks.docId, specId));
    expect(after.length).toBe(before.length);
  });

  it("a refused update leaves the task and its links untouched", async () => {
    tagAc(`${AC}/ac-8`);
    await call("task", { verb: "create", ref: specRef, title: "Keeps its links", description: "d", servesAcs: [acRef(2)] });
    const t = (await db.select().from(tasks).where(eq(tasks.docId, specId))).find(
      (x) => x.title === "Keeps its links",
    )!;
    await expect(
      call("task", { verb: "update", ref: `${specRef}/tasks/t-${t.seq}`, title: "Changed?", servesAcs: [acRef(99)] }),
    ).rejects.toThrow(/not an acceptance criterion of this spec/i);
    const reread = await taskBySeq(t.seq);
    expect(reread.title).toBe("Keeps its links");
    expect(await linkedAcIds(t.id)).toEqual([acIds[2]]);
  });

  // spec-583 dec-5: an accept with a replacement rewrites the criterion in place, so
  // there is no successor to receive (or miss) a link — the link stays on the same,
  // still-active criterion.
  it("revising a linked AC in place keeps its link on the same, still-active criterion", async () => {
    tagAc(`${AC}/ac-8`);
    const created = await call("task", {
      verb: "create",
      ref: specRef,
      title: "Serves what gets superseded",
      description: "d",
      servesAcs: [acRef(3)],
    });
    expect(created).toMatch(/serves ac-3/);
    const t = (await db.select().from(tasks).where(eq(tasks.docId, specId))).find(
      (x) => x.title === "Serves what gets superseded",
    )!;
    const dec = await createDecision(memexId, specId, "Reword the third criterion");
    const { comment } = await proposeAcSupersession({
      memexId,
      acId: acIds[3],
      decisionId: dec.id,
      proposedStatement: "Third criterion, reworded",
    });
    const { outcome, criterion } = await acceptAcSupersession(memexId, comment.id);
    expect(outcome).toBe("revised");
    expect(criterion.id).toBe(acIds[3]);
    expect(criterion.status).toBe("active");
    expect(await linkedAcIds(t.id)).toEqual([acIds[3]]);
  });
});

describe("spec-579 ac-4: nothing links a task silently", () => {
  it("a task created without servesAcs has no link", async () => {
    tagAc(`${AC}/ac-4`);
    await call("task", { verb: "create", ref: specRef, title: "Unlinked", description: "d" });
    const t = (await db.select().from(tasks).where(eq(tasks.docId, specId))).find((x) => x.title === "Unlinked")!;
    expect(await linkedAcIds(t.id)).toEqual([]);
  });

  it("only issue conversion and the explicit servesAcs write path insert links", () => {
    tagAc(`${AC}/ac-4`);
    const src = join(fileURLToPath(new URL(".", import.meta.url)), "..");
    const files = (function walk(dir: string): string[] {
      return readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) return walk(p);
        return /\.ts$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : [];
      });
    })(src);
    const writers = files
      .filter((f) => /insert\(taskSatisfiesAc\)/.test(readFileSync(f, "utf8")))
      .map((f) => relative(src, f))
      .sort();
    expect(writers).toEqual(["services/issues.ts", "services/task-ac-links.ts"]);
  });
});

describe("spec-579 ac-7 / ac-2: both reads carry the link, in both directions", () => {
  it("the task read lists served ACs and the AC read lists serving tasks", async () => {
    tagAc(`${AC}/ac-7`);
    tagAc(`${AC}/ac-2`);
    const out = await call("task", {
      verb: "create",
      ref: specRef,
      title: "Read-back task",
      description: "d",
      servesAcs: [acRef(1), acRef(2)],
    });
    const seq = Number(out.match(/tasks\/t-(\d+)/)![1]);
    const t = await taskBySeq(seq);

    const listed = (await listTasks(memexId, specId)).find((x) => x.id === t.id)!;
    expect([...listed.servesAcIds].sort()).toEqual([acIds[1], acIds[2]].sort());
    expect(listed.servesAcSeqs).toEqual([1, 2]);

    const acRows = await listAcsForBriefWithVerification(memexId, specId);
    const byId = new Map(acRows.map((r) => [r.ac.id, r]));
    expect(byId.get(acIds[1])!.servedByTaskIds).toContain(t.id);
    expect(byId.get(acIds[1])!.servedByTaskSeqs).toContain(seq);
    expect(byId.get(acIds[2])!.servedByTaskIds).toContain(t.id);
    expect(byId.get(acIds[4])!.servedByTaskIds).not.toContain(t.id);
  });

  it("the MCP reads print Serves on linked tasks and nothing on unlinked ones", async () => {
    tagAc(`${AC}/ac-7`);
    tagAc(`${AC}/ac-2`);
    const listing = await call("list", { of: "tasks", ref: specRef });
    const line = (title: string) => listing.split("\n").find((l) => l.includes(`"${title}"`))!;
    expect(line("Read-back task")).toMatch(/serves ac-1, ac-2/);
    expect(line("Unlinked")).not.toMatch(/serves/);

    // The full Spec state get_doc renders (verbose) — the shared formatter seam.
    const doc = await formatState("https://memex.test", await fullDocState(memexId, specId));
    const at = doc.indexOf('"Read-back task"');
    expect(at).toBeGreaterThan(-1);
    const block = doc.slice(at);
    expect(block.split("\n").slice(0, 3).join("\n")).toMatch(/Serves: ac-1, ac-2/);
  });
});

describe("spec-579 ac-9 / ac-3: an unlinked new task is nudged, and agents are asked for servesAcs", () => {
  it("nudges only when the Spec has active ACs and servesAcs was omitted", async () => {
    tagAc(`${AC}/ac-9`);
    tagAc(`${AC}/ac-3`);
    const nudged = await call("task", { verb: "create", ref: specRef, title: "Forgot the link", description: "d" });
    expect(nudged).toMatch(/serves no acceptance criterion/);
    expect(nudged).toMatch(/servesAcs/);

    const linked = await call("task", {
      verb: "create",
      ref: specRef,
      title: "Remembered",
      description: "d",
      servesAcs: [acRef(1)],
    });
    expect(linked).not.toMatch(/name them with servesAcs/);

    await db
      .insert(documents)
      .values({ memexId, handle: "spec-3", title: "No criteria yet", docType: "spec", status: "build" });
    const bare = await call("task", {
      verb: "create",
      ref: `${uniq}/main/specs/spec-3`,
      title: "Nothing to serve",
      description: "d",
    });
    expect(bare).not.toMatch(/serves no acceptance criterion/);
  });

  it("the build guidance and the tool contract ask for servesAcs", () => {
    tagAc(`${AC}/ac-9`);
    tagAc(`${AC}/ac-3`);
    const build = toHandoffEssence(BASE_SCAFFOLD, "build") ?? "";
    expect(build).toMatch(/servesAcs/);
    const createTask = toolManifest.find((t) => t.name === "task")!;
    expect(createTask.args).toMatch(/servesAcs\?/);
    expect(createTask.summary).toMatch(/servesAcs/);
  });
});

// ─── PR #753 review round 1 ────────────────────────────────────────────────
describe("review H1/M1: a converted Issue resolves on ITS verifying AC, whatever servesAcs says", () => {
  async function convertedTask(title: string) {
    const issue = await createIssue({ memexId, docId: specId, title, body: "b", type: "bug" });
    const { task, acId } = await convertIssueToTask(memexId, issue.id);
    const ac = await db.query.acs.findFirst({ where: eq(acs.id, acId) });
    return { issueId: issue.id, task, verifyingRef: acRef(ac!.seq) };
  }
  const issueStatus = async (id: string) =>
    (await db.query.issues.findFirst({ where: eq(issues.id, id) }))!.status;

  it("replacing the task's served set with another AC does not move the verdict", async () => {
    tagAc(`${AC}/ac-6`);
    const c = await convertedTask("Converted, relinked elsewhere");
    await call("task", { verb: "update", ref: `${specRef}/tasks/t-${c.task.seq}`, servesAcs: [acRef(1)] });
    await seedTestEvent({ subjectRef: acRef(1), status: "fail", testIdentifier: "x::other" });
    await seedTestEvent({ subjectRef: c.verifyingRef, status: "pass", testIdentifier: "x::verifying" });
    await call("task", { verb: "update", ref: `${specRef}/tasks/t-${c.task.seq}`, status: "complete" });
    expect(await issueStatus(c.issueId)).toBe("resolved");
  });

  it("clearing the served set does not strand the Issue, on either trigger", async () => {
    tagAc(`${AC}/ac-6`);
    const c = await convertedTask("Converted, links cleared");
    await call("task", { verb: "update", ref: `${specRef}/tasks/t-${c.task.seq}`, servesAcs: [] });
    await call("task", { verb: "update", ref: `${specRef}/tasks/t-${c.task.seq}`, status: "complete" });
    expect(await issueStatus(c.issueId)).toBe("converted"); // no pass yet: stays open-ish
    await seedTestEvent({ subjectRef: c.verifyingRef, status: "pass", testIdentifier: "x::verifying2" });
    // The ingestion trigger, which maps the AC back to its Issue.
    expect(await maybeAutoResolveIssuesForAcUid(c.verifyingRef)).toContain(c.issueId);
    expect(await issueStatus(c.issueId)).toBe("resolved");
  });
});

describe("review M2: tasks a version cut retired are not listed as serving", () => {
  it("the AC read leaves out retired tasks", async () => {
    tagAc(`${AC}/ac-7`);
    const out = await call("task", { verb: "create", ref: specRef, title: "Soon retired", description: "d", servesAcs: [acRef(2)] });
    const seq = Number(out.match(/tasks\/t-(\d+)/)![1]);
    const t = await taskBySeq(seq);
    await db.update(tasks).set({ retiredAtVersion: 1 }).where(eq(tasks.id, t.id));
    const row = (await listAcsForBriefWithVerification(memexId, specId)).find((r) => r.ac.id === acIds[2])!;
    expect(row.servedByTaskIds).not.toContain(t.id);
  });
});

describe("review L1: replacing the set keeps history links; Serves shows what is served now", () => {
  it("a superseded AC's link survives a replace and is not listed as served", async () => {
    tagAc(`${AC}/ac-8`);
    const x = await createAc({ memexId, briefId: specId, kind: "implementation", statement: "To be reworded" });
    const out = await call("task", {
      verb: "create",
      ref: specRef,
      title: "Serves one that changes",
      description: "d",
      servesAcs: [acRef(2), acRef(x.seq)],
    });
    const seq = Number(out.match(/tasks\/t-(\d+)/)![1]);
    const t = await taskBySeq(seq);
    // Retire-only: since spec-583 dec-5 an accept WITH a replacement rewrites the
    // criterion in place and leaves it active, so retiring is what yields a
    // superseded AC for this case.
    const dec = await createDecision(memexId, specId, "Retire it");
    const { comment } = await proposeAcSupersession({
      memexId,
      acId: x.id,
      decisionId: dec.id,
    });
    await acceptAcSupersession(memexId, comment.id);

    const echoed = await call("task", { verb: "update", ref: `${specRef}/tasks/t-${seq}`, servesAcs: [acRef(2)] });
    expect(echoed).toMatch(/serves ac-2\./);
    expect(await linkedAcIds(t.id)).toEqual([acIds[2], x.id].sort());
    const listed = (await listTasks(memexId, specId)).find((r) => r.id === t.id)!;
    expect(listed.servesAcSeqs).toEqual([2]);
    const xRow = (await listAcsForBriefWithVerification(memexId, specId)).find((r) => r.ac.id === x.id)!;
    expect(xRow.servedByTaskIds).toContain(t.id);
  });
});

describe("review cosmetic: AC refs parse exactly", () => {
  it("refuses ac-0x1 and a spaced handle", async () => {
    tagAc(`${AC}/ac-8`);
    const err = await call("task", {
      verb: "create",
      ref: specRef,
      title: "Odd refs",
      description: "d",
      servesAcs: [`${specRef}/acs/ac-0x1`, `${specRef}/acs/ac- 1`],
    }).catch((e: Error) => e);
    expect((err as Error).message.match(/not an acceptance criterion of this spec/gi)?.length).toBe(2);
  });
});
