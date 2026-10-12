// spec-511 t-15 (dec-11): get_ac, get_issue, get_test_matrix, export_doc, get_prompt
// and get_spec_roles fold into one read, `get(ref, view)`. Each (view, ref kind)
// pair delegates to the read it replaced; content on a document, section, decision
// or task ref is get_doc's own handler, so `get` and `get_doc` answer identically
// for the same ref (ac-19, ac-26). A pair that does not apply is refused from the
// ref's shape, before any lookup. Exercised through the real MCP registry, so the
// choke point (footer, telemetry) runs as it does in prod.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { GET_PROMPT_PROSE, resolveRetiredCall, retiredToolNames, toolManifest } from "@memex/shared";
import { db } from "../db/connection.js";
import { memexes } from "../db/schema.js";
import { makeTestMemexWithDevAdmin, seedTestEvent } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createDocDraft, updateDocStatus } from "../services/documents.js";
import { createMcpServer } from "./tools.js";
import { splitToolResult } from "./footer-delimiter.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-511";
const AC_SUBREF = `${SPEC}/acs/ac-19`;
const AC_HINT = `${SPEC}/acs/ac-25`;
const AC_PARITY = `${SPEC}/acs/ac-26`;
const AC_VIEWS = `${SPEC}/acs/ac-28`;
const AC_NO_ORIENT = `${SPEC}/acs/ac-18`;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** The spec-249 status overview leads with `decisions: N (M unresolved) · tasks: …`. */
const OVERVIEW = /decisions: \d+ \(\d+ unresolved\) · tasks:/;
const AC_ALIAS = `${SPEC}/acs/ac-11`;

const FOLDED: Record<string, string> = {
  get_ac: "content",
  get_issue: "content",
  get_test_matrix: "tests",
  export_doc: "export",
  get_prompt: "prompt",
  get_spec_roles: "roles",
};

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

let memexId: string;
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

const body = async (name: string, args: Record<string, unknown>) => splitToolResult(await call(name, args)).body;

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("gtr");
  memexId = seeded.memexId;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
  const doc = await createDocDraft(memexId, "Get fold", "The purpose of this Spec.", "spec");
  specRef = `${seeded.slug}/main/specs/${doc.handle}`;
  await updateDocStatus(memexId, doc.id, "specify");
  await call("decision", { verb: "create", ref: specRef, title: "Which store?" });
  await call("ac", { verb: "create", ref: specRef, kind: "scope", statement: "Rows are cached." });
  await updateDocStatus(memexId, doc.id, "build");
  await call("task", { verb: "create", ref: specRef, title: "Cache rows", description: "Add the cache." });
  await call("issue", { verb: "register", spec_ref: specRef, type: "todo", title: "Check eviction", body: "LRU or TTL." });
  await seedTestEvent({ subjectRef: `${specRef}/acs/ac-1`, status: "pass", testIdentifier: "tests/cache.test.ts::hits" });
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

describe("the get tool's surface", () => {
  it("one read-only `get` tool, its five views each a verb read by `view`, content by default", () => {
    tagAc(AC_VIEWS);
    const get = toolManifest.find((e) => e.name === "get")!;
    expect(Object.keys(get.verbs).sort()).toEqual(["content", "export", "prompt", "roles", "tests"]);
    expect(get).toMatchObject({ verbArg: "view", defaultVerb: "content", readOnlyHint: true, destructiveHint: false });
  });

  it("the six folded names are gone from the surface and alias to get with their view", () => {
    tagAc(AC_VIEWS);
    tagAc(AC_ALIAS);
    const registered = Object.keys(
      (createMcpServer(userId) as unknown as { _registeredTools: Record<string, unknown> })._registeredTools,
    );
    for (const [name, view] of Object.entries(FOLDED)) {
      expect(registered, name).not.toContain(name);
      expect(retiredToolNames[name as keyof typeof retiredToolNames], name).toMatchObject({ tool: "get", verb: view });
      expect(resolveRetiredCall(name, { ref: specRef })).toMatchObject({
        kind: "dispatch",
        tool: "get",
        arguments: { ref: specRef, view },
      });
    }
  });
});

describe("get(view: content) answers exactly as get_doc for the same ref (ac-19, ac-26)", () => {
  it.each([
    ["the document", ""],
    ["a section", "/sections/s-1"],
    ["a decision", "/decisions/dec-1"],
    ["a task", "/tasks/t-1"],
  ])("%s, default and verbose", async (_label, suffix) => {
    tagAc(AC_SUBREF);
    tagAc(AC_PARITY);
    const ref = `${specRef}${suffix}`;
    for (const verbose of [undefined, true]) {
      // The WHOLE response, footer included: get_doc's orient overview and ACTIVITY
      // block ride the footer, and get must carry them exactly as get_doc does.
      const viaGet = await call("get", { ref, verbose });
      expect(viaGet, `${ref} verbose=${verbose}`).toBe(await call("get_doc", { ref, verbose }));
      expect(splitToolResult(viaGet).body.length).toBeGreaterThan(0);
    }
  });

  it("the document read carries get_doc's orient overview and ACTIVITY block", async () => {
    tagAc(AC_PARITY);
    const footer = splitToolResult(await call("get", { ref: specRef })).footer ?? "";
    expect(footer).toMatch(OVERVIEW);
    expect(footer).toContain("── ACTIVITY ──");
  });

  it("a sub-ref returns the child, not the document", async () => {
    tagAc(AC_SUBREF);
    const decision = await body("get", { ref: `${specRef}/decisions/dec-1` });
    expect(decision).toContain("Which store?");
    expect(decision).not.toContain("Cache rows");
  });
});

describe("each folded read is a view of get (ac-28)", () => {
  it("content on an AC ref and an Issue ref", async () => {
    tagAc(AC_VIEWS);
    expect(await body("get", { ref: `${specRef}/acs/ac-1` })).toContain('[scope, active] "Rows are cached."');
    const issue = await body("get", { ref: `${specRef}/issues/issue-1` });
    expect(issue).toContain("Check eviction");
    // The terse read names the Issue by ref and never leaks its UUID (b-36 D-8).
    expect(issue).toContain(`ref: ${specRef}/issues/issue-1`);
    expect(issue).not.toMatch(UUID_RE);
  });

  it("tests on an AC ref is the per-identifier digest", async () => {
    tagAc(AC_VIEWS);
    const tests = await body("get", { ref: `${specRef}/acs/ac-1`, view: "tests" });
    expect(tests).toContain("tests/cache.test.ts::hits");
    expect(tests).toContain("latest pass");
  });

  it("export on a document ref is the lossless markdown", async () => {
    tagAc(AC_VIEWS);
    expect(await body("get", { ref: specRef, view: "export" })).toContain("The purpose of this Spec.");
  });

  it("prompt on a Spec ref is the phase handoff, without the pointer to itself", async () => {
    tagAc(AC_VIEWS);
    const prompt = await call("get", { ref: specRef, view: "prompt" });
    expect(prompt).toContain("BUILD it end-to-end");
    expect(prompt).not.toContain(GET_PROMPT_PROSE.pointer);
    // The pointer still rides the document read's footer, so the suppression is specific.
    expect(await call("get_doc", { ref: specRef })).toContain(GET_PROMPT_PROSE.pointer);
  });

  it("roles on a Spec ref lists its editors and the caller's role", async () => {
    tagAc(AC_VIEWS);
    expect(await body("get", { ref: specRef, view: "roles" })).toMatch(/role/i);
  });

  it("an old name reaches the same body as its view", async () => {
    tagAc(AC_VIEWS);
    tagAc(AC_ALIAS);
    const resolved = resolveRetiredCall("get_test_matrix", { ref: `${specRef}/acs/ac-1` });
    if (resolved?.kind !== "dispatch") throw new Error("get_test_matrix does not dispatch");
    expect(await body(resolved.tool, resolved.arguments)).toBe(
      await body("get", { ref: `${specRef}/acs/ac-1`, view: "tests" }),
    );
  });
});

describe("no view but a document read gains the orient overview (ac-18)", () => {
  it.each([
    ["content on an AC", "/acs/ac-1", undefined],
    ["content on an Issue", "/issues/issue-1", undefined],
    ["tests on an AC", "/acs/ac-1", "tests"],
    ["roles on the Spec", "", "roles"],
  ])("%s", async (_label, suffix, view) => {
    tagAc(AC_NO_ORIENT);
    const res = await call("get", { ref: `${specRef}${suffix}`, view });
    expect(res).not.toMatch(OVERVIEW);
    // The control: the same Spec's document read does carry it.
    expect(await call("get_doc", { ref: specRef })).toMatch(OVERVIEW);
  });
});

describe("a view that does not apply is refused from the ref's shape, before any lookup", () => {
  it.each([
    ["tests", "/sections/s-1", /does not apply to a section ref\. For a section ref, the views are: content\./],
    ["prompt", "/acs/ac-1", /does not apply to an AC ref\. For an AC ref, the views are: content, tests\./],
    ["roles", "/decisions/dec-1", /the views are: content\./],
    ["content", "/comments/c-1", /No view reads a comment ref/],
  ])("view %s on %s", async (view, suffix, message) => {
    tagAc(AC_VIEWS);
    await expect(call("get", { ref: `${specRef}${suffix}`, view })).rejects.toThrow(message);
  });

  it("a ref that does not exist is never reached: the shape decides first", async () => {
    tagAc(AC_VIEWS);
    // spec-999 does not exist; were it looked up, the error would be a not-found.
    await expect(call("get", { ref: `${specRef.replace(/spec-\d+$/, "spec-999")}/acs/ac-1`, view: "export" })).rejects.toThrow(
      /does not apply to an AC ref/,
    );
  });
});

describe("a malformed ref names the canonical ref to retry, on get and get_doc alike (ac-25)", () => {
  it.each(["get", "get_doc"])("%s", async (tool) => {
    tagAc(AC_HINT);
    await expect(call(tool, { ref: `${specRef}/dec-1` })).rejects.toThrow(
      `did you mean "${specRef}/decisions/dec-1"?`,
    );
    await expect(call(tool, { ref: "spec-1" })).rejects.not.toThrow(/did you mean/);
  });
});
