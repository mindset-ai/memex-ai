// spec-625 t-1 (dec-1) — get_doc answers every ref get(ref) answers.
//
// Prod, 2026-10-13 → 11-12: `get_doc expects a document, or a decision / section /
// task within one; got ac` was the top error on the MCP surface (120 from 9 users),
// with `got issue` behind it (32 from 10). `get` has answered those refs since
// spec-511 dec-11. get_doc now delegates them to the same content views, so the two
// tools cannot drift apart: parity is by construction, and these tests pin it.
//
// Driven through createMcpServer's registered handlers, so the choke point
// (runToolWithSpecTraffic) and the guidance envelope are the production ones: a
// parity claim about the handler alone would miss the envelope, which keys on the
// tool name (ac-6).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { agentSessionClaims, mcpSessions } from "../db/schema.js";
import { createMcpServer } from "../mcp/tools.js";
import { memexSlugsById } from "../mcp/refs.js";
import { createDocDraft, updateDocStatus } from "../services/documents.js";
import { createAc } from "../services/acs.js";
import { createIssue } from "../services/issues.js";
import { addComment } from "../services/comments.js";
import { createStandard } from "../services/standards.js";
import { createClause } from "../services/clauses.js";
import { addMilestoneAc, createMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-625/acs/ac-${n}`;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

async function call(
  userId: string,
  tool: string,
  args: Record<string, unknown>,
  sessionId?: string,
): Promise<ToolResult> {
  const registry = (createMcpServer(userId, undefined, sessionId) as unknown as { _registeredTools: Registry })
    ._registeredTools;
  return registry[tool].handler(args, {} as unknown);
}

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

let fx: MilestoneFixtureMemex;
const refs = {} as {
  spec: string;
  section: string;
  ac: string;
  issue: string;
  comment: string;
  milestone: string;
  milestoneAc: string;
  clause: string;
};
const sessions: string[] = [];

/** A real MCP session (mcp_tool_calls rows FK to mcp_sessions), worker-unique (std-37). */
async function newSession(): Promise<string> {
  const id = `s625-${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}-${sessions.length}`;
  await db.insert(mcpSessions).values({ sessionId: id, userId: fx.actor.id });
  sessions.push(id);
  return id;
}

beforeAll(async () => {
  fx = await seedMilestoneMemex("s625");
  const slugs = (await memexSlugsById(fx.memexId))!;
  const memex = `${slugs.namespace}/${slugs.memex}`;
  const ctx = { actorUserId: fx.actor.id, channel: "mcp" as const };

  const spec = await createDocDraft(fx.memexId, "Every-ref fixture", "Overview body.", "spec", undefined, undefined, fx.actor.id, ctx);
  const base = `${memex}/specs/${spec.handle}`;
  const overview = await db.query.docSections.findFirst({ where: (s, { eq }) => eq(s.docId, spec.id) });

  const ac = await createAc({ memexId: fx.memexId, briefId: spec.id, kind: "scope", statement: "Agents read an AC by its ref." }, ctx);
  const issue = await createIssue({
    memexId: fx.memexId,
    docId: spec.id,
    title: "An aside",
    body: "Parked for later.",
    type: "todo",
    createdByUserId: fx.actor.id,
  });
  const comment = await addComment(fx.memexId, overview!.id, fx.actor.name, "A comment on the overview.");

  const ms = await createMilestone({ actorUserId: fx.actor.id, channel: "rest_ui" }, fx.memexId, {
    title: "Every-ref milestone",
    ownerUserId: fx.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `s625-${Date.now().toString(36)}` },
  });
  await addMilestoneAc({ actorUserId: fx.actor.id, channel: "rest_ui" }, fx.memexId, ms.handle, "Orders ship the same day");

  const std = await createStandard(fx.memexId, {
    title: "Every-ref standard",
    sections: [{ sectionType: "rule", content: "A rule body." }],
  });
  const clause = await createClause(fx.memexId, std.sections[0]!.id, "A clause body.");

  Object.assign(refs, {
    spec: base,
    section: `${base}/sections/s-${overview!.seq}`,
    ac: `${base}/acs/ac-${ac.seq}`,
    issue: `${base}/issues/issue-${issue.seq}`,
    comment: `${base}/comments/c-${comment.seq}`,
    milestone: `${memex}/milestones/${ms.handle}`,
    milestoneAc: `${memex}/milestones/${ms.handle}/acs/ac-1`,
    clause: `${memex}/standards/${std.handle}/clauses/cl-${clause.seq}`,
  });
});

afterAll(async () => {
  if (sessions.length > 0) {
    await db.delete(agentSessionClaims).where(inArray(agentSessionClaims.sessionId, sessions));
  }
  await cleanupMilestoneFixtures();
});

const DELEGATED = ["ac", "issue", "comment", "milestoneAc"] as const;

describe("get_doc answers the refs it used to refuse (ac-1, ac-5)", () => {
  it.each(DELEGATED)("a %s ref returns the entity on the first call, not a ValidationError", async (kind) => {
    tagAc(AC(1));
    tagAc(AC(5));
    const r = await call(fx.actor.id, "get_doc", { ref: refs[kind] });
    expect(r.isError, text(r)).toBeFalsy();
    expect(text(r)).not.toContain("get_doc expects");
    expect(text(r)).toContain(refs[kind]);
  });
});

describe("get_doc's response is get's response, envelope included (ac-6, ac-5)", () => {
  it.each(DELEGATED)("%s ref, terse", async (kind) => {
    tagAc(AC(6));
    tagAc(AC(5));
    const viaGet = await call(fx.actor.id, "get", { ref: refs[kind] });
    const viaGetDoc = await call(fx.actor.id, "get_doc", { ref: refs[kind] });
    expect(viaGet.isError, text(viaGet)).toBeFalsy();
    expect(text(viaGetDoc)).toBe(text(viaGet));
  });

  it.each(DELEGATED)("%s ref, verbose, each on a fresh session", async (kind) => {
    tagAc(AC(6));
    // A fresh session each, so the once-per-session handoff and cadence state are
    // the same on both sides: the comparison is of the tools, not of the order.
    const viaGet = await call(fx.actor.id, "get", { ref: refs[kind], verbose: true }, await newSession());
    const viaGetDoc = await call(fx.actor.id, "get_doc", { ref: refs[kind], verbose: true }, await newSession());
    expect(viaGet.isError, text(viaGet)).toBeFalsy();
    expect(text(viaGetDoc)).toBe(text(viaGet));
  });

  it("an AC ref on a Spec in build, verbose: the handoff claim and phase blocks match too", async () => {
    tagAc(AC(6));
    // Review round 1 (M3): a draft Spec has no handoff, so the verbose comparison above
    // never reaches the claim or the build-phase guidance. A Spec in build does.
    const ctx = { actorUserId: fx.actor.id, channel: "mcp" as const };
    const spec = await createDocDraft(fx.memexId, "Build-phase fixture", "Overview body.", "spec", undefined, undefined, fx.actor.id, ctx);
    await updateDocStatus(fx.memexId, spec.id, "build", { ctx });
    const ac = await createAc({ memexId: fx.memexId, briefId: spec.id, kind: "scope", statement: "A build-phase AC." }, ctx);
    const acRef = `${refs.spec.replace(/specs\/[^/]+$/, `specs/${spec.handle}`)}/acs/ac-${ac.seq}`;

    const viaGet = await call(fx.actor.id, "get", { ref: acRef, verbose: true }, await newSession());
    const viaGetDoc = await call(fx.actor.id, "get_doc", { ref: acRef, verbose: true }, await newSession());
    expect(viaGet.isError, text(viaGet)).toBeFalsy();
    // The build-phase guidance is there … and since spec-656 dec-3 an item read
    // names the Spec's phase instead of handing over its full handoff …
    expect(text(viaGet)).toContain("## Phase: build");
    expect(text(viaGet)).not.toContain("── STEP 1: absorb the Spec ──");
    expect(text(viaGet)).toContain(`${spec.handle} is in build.`);
    // … and get_doc's response is get's, byte for byte.
    expect(text(viaGetDoc)).toBe(text(viaGet));
  });

  it("an AC ref carries no orient overview, coverage header or activity block", async () => {
    tagAc(AC(6));
    const out = text(await call(fx.actor.id, "get_doc", { ref: refs.ac, verbose: true }, await newSession()));
    expect(out).not.toContain("**AC coverage:**");
    expect(out).not.toContain("── ACTIVITY ──");
  });
});

describe("refs get_doc already answered are unchanged (ac-2)", () => {
  it("a Spec ref still returns the whole document, with its coverage header when verbose", async () => {
    tagAc(AC(2));
    const out = text(await call(fx.actor.id, "get_doc", { ref: refs.spec, verbose: true }));
    expect(out).toContain("**AC coverage:**");
    expect(out).toContain("Overview body.");
  });

  it("a section ref still returns that section", async () => {
    tagAc(AC(2));
    const out = text(await call(fx.actor.id, "get_doc", { ref: refs.section }));
    expect(out).toContain("one section, in full");
  });

  it("a milestone ref still gets get_doc's document rendering, not get's milestone view", async () => {
    tagAc(AC(2));
    tagAc(AC(5));
    const viaGetDoc = await call(fx.actor.id, "get_doc", { ref: refs.milestone });
    expect(viaGetDoc.isError, text(viaGetDoc)).toBeFalsy();
    const viaGet = await call(fx.actor.id, "get", { ref: refs.milestone });
    expect(text(viaGetDoc)).not.toBe(text(viaGet));
  });
});

describe("clause refs are still refused (ac-7)", () => {
  it("get_doc on a clause ref is a ValidationError, as before", async () => {
    tagAc(AC(7));
    const r = await call(fx.actor.id, "get_doc", { ref: refs.clause });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("got clause");
  });
});

describe("the contract text names the ref kinds get_doc now answers (ac-8)", () => {
  it("the manifest summary and the server description both name AC, Issue, comment and milestone-AC refs", async () => {
    tagAc(AC(8));
    const { toolManifest } = await import("@memex/shared");
    const { docsTools } = await import("./handlers/docs.js");
    const summary = toolManifest.find((t) => t.name === "get_doc")!.summary;
    const description = docsTools.find((t) => t.name === "get_doc")!.description ?? "";
    for (const surface of [summary, description]) {
      expect(surface).toMatch(/\bAC\b/);
      expect(surface).toMatch(/Issue/i);
      expect(surface).toMatch(/comment/i);
      expect(surface).toMatch(/milestone-AC/);
    }
  });
});

describe("serving more ref kinds opens no new read (ac-3)", () => {
  it.each(DELEGATED)("an outsider gets not-found on a %s ref, exactly as from get", async (kind) => {
    tagAc(AC(3));
    const viaGet = await call(fx.outsider.id, "get", { ref: refs[kind] });
    const viaGetDoc = await call(fx.outsider.id, "get_doc", { ref: refs[kind] });
    expect(viaGetDoc.isError).toBe(true);
    expect(text(viaGetDoc)).toMatch(/not found/i);
    expect(text(viaGetDoc)).toBe(text(viaGet));
  });

  it("a ref that does not exist is not-found, not a ValidationError", async () => {
    tagAc(AC(3));
    const r = await call(fx.actor.id, "get_doc", { ref: refs.ac.replace(/ac-\d+$/, "ac-9999") });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/not found/i);
  });
});
