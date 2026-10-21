// spec-590 dec-14 (ac-46, ac-37) — the MCP ref resolver checks read access to the Memex
// a ref names BEFORE it resolves the ref [per std-7].
//
// The defect dec-14 fixed: `resolveRefForUser` resolved the ref first and checked access
// second, so for a Memex the caller cannot read an ABSENT ref came back as
// `Not found: Ref "…" not found (doc_not_found …)` while a PRESENT one came back as the
// membership refusal. The difference told an outsider whether `spec-7` (or `ms-7`, or
// `…/acs/ac-3`) exists in someone else's Memex. With the read check first, the refusal
// depends only on the Memex named in the ref, never on what lives inside it.
//
// What this file proves, for every ref kind (Spec, doc, Standard, milestone, and the
// section / decision / task / Spec AC / milestone AC children):
//   - a present ref and an absent ref into a Memex the caller cannot read give the
//     byte-identical refusal, both from resolveRefForUser and over the MCP `get` tool;
//   - the same holds for an OAuth token scoped to another Org (the orgFilter reaches the
//     check that now runs first) — the caller is a member, the token does not reach;
//   - positive controls: a member resolves every present ref, and gets a plain not-found
//     for every absent one, so "present" and "absent" mean what they say.
//
// The tests assert byte identity, not a particular sentence: which words the refusal uses
// is the read gate's (mcp/auth.ts), and this file pins only that it cannot vary with the
// ref. Fixtures follow std-37: per-run Memexes and users, removed in afterAll.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { orgMemberships } from "../db/schema.js";
import { createMcpServer, resolveRefForUser } from "../mcp/tools.js";
import { memexSlugsById } from "../mcp/refs.js";
import { archiveDoc, createDocDraft } from "../services/documents.js";
import { addSection } from "../services/sections.js";
import { createIssue } from "../services/issues.js";
import { createClause } from "../services/clauses.js";
import { createTask } from "../services/tasks.js";
import { createAc } from "../services/acs.js";
import { addMilestoneAc, createMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC_37 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-37";
const AC_46 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-46";

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

async function mcpGet(userId: string, ref: string, orgFilter?: string | null): Promise<string> {
  const server = createMcpServer(userId, orgFilter) as unknown as { _registeredTools: Registry };
  const r = await server._registeredTools.get.handler({ ref }, {} as unknown);
  return `${r.isError ? "error" : "ok"}|${r.content.map((c) => c.text).join("\n")}`;
}

/** The refusal as the caller sees it: the error class and its message, nothing else. */
async function refusal(userId: string, ref: string, orgFilter?: string | null): Promise<string> {
  try {
    await resolveRefForUser(userId, ref, orgFilter);
    return "resolved";
  } catch (e) {
    const err = e as Error;
    return `${err.constructor.name}|${err.message}`;
  }
}

interface RefCase {
  readonly kind: string;
  readonly present: string;
  /** Absent refs: an unknown handle, and (for a child) a child of an unknown parent. */
  readonly absent: readonly string[];
}

const SECRET_TITLE = "Confidential acquisition plan";
const SECRET_REASON = "Parked until the acquisition closes";

interface GuardedCase extends RefCase {
  /** What a MEMBER gets for the present ref: these docs never simply resolve. */
  readonly member: RegExp;
}

let x: MilestoneFixtureMemex; // the Memex the callers cannot read
let y: MilestoneFixtureMemex; // the callers' own Memex, in another Org
let cases: RefCase[];
let guardedCases: GuardedCase[];
/** Every case an outsider is refused on. */
const outsiderCases = (): RefCase[] => [...cases, ...guardedCases];

beforeAll(async () => {
  x = await seedMilestoneMemex("s590rf-x");
  y = await seedMilestoneMemex("s590rf-y");
  // y.actor is a member of BOTH Orgs: an OAuth token scoped to y's Org must still not
  // reach x (the orgFilter case). x.outsider and y.member hold no membership in x's Org.
  await db.insert(orgMemberships).values({ userId: y.actor.id, orgId: x.orgId, role: "member" });

  const slugs = (await memexSlugsById(x.memexId))!;
  const base = `${slugs.namespace}/${slugs.memex}`;
  const ctx = { actorUserId: x.actor.id, channel: "rest_ui" as const };

  const spec = await createDocDraft(x.memexId, SECRET_TITLE, "Spec body.", "spec", [{ title: "A decision" }]);
  const section = await addSection(x.memexId, spec.id, "goals", "Goals body.", "Goals");
  const task = await createTask(x.memexId, spec.id, "A task", "Task body.");
  const ac = await createAc({ memexId: x.memexId, briefId: spec.id, kind: "implementation", statement: "An AC." });
  const doc = await createDocDraft(x.memexId, `${SECRET_TITLE} notes`, "Doc body.", "document");
  const std = await createDocDraft(x.memexId, `${SECRET_TITLE} rule`, "Standard body.", "standard");
  const ms = await createMilestone(ctx, x.memexId, {
    title: SECRET_TITLE,
    ownerUserId: x.actor.id,
    tag: { kind: "new", value: "secret-acquisition" },
  });
  const msAc = await addMilestoneAc(ctx, x.memexId, ms.handle, "A milestone AC.");
  const issue = await createIssue({ memexId: x.memexId, docId: spec.id, title: "An issue", body: "Issue body.", type: "bug" });
  const ruleSection = await addSection(x.memexId, std.id, "rule", "Rule body.", "Rule");
  const clause = await createClause(x.memexId, ruleSection.id, "A clause.");
  const stdRef = `${base}/standards/${std.handle}`;

  const specRef = `${base}/specs/${spec.handle}`;
  const msRef = `${base}/milestones/${ms.handle}`;
  const ghostSpec = `${base}/specs/spec-99999`;
  const ghostMs = `${base}/milestones/ms-99999`;
  cases = [
    { kind: "Spec", present: specRef, absent: [ghostSpec] },
    { kind: "doc", present: `${base}/docs/${doc.handle}`, absent: [`${base}/docs/doc-99999`] },
    { kind: "Standard", present: `${base}/standards/${std.handle}`, absent: [`${base}/standards/std-99999`] },
    { kind: "milestone", present: msRef, absent: [ghostMs] },
    {
      kind: "section",
      present: `${specRef}/sections/s-${section.seq}`,
      absent: [`${specRef}/sections/s-9999`, `${ghostSpec}/sections/s-1`],
    },
    { kind: "decision", present: `${specRef}/decisions/dec-1`, absent: [`${specRef}/decisions/dec-9999`, `${ghostSpec}/decisions/dec-1`] },
    { kind: "task", present: `${specRef}/tasks/t-${task.seq}`, absent: [`${specRef}/tasks/t-9999`, `${ghostSpec}/tasks/t-1`] },
    { kind: "Spec AC", present: `${specRef}/acs/ac-${ac.seq}`, absent: [`${specRef}/acs/ac-9999`, `${ghostSpec}/acs/ac-1`] },
    { kind: "milestone AC", present: `${msRef}/acs/${msAc.handle}`, absent: [`${msRef}/acs/ac-9999`, `${ghostMs}/acs/ac-1`] },
    { kind: "issue", present: `${specRef}/issues/issue-${issue.seq}`, absent: [`${specRef}/issues/issue-9999`, `${ghostSpec}/issues/issue-1`] },
    {
      kind: "clause",
      present: `${stdRef}/clauses/cl-${clause.seq}`,
      absent: [`${stdRef}/clauses/cl-9999`, `${base}/standards/std-99999/clauses/cl-1`],
    },
  ];

  // Docs a member cannot simply resolve either: an archived Spec (a member is served
  // the stub — title, archiving actor and reason) and a demo Spec (a member is told it
  // is not found). An outsider must get neither: only the Memex's one refusal.
  const archived = await createDocDraft(x.memexId, `${SECRET_TITLE} archived`, "Spec body.", "spec");
  await archiveDoc(x.memexId, archived.id, ctx, SECRET_REASON);
  const demo = await createDocDraft(x.memexId, `${SECRET_TITLE} demo`, "Spec body.", "spec", undefined, { isDemo: true });
  guardedCases = [
    { kind: "archived Spec", present: `${base}/specs/${archived.handle}`, absent: [ghostSpec], member: /^ArchivedDocError\|/ },
    { kind: "demo Spec", present: `${base}/specs/${demo.handle}`, absent: [ghostSpec], member: /^NotFoundError\|/ },
  ];
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("positive controls: the fixture refs mean what they say", () => {
  it("a member of the Memex resolves every present ref and is told every absent one is not found", async () => {
    tagAc(AC_46);
    for (const c of cases) {
      const own = await resolveRefForUser(x.actor.id, c.present);
      expect(own.memexId, c.kind).toBe(x.memexId);
      for (const ref of c.absent) {
        expect(await refusal(x.actor.id, ref), `${c.kind} ${ref}`).toMatch(/^NotFoundError\|/);
      }
    }
  });

  it("a member gets the archived Spec's stub (title and reason) and the demo Spec's not-found", async () => {
    tagAc(AC_46);
    for (const c of guardedCases) {
      expect(await refusal(x.actor.id, c.present), c.kind).toMatch(c.member);
    }
    // The stub really carries what an outsider must never see.
    const stub = await refusal(x.actor.id, guardedCases[0]!.present);
    expect(stub).toContain(SECRET_REASON);
  });
});

describe("a Memex the caller cannot read: present and absent refs are refused identically (dec-14)", () => {
  it("resolveRefForUser gives the byte-identical refusal for every ref kind", async () => {
    tagAc(AC_46);
    tagAc(AC_37);
    for (const c of outsiderCases()) {
      const expected = await refusal(x.outsider.id, c.present);
      expect(expected, c.kind).not.toBe("resolved");
      expect(expected, c.kind).not.toContain(SECRET_TITLE);
      expect(expected, c.kind).not.toContain(SECRET_REASON);
      for (const ref of c.absent) {
        expect(await refusal(x.outsider.id, ref), `${c.kind}: ${ref}`).toBe(expected);
      }
    }
  });

  it("over MCP, `get` returns the byte-identical refusal for every ref kind", async () => {
    tagAc(AC_46);
    tagAc(AC_37);
    for (const c of outsiderCases()) {
      const expected = await mcpGet(y.member.id, c.present);
      expect(expected, c.kind).toMatch(/^error\|/);
      expect(expected, c.kind).not.toContain(SECRET_TITLE);
      expect(expected, c.kind).not.toContain(SECRET_REASON);
      for (const ref of c.absent) {
        expect(await mcpGet(y.member.id, ref), `${c.kind}: ${ref}`).toBe(expected);
      }
    }
  });

  it("every ref kind in one Memex gets the one refusal: it depends on the Memex, not on the ref", async () => {
    tagAc(AC_46);
    const all = new Set<string>();
    for (const c of outsiderCases()) {
      for (const ref of [c.present, ...c.absent]) all.add(await refusal(x.outsider.id, ref));
    }
    expect([...all]).toHaveLength(1);
  });

  it("an OAuth token scoped to another Org is refused identically, though its user is a member (orgFilter)", async () => {
    tagAc(AC_46);
    tagAc(AC_37);
    // Unscoped (PAT), the dual-Org member reads x — so the refusal below is the scope's.
    expect((await resolveRefForUser(y.actor.id, cases[0].present)).memexId).toBe(x.memexId);
    for (const c of outsiderCases()) {
      const expected = await refusal(y.actor.id, c.present, y.orgId);
      expect(expected, c.kind).not.toBe("resolved");
      const expectedMcp = await mcpGet(y.actor.id, c.present, y.orgId);
      expect(expectedMcp, c.kind).toMatch(/^error\|/);
      for (const ref of c.absent) {
        expect(await refusal(y.actor.id, ref, y.orgId), `${c.kind}: ${ref}`).toBe(expected);
        expect(await mcpGet(y.actor.id, ref, y.orgId), `${c.kind}: ${ref}`).toBe(expectedMcp);
      }
    }
  });
});
