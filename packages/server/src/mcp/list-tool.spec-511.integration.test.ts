// spec-511 t-15 (dec-12): list_tasks, list_acs, list_issues, list_comments and
// list_skills fold into one read, `list(of)`. Each `of` delegates to the list it
// replaced; an argument another `of` takes is refused before any lookup; a
// section, decision or task ref on tasks/acs/issues lists its parent document
// (ac-30); comments on an AC or Issue ref is refused naming the parent Spec
// (dec-10, ac-27). list_memexes stays a named tool. Exercised through the real
// MCP registry, so the choke point (footer, telemetry) runs as it does in prod.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { tagAc } from "@memex-ai-ac/vitest";
import { resolveRetiredCall, retiredToolNames, toolManifest } from "@memex/shared";
import { db } from "../db/connection.js";
import { memexes } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createDocDraft, updateDocStatus } from "../services/documents.js";
import { createMcpServer } from "./tools.js";
import { toolSpecs } from "../agent/tool-specs.js";
import { splitToolResult } from "./footer-delimiter.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-511";
const AC_FOLD = `${SPEC}/acs/ac-29`;
const AC_SUBREF = `${SPEC}/acs/ac-30`;
const AC_COMMENTS = `${SPEC}/acs/ac-27`;
const AC_NO_ORIENT = `${SPEC}/acs/ac-18`;
const AC_ALIAS = `${SPEC}/acs/ac-11`;
/** The spec-249 status overview leads with `decisions: N (M unresolved) · tasks: …`. */
const OVERVIEW = /decisions: \d+ \(\d+ unresolved\) · tasks:/;

const FOLDED: Record<string, string> = {
  list_tasks: "tasks",
  list_acs: "acs",
  list_issues: "issues",
  list_comments: "comments",
  list_skills: "skills",
};

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

let memexId: string;
let memexSlug: string;
let userId: string;
let specRef: string;

async function call(name: string, args: Record<string, unknown>): Promise<string> {
  const server = createMcpServer(userId);
  const registry = (server as unknown as {
    _registeredTools: Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;
  })._registeredTools;
  const tool = registry[name];
  if (!tool) throw new Error(`Tool not registered: ${name}`);
  const res = await tool.handler(args, {});
  const text = res.content.map((c) => c.text).join("\n");
  if (res.isError) throw new Error(text);
  return text;
}

const body = async (args: Record<string, unknown>) => splitToolResult(await call("list", args)).body;

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("ltr");
  memexId = seeded.memexId;
  memexSlug = `${seeded.slug}/main`;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
  const doc = await createDocDraft(memexId, "List fold", "The purpose of this Spec.", "spec");
  specRef = `${memexSlug}/specs/${doc.handle}`;
  await updateDocStatus(memexId, doc.id, "specify");
  await call("decision", { verb: "create", ref: specRef, title: "Which store?" });
  await call("ac", { verb: "create", ref: specRef, kind: "scope", statement: "Rows are cached." });
  await updateDocStatus(memexId, doc.id, "build");
  await call("task", { verb: "create", ref: specRef, title: "Cache rows", description: "Add the cache." });
  await call("issue", { verb: "register", spec_ref: specRef, type: "todo", title: "Check eviction", body: "LRU or TTL." });
  await call("comment", { verb: "add", ref: `${specRef}/sections/s-1`, content: "Section note." });
  await call("comment", { verb: "add", ref: `${specRef}/decisions/dec-1`, content: "Decision note." });
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

describe("the list tool's surface (ac-29)", () => {
  it("one read-only `list` tool, its five `of` verbs read by `of`; list_memexes stays named", () => {
    tagAc(AC_FOLD);
    const list = toolManifest.find((e) => e.name === "list")!;
    // The fold's five `of` values, plus those later Specs added to this same tool
    // instead of minting one (std-54): spec-590 t-12's `milestones`, spec-605 t-2's `drift`.
    const addedLater = ["milestones", "drift"];
    expect(Object.keys(list.verbs).filter((v) => !addedLater.includes(v)).sort()).toEqual(["acs", "comments", "issues", "skills", "tasks"]);
    expect(Object.keys(list.verbs)).toEqual(expect.arrayContaining(addedLater));
    expect(list).toMatchObject({ verbArg: "of", readOnlyHint: true, destructiveHint: false });
    expect(toolManifest.map((e) => e.name)).toContain("list_memexes");
  });

  it("the five folded names are gone from the surface and alias to list with their of", () => {
    tagAc(AC_FOLD);
    tagAc(AC_ALIAS);
    const registered = Object.keys(
      (createMcpServer(userId) as unknown as { _registeredTools: Record<string, unknown> })._registeredTools,
    );
    expect(registered).toContain("list_memexes");
    for (const [name, of] of Object.entries(FOLDED)) {
      expect(registered, name).not.toContain(name);
      expect(retiredToolNames[name as keyof typeof retiredToolNames], name).toMatchObject({ tool: "list", verb: of });
      expect(resolveRetiredCall(name, { ref: specRef })).toMatchObject({
        kind: "dispatch",
        tool: "list",
        arguments: { ref: specRef, of },
      });
    }
  });
});

describe("each folded list is an `of` of list (ac-29)", () => {
  it("tasks, with readyOnly", async () => {
    tagAc(AC_FOLD);
    expect(await body({ of: "tasks", ref: specRef })).toContain(`ref: ${specRef}/tasks/t-1 [not_started, READY] "Cache rows"`);
    expect(await body({ of: "tasks", ref: specRef, readyOnly: true })).toContain(`${specRef}/tasks/t-1`);
  });

  it("acs, with its kind and status filters", async () => {
    tagAc(AC_FOLD);
    expect(await body({ of: "acs", ref: specRef })).toContain(`${specRef}/acs/ac-1 [scope, active]`);
    expect(await body({ of: "acs", ref: specRef, kind: "implementation" })).not.toContain(`${specRef}/acs/ac-1 `);
    expect(await body({ of: "acs", ref: specRef, status: "active" })).toContain(`${specRef}/acs/ac-1`);
  });

  it("issues, with its type and status filters", async () => {
    tagAc(AC_FOLD);
    expect(await body({ of: "issues", ref: specRef })).toContain("Check eviction");
    expect(await body({ of: "issues", ref: specRef, type: "bug" })).not.toContain("Check eviction");
    expect(await body({ of: "issues", ref: specRef, status: "open" })).toContain("Check eviction");
  });

  it("comments, by document and by target", async () => {
    tagAc(AC_FOLD);
    const all = await body({ of: "comments", ref: specRef });
    expect(all).toContain("Section note.");
    expect(all).toContain("Decision note.");
    const onDecision = await body({ of: "comments", ref: `${specRef}/decisions/dec-1` });
    expect(onDecision).toContain("Decision note.");
    expect(onDecision).not.toContain("Section note.");
  });

  it("skills, scoped to a Memex", async () => {
    tagAc(AC_FOLD);
    expect((await body({ of: "skills", memex: memexSlug })).trim()).toBe("No skills in this Memex yet.");
  });

  it("an old name reaches the same body as its of", async () => {
    tagAc(AC_FOLD);
    tagAc(AC_ALIAS);
    const resolved = resolveRetiredCall("list_acs", { ref: specRef, kind: "scope" });
    if (resolved?.kind !== "dispatch") throw new Error("list_acs does not dispatch");
    expect(await body(resolved.arguments)).toBe(await body({ of: "acs", ref: specRef, kind: "scope" }));
  });
});

describe("only list(of: acs) carries the orient overview (ac-18)", () => {
  it("acs carries it, as list_acs did", async () => {
    tagAc(AC_NO_ORIENT);
    expect(await call("list", { of: "acs", ref: specRef })).toMatch(OVERVIEW);
  });

  it.each(["tasks", "issues", "comments"])("%s does not", async (of) => {
    tagAc(AC_NO_ORIENT);
    expect(await call("list", { of, ref: specRef })).not.toMatch(OVERVIEW);
  });
});

describe("an argument another `of` takes is refused before any lookup (ac-29)", () => {
  // spec-999 does not exist; were it looked up, the error would be a not-found.
  const missing = () => specRef.replace(/spec-\d+$/, "spec-999");

  it.each([
    [{ of: "tasks", kind: "scope" }, /`list\(of: "tasks"\)` does not take `kind`; it belongs to of: acs \| drift\./],
    [{ of: "acs", readyOnly: true }, /does not take `readyOnly`; it belongs to of: tasks\./],
    [{ of: "comments", status: "open" }, /does not take `status`; it belongs to of: acs \| issues\./],
    [{ of: "acs", status: "open" }, /`list\(of: "acs"\)` has no status "open"\. Statuses: proposed, active, rejected, superseded\./],
    [{ of: "issues", status: "active" }, /has no status "active"\. Statuses: open, converted, resolved, wont_fix\./],
  ])("%o", async (args, message) => {
    tagAc(AC_FOLD);
    await expect(call("list", { ...args, ref: missing() })).rejects.toThrow(message);
  });

  // The MCP SDK validates arguments against the tool's zod shape BEFORE the handler
  // runs. Were a per-`of` filter an enum there, a value valid for no `of` (status
  // "done" on tasks) would be refused by the SDK, listing the AC and Issue statuses —
  // never reaching the refusal that names the `of` owning the filter (#835 int probe).
  it.each([
    [{ of: "tasks", status: "done" }, /`list\(of: "tasks"\)` does not take `status`; it belongs to of: acs \| issues\./],
    [{ of: "comments", type: "question" }, /`list\(of: "comments"\)` does not take `type`; it belongs to of: issues\./],
    [{ of: "acs", status: "done" }, /`list\(of: "acs"\)` has no status "done"\. Statuses: proposed, active, rejected, superseded\./],
    [{ of: "issues", type: "feature" }, /`list\(of: "issues"\)` has no type "feature"\. Types: bug, todo\./],
    [{ of: "acs", kind: "outcome" }, /`list\(of: "acs"\)` has no kind "outcome"\. Kinds: scope, implementation\./],
    [{ of: "comments", mode: "all" }, /`list\(of: "comments"\)` has no mode "all"\. Modes: default, review, task_notes\./],
    [{ of: "comments", types: ["note"] }, /`list\(of: "comments"\)` has no type "note" in `types`\./],
  ])("the schema admits %o, and list refuses it naming the vocabulary", async (args, message) => {
    tagAc(AC_FOLD);
    const schema = z.object(toolSpecs.find((t) => t.name === "list")!.schema as z.ZodRawShape);
    expect(schema.safeParse({ ...args, ref: specRef }).success).toBe(true);
    await expect(call("list", { ...args, ref: specRef })).rejects.toThrow(message);
  });

  it("memex on an of that takes a ref is ignored, as the old tools ignored it", async () => {
    tagAc(AC_FOLD);
    // Prod carried it on 27 succeeding calls in 30 days; the ref names the Memex.
    for (const of of ["tasks", "acs", "issues", "comments"]) {
      expect(await body({ of, ref: specRef, memex: "some/other" }), of).toBe(await body({ of, ref: specRef }));
    }
  });

  it("skills refuses a ref, and the ref-taking ofs need one", async () => {
    tagAc(AC_FOLD);
    await expect(call("list", { of: "skills", ref: specRef })).rejects.toThrow(
      /`list\(of: "skills"\)` does not take `ref`/,
    );
    await expect(call("list", { of: "tasks" })).rejects.toThrow(/`list\(of: "tasks"\)` needs `ref`\./);
  });
});

describe("a section, decision or task ref lists its parent document (ac-30)", () => {
  it.each([
    ["tasks", "Cache rows"],
    ["acs", "Rows are cached."],
    ["issues", "Check eviction"],
  ])("%s", async (of, row) => {
    tagAc(AC_SUBREF);
    const fromDoc = await body({ of, ref: specRef });
    expect(fromDoc).toContain(row);
    for (const [kind, suffix] of [
      ["a section", "/sections/s-1"],
      ["a decision", "/decisions/dec-1"],
      ["a task", "/tasks/t-1"],
    ]) {
      const fromChild = await body({ of, ref: `${specRef}${suffix}` });
      const header = `Listing the ${of} of ${specRef} — the ref you passed names ${kind} in it.`;
      expect(fromChild.startsWith(`${header}\n\n`), `${of} on ${suffix}`).toBe(true);
      expect(fromChild.slice(header.length + 2)).toBe(fromDoc);
    }
  });
});

describe("list(of: comments) on an AC or Issue ref refuses, naming the parent Spec (ac-27)", () => {
  it.each([
    ["an AC", "/acs/ac-1"],
    ["an Issue", "/issues/issue-1"],
  ])("%s ref, before any lookup", async (kind, suffix) => {
    tagAc(AC_COMMENTS);
    const parent = specRef.replace(/spec-\d+$/, "spec-999");
    await expect(call("list", { of: "comments", ref: `${parent}${suffix}` })).rejects.toThrow(
      `\`list(of: "comments")\` does not take ${kind} ref: comments target a document, section, decision or task. ` +
        `List the Spec's comments with list({ of: "comments", ref: "${parent}" }).`,
    );
  });

  it("a doc, section, decision or task ref still lists", async () => {
    tagAc(AC_COMMENTS);
    expect(await body({ of: "comments", ref: specRef })).toContain("Section note.");
    expect(await body({ of: "comments", ref: `${specRef}/sections/s-1` })).toContain("Section note.");
    expect(await body({ of: "comments", ref: `${specRef}/decisions/dec-1` })).toContain("Decision note.");
    expect((await body({ of: "comments", ref: `${specRef}/tasks/t-1` })).trim()).toBe("No comments on this target.");
  });
});
