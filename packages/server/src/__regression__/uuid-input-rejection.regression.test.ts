// b-36 T-7: regression gate for D-7 — every entity-acting MCP tool rejects
// raw UUID inputs at the boundary with the canonical "UUID inputs no longer
// accepted" error message.
//
// `mcp/refs.ts:assertRefNotUuid` (invoked by `resolveRefArg` in
// `agent/tool-specs.ts`) emits the verbatim phrase
//
//     UUID inputs no longer accepted; pass the ref.
//
// when a `ref` argument is a UUID. This regression suite asserts every
// ref-accepting catalogued tool surfaces that exact phrase when called with
// a UUID. Catches the regression where someone forgets to thread
// `assertRefNotUuid` through a new tool — the error would silently become
// "ref not found" instead, which is harder to diagnose.
//
// Skips: same justification as ref-emission.regression.test.ts. Tools that
// take `memex` (not `ref`) — `list_docs`, `create_doc`, `list_memexes` —
// don't have a `ref` field to attack with, so they're out of scope here.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "../db/connection.js";
import {
  memexes,
  documents,
  decisions,
  tasks,
  docSections,
  docComments,
  users,
} from "../db/schema.js";
import { makeTestMemex } from "../services/test-helpers.js";
import { toolSpecs, type ToolCtx } from "../agent/tool-specs.js";
import { operationsOf, verbArgOf } from "@memex/shared";

const FAKE_UUID = "00000000-0000-0000-0000-0000000000aa";

const cleanup = {
  memexes: [] as string[],
  docs: [] as string[],
  users: [] as string[],
};

afterAll(async () => {
  if (cleanup.memexes.length) {
    await db.delete(docComments).where(inArray(docComments.memexId, cleanup.memexes)).catch(() => {});
  }
  if (cleanup.docs.length) {
    await db.delete(tasks).where(inArray(tasks.docId, cleanup.docs)).catch(() => {});
    await db.delete(decisions).where(inArray(decisions.docId, cleanup.docs)).catch(() => {});
    await db.delete(docSections).where(inArray(docSections.docId, cleanup.docs)).catch(() => {});
    await db.delete(documents).where(inArray(documents.id, cleanup.docs)).catch(() => {});
  }
  for (const id of cleanup.memexes) {
    await db.delete(memexes).where(eq(memexes.id, id)).catch(() => {});
  }
  for (const id of cleanup.users) {
    await db.delete(users).where(eq(users.id, id)).catch(() => {});
  }
});

// Tools that have no `ref` arg (memex-scoped or analysis-only). Skipped
// because they can't be probed for UUID rejection on the `ref` field.
const NO_REF_FIELD = new Set<string>([
  "list_docs",       // takes `memex` (slash form), not `ref`
  "create_doc",      // takes `memex` + `title` + `purpose`, not `ref`
  "list_memexes",    // no args; MCP-only
  "search_memex",    // T-8 owns this; takes `memex` + query, no `ref`
  // spec-300 t-4: get_skill / skill / skill_file take a `ref`, but it is the CANONICAL
  // SKILL-ref grammar (`<ns>/<mx>/skills/skill-N`), not the doc-ref grammar this
  // b-36 guard governs. They reject raw UUIDs at the boundary through their own
  // `parseSkillRef` (a UUID has no `/skills/skill-N` shape → ValidationError), not
  // the shared `assertRefNotUuid` doc-ref guard, so the canonical doc-ref message
  // doesn't apply. Boundary rejection + cross-Memex not-found are asserted in
  // mcp/skills-tools.integration (ac-11).
  "get_skill",
  "skill",
  "skill_file",
]);

// spec-511 t-15 (dec-12): a verb of a ref-taking tool that takes no `ref` itself.
// list(of: "skills") is memex-scoped like list_docs, and list refuses a `ref` on it.
// spec-590 t-12: list(of: "milestones") is memex-scoped the same way. (milestone:create
// takes no ref either, but its handler refuses a UUID ref before the verb, so it stays
// probed here.)
// spec-605 t-2: list(of: "drift") is memex-scoped the same way.
const NO_REF_OPERATIONS = new Set<string>(["list:skills", "list:milestones", "list:drift"]);

// All shared tool specs that take a `ref` arg — derived dynamically from the
// catalogue so additions are automatically caught.
function refAcceptingTools(): string[] {
  return toolSpecs
    .filter((s) => Object.prototype.hasOwnProperty.call(s.schema, "ref"))
    .filter((s) => !NO_REF_FIELD.has(s.name))
    .map((s) => s.name);
}

describe("regression: every ref-accepting MCP tool rejects a UUID input with the canonical hard-error (b-36 D-7)", () => {
  let memexId: string;
  let userId: string;

  beforeAll(async () => {
    memexId = await makeTestMemex("uuid-reject");
    cleanup.memexes.push(memexId);
    const [u] = await db
      .insert(users)
      // std-37: a raw-insert fixture user lands `status='active'` (schema default)
      // with `namespace_id` NULL — it never goes through signup/ensureUserNamespace.
      // Use an RFC-6761 test domain (@example.com) so this row can't perturb
      // migration-smoke's "every active user has a namespace" GLOBAL invariant when
      // both files land on the same per-worker DB clone (spec-395). Same convention
      // mixpanel-profile.integration already follows.
      .values({
        email: `uuid-reject-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`,
      } as never)
      .returning();
    cleanup.users.push(u.id);
    userId = u.id;
  });

  function ctxForUuidProbe(): ToolCtx {
    // The boundary guard fires before any DB work. We supply a real-shape ctx
    // anyway so the spec doesn't crash on missing methods if some shared spec
    // touches ctx before validation (defensive).
    return {
      userId,
      resolveMemexFromEntity: async () => memexId,
      resolveMemex: async () => memexId,
      resolveRef: async () => {
        // Should never be reached — the UUID guard should reject first.
        throw new Error("resolveRef called: ref guard didn't fire?");
      },
      workspaceUrl: async () => "",
      verbose: false,
    };
  }

  it("every ref-accepting catalogued tool rejects a UUID at the boundary with the canonical message", async () => {
    const tools = refAcceptingTools();
    expect(tools.length, "regression suite found no ref-accepting tools; catalogue is empty?").toBeGreaterThan(0);
    const failures: string[] = [];
    for (const name of tools) {
      const spec = toolSpecs.find((s) => s.name === name);
      if (!spec) {
        failures.push(`${name}: spec not registered`);
        continue;
      }
      // spec-511 t-12: a verb tool is probed once per verb, since each verb resolves
      // its ref on its own path and one wired verb proves nothing about the others.
      for (const { label, input } of probesFor(name)) {
        try {
          // Supply only the UUID plus minimum-shape required fields. The ref
          // guard fires first regardless of the other args, so passing dummy
          // strings is safe.
          await spec.handler(input, ctxForUuidProbe());
          failures.push(`${label}: accepted a UUID without throwing — the boundary guard isn't wired in.`);
        } catch (err) {
          const msg = (err as Error).message ?? "";
          if (!msg.includes("UUID inputs no longer accepted")) {
            failures.push(`${label}: threw, but not the canonical message — got: "${msg}"`);
          }
        }
      }
    }
    expect(failures, failures.length === 0 ? "" : failures.join("\n")).toEqual([]);
  });

  // spec-566 t-2 (ac-18). The sweep above probes the `ref` argument, which every
  // catalogued tool has. `propose_ac_supersession` carries a SECOND ref —
  // `decision_ref`, mandatory per dec-6 — and a second ref argument is exactly
  // where the boundary guard gets forgotten: the sweep would stay green while the
  // superseding decision was addressable by raw UUID. Extended here rather than in
  // a parallel check of its own, per ac-18.
  it("ac_supersession(verb: propose) rejects a UUID in decision_ref, not just in ref", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-566/acs/ac-18");

    const spec = toolSpecs.find((s) => s.name === "ac_supersession");
    expect(spec, "ac_supersession must be catalogued").toBeTruthy();

    // `ref` resolves to a plausible AC so the handler reaches decision_ref; the
    // guard under test is the one on the SECOND argument.
    const ctx: ToolCtx = {
      userId,
      resolveMemexFromEntity: async () => memexId,
      resolveMemex: async () => memexId,
      resolveRef: async () => ({
        entity: { kind: "ac", row: { id: "ac-row-id" } },
        memexId,
        doc: { id: "doc-id", memexId },
        slugs: { namespace: "ns", memex: "mx" },
      }),
      workspaceUrl: async () => "",
      verbose: false,
    } as unknown as ToolCtx;

    await expect(
      spec!.handler(
        {
          verb: "propose",
          reason: "A one-line reason for the Inbox.",
          ref: "ns/mx/specs/spec-1/acs/ac-1",
          decision_ref: FAKE_UUID,
          proposed_statement: "x",
        },
        ctx,
      ),
    ).rejects.toThrow(/UUID inputs no longer accepted/);
  });
});

// spec-511 t-12: the extra fields a verb needs before its handler reaches the ref
// guard, keyed `tool:verb`. A verb absent here needs nothing but its ref.
const VERB_STUBS: Readonly<Record<string, Record<string, unknown>>> = {
  "comment:add": { content: "x" },
  "comment:assign": { user: "probe@example.test" },
  "section:add": { sectionType: "x", content: "x" },
  "section:update": { content: "x" },
  "section:edit": { oldText: "x", newText: "y" },
  "section:retitle": { title: "x" },
  "clause:add": { body: "x" },
  "clause:edit": { body: "x" },
  "issue:resolve": { resolution: "resolved" },
  "standard:flag-drift": { observation: "x", reason: "A one-line reason for the Inbox." },
  // spec-669: describe needs one of its two fields before it reaches the ref guard.
  "standard:describe": { shortName: "x" },
  // propose-change takes no top-level `ref`: each clause it targets is a ref in `operations`.
  "standard:propose-change": { ref: undefined, operations: [{ op: "delete", ref: FAKE_UUID }], reason: "A one-line reason for the Inbox." },
  // register refuses `ref`: the Spec it homes the Issue on rides `spec_ref`.
  "issue:register": { ref: undefined, spec_ref: FAKE_UUID, title: "x", body: "x", type: "bug" },
  // supersede needs a successor (null clears, so it reaches the ref guard without one).
  "spec:supersede": { supersededBy: null },
  "spec:override": { reason: "x" },
  "spec:update": { title: "x" },
  // spec-455 t-5: a drop point; the lead `ref` is still validated before it.
  "spec:place": { top: true },
  // spec-589 t-3: each needs its reason to reach the ref guard.
  "spec:pause": { reason: "x" },
  "spec:unpause": { reason: "x" },
  "spec:proceed": { reason: "x" },
  // spec-651: unassign needs its user (assign's defaults to the caller).
  "spec:unassign": { user: "probe@example.test" },
  "task:create": { title: "x", description: "x" },
  // At least one mutating field — status keeps the spec happy.
  "task:update": { status: "in_progress" },
  "decision:create": { title: "x" },
  "decision:update": { status: "open" },
  "decision:resolve": { resolution: "x" },
  "decision:reject": { reason: "x" },
  "ac:create": { kind: "scope", statement: "x" },
  "ac:update": { statement: "x" },
  "ac:link": { decision_ref: "ns/mx/specs/spec-1/decisions/dec-1" },
  "ac_supersession:propose": { decision_ref: "ns/mx/specs/spec-1/decisions/dec-1", reason: "A one-line reason for the Inbox." },
  "ac_supersession:apply": { decision_ref: "ns/mx/specs/spec-1/decisions/dec-1" },
};

/** One probe per verb for a verb tool, one probe for any other tool. */
function probesFor(name: string): { label: string; input: Record<string, unknown> }[] {
  const verbArg = verbArgOf(name);
  const spec = toolSpecs.find((s) => s.name === name);
  if (!spec || !Object.prototype.hasOwnProperty.call(spec.schema, verbArg)) {
    return [{ label: name, input: buildMinimalInput(name) }];
  }
  return operationsOf(name).filter((op) => !NO_REF_OPERATIONS.has(op)).map((op) => {
    const verb = op.slice(name.length + 1);
    const input = { ...buildMinimalInput(name), [verbArg]: verb, ...VERB_STUBS[op] };
    return { label: op, input: Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) };
  });
}

// Build minimum-shape input for a tool — only fields that must be present for
// the handler to reach the ref guard. The guard fires before any other
// validation, so we can keep these stubs lean.
function buildMinimalInput(name: string): Record<string, unknown> {
  const base: Record<string, unknown> = { ref: FAKE_UUID };
  // Required-field stubs for tools whose schema validates structure before
  // reaching the handler body. zod processes the whole schema regardless of
  // order, so missing required fields would yield a zod error before the
  // ref guard fires.
  switch (name) {
    case "list_comments":
      // no extra required fields
      break;
    case "assess_spec":
      base.mode = "phase";
      base.target = "build";
      break;
    case "publish_spec":
      // no extra required fields
      break;
  }
  return base;
}
