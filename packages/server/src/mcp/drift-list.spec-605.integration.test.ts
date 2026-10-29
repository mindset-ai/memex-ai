// spec-605 t-2 — an agent can read and work the Drift Inbox through `list`.
//
//   ac-9   list(of: 'drift', memex) is listDriftInbox, same set and order; `ref` refused
//   ac-10  limit (clamped 1..200) and cursor page through every item exactly once
//   ac-11  each row's ref is accepted as-is by the verb that decides that kind of item
//   ac-12  doc and kind narrow; an unknown handle is an empty page
//   ac-13  the in-app drift agent is allowed list(of: 'drift')
//   ac-14  the shared manifest declares the value and its arguments, and a tool that
//          accepts a verb its manifest entry omits fails the guard
//   ac-1, ac-3, ac-5 (scope) the agent-facing outcomes those prove
//
// Every call goes through the registered MCP tool, so what is proven is what an
// external agent meets: the argument checks, the rendering and the refs.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { operationsOf, toolManifest, verbArgOf } from "@memex/shared";
import { db } from "../db/connection.js";
import { documents, orgMemberships } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { toolSpecs } from "../agent/tool-specs.js";
import { isOperationAllowedInMode } from "../agent/tools.js";
import { createStandard, flagDrift, proposeStandardChange } from "../services/standards.js";
import { addClausesToSection } from "../services/clauses.js";
import { createDocDraft } from "../services/documents.js";
import { createDecision } from "../services/decisions.js";
import { createAc } from "../services/acs.js";
import { proposeAcSupersession } from "../services/ac-supersession.js";
import { listDriftInbox } from "../services/drift-inbox.js";
import { getOrgIdForMemex } from "../services/memexes.js";
import { upsertUserByEmail } from "../services/users.js";
import { makeTestMemex } from "../services/test-helpers.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-605";
const acRef = (n: number) => `${SPEC}/acs/ac-${n}`;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

async function call(userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  const registry = (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
  return registry[tool].handler(args, {} as unknown);
}

/** The ref of every row a list response carries, in order. Anchored on the row's own
 *  heading line, because each row repeats its ref inside its "decide:" instruction. */
const refsIn = (body: string) =>
  [...body.matchAll(/^- \[[a-z_]+\] ref: (\S+\/comments\/c-\d+)/gm)].map((m) => m[1]);
const cursorIn = (body: string) => /cursor: '([A-Za-z0-9_-]+)'/.exec(body)?.[1] ?? null;

const createdDocIds: string[] = [];

interface Seeded {
  memexId: string;
  memexArg: string;
  userId: string;
  stdA: string;
  specS: string;
}

async function seed(prefix: string, extraDrift: number): Promise<Seeded> {
  const memexId = await makeTestMemex(prefix);
  const orgId = await getOrgIdForMemex(memexId);
  if (!orgId) throw new Error("fixture memex has no org");
  const user = await upsertUserByEmail(`${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`);
  await db.insert(orgMemberships).values({ userId: user.id, orgId, role: "member" });
  const slugs = await memexSlugsById(memexId);
  if (!slugs) throw new Error("fixture memex has no slugs");

  const stdA = await createStandard(memexId, {
    title: "Naming rules",
    sections: [
      { sectionType: "names", content: "Name things plainly." },
      { sectionType: "files", content: "One concept per file." },
    ],
  });
  createdDocIds.push(stdA.id);
  await flagDrift(memexId, stdA.sections[0].id, "The exporter module is called util2.");
  const [clause] = await addClausesToSection(memexId, stdA.sections[1].id, [
    { body: "One concept per file.", facets: [] },
  ]);
  await proposeStandardChange(
    memexId,
    [{ op: "edit", clauseId: clause.id, after: "One concept per file, under 400 lines." }],
    "files keep growing",
  );

  const specS = await createDocDraft(memexId, "Invoice export", "purpose", "spec");
  createdDocIds.push(specS.id);
  const criterion = await createAc({
    memexId,
    briefId: specS.id,
    kind: "implementation",
    statement: "The exporter writes one row per invoice.",
  });
  const decision = await createDecision(memexId, specS.id, "Export moved to line items");
  await proposeAcSupersession(
    { memexId, acId: criterion.id, decisionId: decision.id, proposedStatement: "The exporter writes one row per line item.", rationale: "moved" },
    { channel: "mcp" },
  );

  if (extraDrift > 0) {
    const busy = await createStandard(memexId, { title: "Busy", sections: [{ sectionType: "do", content: "Do X." }] });
    createdDocIds.push(busy.id);
    for (let i = 0; i < extraDrift; i++) await flagDrift(memexId, busy.sections[0].id, `divergence ${i}`);
  }

  return { memexId, memexArg: `${slugs.namespace}/${slugs.memex}`, userId: user.id, stdA: stdA.handle!, specS: specS.handle! };
}

let big: Seeded;

beforeAll(async () => {
  // 3 typed items + 53 drift observations: 56 open, more than one default page.
  big = await seed("drift-605-list", 53);
});

afterAll(async () => {
  if (createdDocIds.length) {
    await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  }
});

describe("list({ of: 'drift' }) (spec-605 t-2)", () => {
  it("returns the inbox's own rows in its own order, states the total, and refuses a ref", async () => {
    tagAc(acRef(9));
    tagAc(acRef(1));
    const r = await call(big.userId, "list", { of: "drift", memex: big.memexArg });
    const body = text(r);
    expect(r.isError, body).toBeFalsy();
    expect(body).not.toMatch(UUID_RE);
    expect(body).toContain("56 open");

    const slugs = await memexSlugsById(big.memexId);
    const page = await listDriftInbox(big.memexId);
    const expected = page.items.map(
      (row) => `${slugs!.namespace}/${slugs!.memex}/${row.doc.docType === "standard" ? "standards" : "specs"}/${row.doc.handle}/comments/${row.commentHandle}`,
    );
    expect(refsIn(body)).toStrictEqual(expected);

    const refused = await call(big.userId, "list", {
      of: "drift",
      ref: `${big.memexArg}/specs/${big.specS}`,
    });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("does not take `ref`");
  });

  it("pages from the first page to the last, returning every item exactly once", async () => {
    tagAc(acRef(10));
    tagAc(acRef(1));
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const args: Record<string, unknown> = { of: "drift", memex: big.memexArg, limit: 20 };
      if (cursor) args.cursor = cursor;
      const r = await call(big.userId, "list", args);
      const body = text(r);
      expect(r.isError, body).toBeFalsy();
      seen.push(...refsIn(body));
      cursor = cursorIn(body);
      pages += 1;
    } while (cursor && pages < 10);

    expect(pages).toBe(3);
    expect(seen).toHaveLength(56);
    expect(new Set(seen).size).toBe(56);

    // limit is clamped, never refused: 0 reads one row.
    const one = await call(big.userId, "list", { of: "drift", memex: big.memexArg, limit: 0 });
    expect(refsIn(text(one))).toHaveLength(1);
  });

  it("each row's ref is accepted as-is by the verb that decides its kind", async () => {
    tagAc(acRef(11));
    tagAc(acRef(3));
    const small = await seed("drift-605-act", 0);
    const before = text(await call(small.userId, "list", { of: "drift", memex: small.memexArg }));
    expect(before).toContain("3 open");

    const refOfKind = (body: string, kind: string) => {
      const line = body.split("\n").find((l) => l.includes(`[${kind}]`));
      const ref = line ? /ref: (\S+\/comments\/c-\d+)/.exec(line)?.[1] : undefined;
      expect(ref, `${kind} row in:\n${body}`).toBeTruthy();
      return ref!;
    };

    const accepted = await call(small.userId, "ac_supersession", { verb: "accept", ref: refOfKind(before, "criterion_rewrite") });
    expect(accepted.isError, text(accepted)).toBeFalsy();
    const changed = await call(small.userId, "standard", { verb: "accept-change", ref: refOfKind(before, "rule_change") });
    expect(changed.isError, text(changed)).toBeFalsy();
    const resolved = await call(small.userId, "comment", { verb: "resolve", ref: refOfKind(before, "drift"), resolution: "renamed" });
    expect(resolved.isError, text(resolved)).toBeFalsy();

    const after = await call(small.userId, "list", { of: "drift", memex: small.memexArg });
    expect(refsIn(text(after))).toHaveLength(0);
  });

  it("each row says what it is, what it targets, when, and for a proposal what changes", async () => {
    tagAc(acRef(3));
    const body = text(await call(big.userId, "list", { of: "drift", memex: big.memexArg, doc: big.specS }));
    expect(body).toContain("[criterion_rewrite]");
    expect(body).toContain(`ac-1 of ${big.specS}`);
    expect(body).toContain("The exporter writes one row per invoice.");
    expect(body).toContain("The exporter writes one row per line item.");
    expect(body).toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(body).toContain("ac_supersession({ verb: 'accept'");

    const rules = text(await call(big.userId, "list", { of: "drift", memex: big.memexArg, kind: "rule_change" }));
    expect(rules).toContain("One concept per file.");
    expect(rules).toContain("One concept per file, under 400 lines.");
    expect(rules).toContain("standard({ verb: 'accept-change'");
  });

  it("doc and kind narrow the list; an unknown handle is an empty page, an unknown kind is refused", async () => {
    tagAc(acRef(12));
    tagAc(acRef(5));
    const onStd = text(await call(big.userId, "list", { of: "drift", memex: big.memexArg, doc: big.stdA }));
    expect(refsIn(onStd)).toHaveLength(2);
    for (const ref of refsIn(onStd)) expect(ref).toContain(`/standards/${big.stdA}/comments/`);

    const onSpec = text(await call(big.userId, "list", { of: "drift", memex: big.memexArg, doc: big.specS }));
    expect(refsIn(onSpec)).toHaveLength(1);

    const driftOnly = text(await call(big.userId, "list", { of: "drift", memex: big.memexArg, kind: "drift", limit: 200 }));
    expect(refsIn(driftOnly)).toHaveLength(54);
    expect(driftOnly).not.toContain("[rule_change]");
    expect(driftOnly).not.toContain("[criterion_rewrite]");

    const unknown = await call(big.userId, "list", { of: "drift", memex: big.memexArg, doc: "std-999999" });
    expect(unknown.isError, text(unknown)).toBeFalsy();
    expect(refsIn(text(unknown))).toHaveLength(0);

    const badKind = await call(big.userId, "list", { of: "drift", memex: big.memexArg, kind: "bogus" });
    expect(badKind.isError).toBe(true);
    expect(text(badKind)).toContain("drift, rule_change, criterion_rewrite");
  });

  it("the in-app drift agent may list the inbox, and only that list", () => {
    tagAc(acRef(13));
    tagAc(acRef(1));
    expect(isOperationAllowedInMode("drift", "list", { of: "drift" })).toBe(true);
    expect(isOperationAllowedInMode("drift", "list", { of: "tasks" })).toBe(false);
  });

  it("the shared manifest declares drift and its arguments on list", () => {
    tagAc(acRef(14));
    expect(operationsOf("list")).toContain("list:drift");
    const entry = toolManifest.find((e) => e.name === "list");
    for (const arg of ["memex", "doc", "kind", "cursor", "limit"]) expect(entry?.args).toContain(`${arg}?`);
  });

  it("no tool accepts a verb its manifest entry does not declare", () => {
    tagAc(acRef(14));
    const mismatches: string[] = [];
    for (const spec of toolSpecs) {
      const declared = operationsOf(spec.name).map((op) => op.slice(spec.name.length + 1));
      if (declared.length < 2) continue;
      const field = (spec.schema as Record<string, unknown>)[verbArgOf(spec.name)] as
        | { options?: readonly string[] }
        | undefined;
      if (!field?.options) continue;
      const accepted = [...field.options].sort();
      if (JSON.stringify(accepted) !== JSON.stringify([...declared].sort())) {
        mismatches.push(`${spec.name}.${verbArgOf(spec.name)}: accepts [${accepted}] but the manifest declares [${declared}]`);
      }
    }
    expect(mismatches).toStrictEqual([]);
  });
});
