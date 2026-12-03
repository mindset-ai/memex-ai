// spec-511 t-12: register_issue, update_issue, resolve_issue and convert_issue_to_task
// fold into one `issue` tool. Each verb refuses another verb's arguments instead of
// dropping them, so an agent can never report a change that never landed; the
// resolution is checked by the handler, since the in-app path does not run the zod
// schema (spec-511 issue-5). Exercised through executeServerTool, and every refusal is
// checked against the stored rows. executeServerTool runs the real phase gate, so the
// per-verb gating is proven end to end too: on a draft Spec convert-to-task is refused
// while register / update / resolve, on the same tool, go through.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "../db/connection.js";
import { documents, issues, memexes, tasks } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createDocDraft } from "../services/documents.js";
import { createIssue, getIssue } from "../services/issues.js";
import { executeServerTool } from "../agent/tools.js";

let memexId: string;
let userId: string;
let docId: string;
let specRef: string;
// A second Spec moved to build, where convert-to-task is in phase.
let buildDocId: string;
let buildSpecRef: string;

// spec-664: a new Spec starts in specify, whose responses carry the phase footer; these
// tests pin the tool's own line, so the footer is read off.
const toolLine = (out: string): string => out.split("\n\n##### MEMEX FOOTER")[0]!;
const call = (input: Record<string, unknown>): Promise<string> =>
  executeServerTool(memexId, "issue", input, userId).then(toolLine);

/** A fresh open bug Issue, and its canonical ref. */
async function seedIssue(title: string, on: "draft" | "build" = "draft"): Promise<{ id: string; ref: string }> {
  const home = on === "build" ? { id: buildDocId, ref: buildSpecRef } : { id: docId, ref: specRef };
  const issue = await createIssue({ memexId, docId: home.id, title, body: "Repro.", type: "bug", severity: "low", source: "agent", createdByUserId: userId });
  return { id: issue.id, ref: `${home.ref}/issues/issue-${issue.seq}` };
}

const issueCount = async () => (await db.select().from(issues).where(eq(issues.memexId, memexId))).length;
const taskCount = async () => (await db.select().from(tasks).where(eq(tasks.memexId, memexId))).length;

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("isu");
  memexId = seeded.memexId;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
  const doc = await createDocDraft(memexId, "Issue fold", "Exercises the issue tool.", "spec");
  docId = doc.id;
  specRef = `${seeded.slug}/main/specs/${doc.handle}`;
  const buildDoc = await createDocDraft(memexId, "Issue fold in build", "Convert lands here.", "spec");
  await db.update(documents).set({ status: "build" }).where(eq(documents.id, buildDoc.id));
  buildDocId = buildDoc.id;
  buildSpecRef = `${seeded.slug}/main/specs/${buildDoc.handle}`;
});

afterAll(async () => {
  await db.delete(issues).where(eq(issues.memexId, memexId)).catch(() => {});
  await db.delete(memexes).where(inArray(memexes.id, [memexId])).catch(() => {});
});

describe("issue(verb: register)", () => {
  it("raises an Issue on the Spec named by spec_ref and answers with its ref", async () => {
    const before = await issueCount();
    const out = await call({ verb: "register", spec_ref: specRef, title: "Retries never stop", body: "Kill the DB.", type: "bug" });
    // spec-666 t-4: the ref line is now followed by the Issue page's URL line.
    expect(out.split("\n")[0]).toMatch(/^ref: .+\/issues\/issue-\d+ \[bug, open\]$/);
    expect(await issueCount()).toBe(before + 1);
  });

  it("refuses `ref` with a pointer to spec_ref, and writes nothing", async () => {
    const before = await issueCount();
    await expect(
      call({ verb: "register", ref: specRef, title: "x", body: "x", type: "todo" }),
    ).rejects.toThrow(/does not take `ref`\. To home the Issue on a Spec, pass the Spec's ref as `spec_ref`\./);
    expect(await issueCount()).toBe(before);
  });

  it("needs a type, and writes nothing without it", async () => {
    const before = await issueCount();
    await expect(call({ verb: "register", spec_ref: specRef, title: "x", body: "x" })).rejects.toThrow(/needs `type`/);
    expect(await issueCount()).toBe(before);
  });
});

describe("issue(verb: update)", () => {
  it("edits the severity of the Issue named by ref", async () => {
    const i = await seedIssue("update me");
    await call({ verb: "update", ref: i.ref, severity: "high" });
    expect((await getIssue(memexId, i.id)).severity).toBe("high");
  });

  it("refuses a resolution rather than dropping it, and leaves the Issue untouched", async () => {
    const i = await seedIssue("not through update");
    await expect(call({ verb: "update", ref: i.ref, severity: "high", resolution: "wont_fix" })).rejects.toThrow(
      /does not take `resolution`/,
    );
    const row = await getIssue(memexId, i.id);
    expect(row.status).toBe("open");
    expect(row.severity).toBe("low");
  });

  it("refuses a status, which the loose schema would otherwise drop, and points to resolve", async () => {
    const i = await seedIssue("not closed by status");
    await expect(call({ verb: "update", ref: i.ref, status: "resolved" })).rejects.toThrow(
      /does not take `status`\. To close an Issue, call `issue\(verb: "resolve"\)` with a `resolution`\./,
    );
    expect((await getIssue(memexId, i.id)).status).toBe("open");
  });
});

describe("issue(verb: resolve)", () => {
  it("closes the Issue with the given resolution", async () => {
    const i = await seedIssue("close me");
    const out = await call({ verb: "resolve", ref: i.ref, resolution: "wont_fix" });
    expect(out).toBe(`ref: ${i.ref} [bug, wont_fix]`);
    expect((await getIssue(memexId, i.id)).status).toBe("wont_fix");
  });

  it("refuses a resolution outside resolved | wont_fix, and leaves the Issue open", async () => {
    const i = await seedIssue("stays open");
    await expect(call({ verb: "resolve", ref: i.ref, resolution: "open" })).rejects.toThrow(
      /^Invalid arguments for tool issue: [^]*→ at resolution/,
    );
    expect((await getIssue(memexId, i.id)).status).toBe("open");
  });

  it("refuses a title meant for update, and changes nothing", async () => {
    const i = await seedIssue("title stays");
    await expect(call({ verb: "resolve", ref: i.ref, resolution: "resolved", title: "renamed" })).rejects.toThrow(
      /does not take `title`/,
    );
    const row = await getIssue(memexId, i.id);
    expect(row.status).toBe("open");
    expect(row.title).toBe("title stays");
  });
});

describe("issue(verb: convert-to-task)", () => {
  it("is refused out of phase on a draft Spec, where the other issue verbs ran", async () => {
    const i = await seedIssue("too early");
    const before = await taskCount();
    await expect(call({ verb: "convert-to-task", ref: i.ref })).rejects.toThrow(/out of phase/i);
    expect(await taskCount()).toBe(before);
    expect((await getIssue(memexId, i.id)).status).toBe("open");
  });

  it("pulls the Issue into a Task and marks it converted on a build Spec", async () => {
    const i = await seedIssue("convert me", "build");
    const before = await taskCount();
    const out = await call({ verb: "convert-to-task", ref: i.ref });
    expect(out).toMatch(/^ref: .+\/tasks\/t-\d+ \[task, not_started\] \(from issue .+, now converted\)/);
    expect(await taskCount()).toBe(before + 1);
    expect((await getIssue(memexId, i.id)).status).toBe("converted");
  });

  it("refuses any field but ref, and mints no Task", async () => {
    const i = await seedIssue("convert alone", "build");
    const before = await taskCount();
    await expect(call({ verb: "convert-to-task", ref: i.ref, title: "a better title" })).rejects.toThrow(
      /does not take `title`/,
    );
    expect(await taskCount()).toBe(before);
    expect((await getIssue(memexId, i.id)).status).toBe("open");
  });
});

describe("issue dispatch", () => {
  it.each([undefined, "delete", "constructor", "__proto__"])(
    "refuses verb %s before any lookup or write",
    async (verb) => {
      const i = await seedIssue(`verb ${String(verb)}`);
      const before = await issueCount();
      await expect(call({ verb, ref: i.ref, resolution: "resolved" })).rejects.toThrow(/^Invalid arguments for tool issue: /);
      expect(await issueCount()).toBe(before);
      expect((await getIssue(memexId, i.id)).status).toBe("open");
    },
  );
});
