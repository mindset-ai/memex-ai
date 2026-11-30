// spec-605 t-4: a Spec's comment listing includes the comments attached to its
// acceptance criteria, so a criterion-rewrite proposal is listed with its ref instead
// of the Spec reading as having no comments.
//
//   ac-16  list({ of: 'comments', ref: <spec ref> }) includes the open comments whose
//          ac_id names one of that Spec's criteria, each with its c-N ref and the
//          criterion it is attached to
//   ac-6   (scope) the outcome that proves
//
// The tool cases go through the registered MCP tool; the service case pins the
// grouped result the REST route returns.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, orgMemberships } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { createDocDraft } from "../services/documents.js";
import { createDecision } from "../services/decisions.js";
import { createAc } from "../services/acs.js";
import { proposeAcSupersession } from "../services/ac-supersession.js";
import { addComment, listCommentsForDoc, reviewDocComments } from "../services/comments.js";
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

const createdDocIds: string[] = [];
let memexId: string;
let memexArg: string;
let userId: string;

beforeAll(async () => {
  memexId = await makeTestMemex("s605acomments");
  const orgId = await getOrgIdForMemex(memexId);
  if (!orgId) throw new Error("fixture memex has no org");
  const user = await upsertUserByEmail(`s605-acomments-${crypto.randomUUID().slice(0, 8)}@example.test`);
  await db.insert(orgMemberships).values({ userId: user.id, orgId, role: "member" });
  userId = user.id;
  const slugs = await memexSlugsById(memexId);
  if (!slugs) throw new Error("fixture memex has no slugs");
  memexArg = `${slugs.namespace}/${slugs.memex}`;
});

afterAll(async () => {
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
});

/** A Spec whose criterion ac-2 carries an open supersession proposal and nothing else is commented. */
async function specWithProposal(title: string) {
  const spec = await createDocDraft(memexId, title, "purpose", "spec");
  createdDocIds.push(spec.id);
  await createAc({ memexId, briefId: spec.id, kind: "implementation", statement: "The report lists one row per order." });
  const criterion = await createAc({
    memexId,
    briefId: spec.id,
    kind: "implementation",
    statement: "The exporter writes one row per invoice.",
  });
  const decision = await createDecision(memexId, spec.id, "Export moved to line items");
  const { comment } = await proposeAcSupersession(
    {
      memexId,
      acId: criterion.id,
      decisionId: decision.id,
      proposedStatement: "The exporter writes one row per line item.",
      rationale: "moved",
    },
    { channel: "mcp" },
  );
  return { spec, criterion, comment, specRef: `${memexArg}/specs/${spec.handle}` };
}

describe("a Spec's comments include those on its acceptance criteria (spec-605 t-4)", () => {
  it("lists a Spec's only open comment, a criterion-rewrite proposal, with its c-N ref and its ac-N", async () => {
    tagAc(acRef(16));
    tagAc(acRef(6));
    const { criterion, comment, specRef } = await specWithProposal("Invoice export");
    const commentRef = `${specRef}/comments/c-${comment.seq}`;

    const r = await call(userId, "list", { of: "comments", ref: specRef });
    const body = text(r);
    expect(r.isError, body).toBeFalsy();
    expect(body).not.toContain("No comments");
    expect(body).not.toMatch(UUID_RE);
    const line = body.split("\n").find((l) => l.includes(commentRef));
    expect(line, body).toBeDefined();
    expect(line).toContain("[plan_revision, open]");
    expect(line).toMatch(new RegExp(`on ac-${criterion.seq}$`));

    // Review mode lists open comments only, and the proposal is one.
    const review = text(await call(userId, "list", { of: "comments", ref: specRef, mode: "review" }));
    expect(review).toContain(commentRef);
    expect(review).toMatch(new RegExp(`on ac-${criterion.seq}$`, "m"));

    // The verbose listing groups the proposal under its criterion.
    const verbose = text(await call(userId, "list", { of: "comments", ref: specRef, verbose: true }));
    expect(verbose).toContain(`## Criterion: ac-${criterion.seq}`);
    expect(verbose).toContain("The exporter writes one row per line item.");
    expect(verbose).not.toContain("No comments on this document.");

    // A type filter still narrows, the criterion group included.
    const drift = text(await call(userId, "list", { of: "comments", ref: specRef, types: ["drift"] }));
    // spec-664: a new Spec starts in specify, so the phase footer follows the tool's line.
    expect(drift.split("\n\n##### MEMEX FOOTER")[0]).toBe("No comments on this doc.");
  });

  it("the grouped result carries the criterion group alongside the three existing groups", async () => {
    tagAc(acRef(16));
    const { spec, criterion, comment } = await specWithProposal("Ledger export");
    const onSection = await addComment(memexId, spec.sections[0]!.id, "Reviewer", "Is the purpose complete?");

    const all = await listCommentsForDoc(memexId, spec.id);
    expect(all.sections.map((g) => g.comments.map((c) => c.id))).toStrictEqual([[onSection.id]]);
    expect(all.decisions).toStrictEqual([]);
    expect(all.tasks).toStrictEqual([]);
    expect(all.acs?.map((g) => ({ ac: g.ac.seq, comments: g.comments.map((c) => c.id) }))).toStrictEqual([
      { ac: criterion.seq, comments: [comment.id] },
    ]);

    const open = await reviewDocComments(memexId, spec.id);
    expect(open.acs?.map((g) => g.ac.seq)).toStrictEqual([criterion.seq]);
  });
});
