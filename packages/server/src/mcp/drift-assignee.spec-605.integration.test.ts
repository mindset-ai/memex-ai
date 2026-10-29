// spec-605 t-7 — "what is open, and which of it is mine" in one call.
//
//   ac-26  list(of: 'drift', assignee) narrows to items assigned to any listed person
//          ('me', an email, a user id) or to unassigned items ('none'); the total and
//          countDriftInbox honour the same filter
//   ac-27  every row names its assignee or says unassigned, and the first page states
//          how many open items are assigned to the caller
//   ac-22  (scope) the outcome those two prove
//
// Assignments are seeded through assignComment, the same service the assign verb and
// the web route call.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, memexes, orgMemberships, users } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { createStandard, flagDrift } from "../services/standards.js";
import { assignComment } from "../services/comment-mentions.js";
import { countDriftInbox, listDriftInbox } from "../services/drift-inbox.js";
import { getOrgIdForMemex } from "../services/memexes.js";
import { upsertUserByEmail } from "../services/users.js";
import { makeTestMemex } from "../services/test-helpers.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-605";
const acRef = (n: number) => `${SPEC}/acs/ac-${n}`;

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
const rowsIn = (body: string) => body.split("\n").filter((l) => /^- \[[a-z_]+\] ref: /.test(l));
const observationsIn = (body: string) =>
  [...body.matchAll(/observation: "([^"]+)"/g)].map((m) => m[1]).sort();

const createdDocIds: string[] = [];
const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

let memexId: string;
let memexArg: string;
let me: { id: string; email: string };
let colleague: { id: string; email: string };
let outsider: { id: string; email: string };

async function person(label: string, orgId: string | null) {
  const user = await upsertUserByEmail(`${label}-${unique()}@example.test`);
  await db.update(users).set({ name: `Synthetic ${label}` }).where(eq(users.id, user.id));
  if (orgId) await db.insert(orgMemberships).values({ userId: user.id, orgId, role: "member" });
  return { id: user.id, email: user.email! };
}

beforeAll(async () => {
  memexId = await makeTestMemex("drift-605-assignee");
  const orgId = await getOrgIdForMemex(memexId);
  if (!orgId) throw new Error("fixture memex has no org");
  me = await person("me", orgId);
  colleague = await person("colleague", orgId);
  outsider = await person("outsider", null);
  const slugs = await memexSlugsById(memexId);
  memexArg = `${slugs!.namespace}/${slugs!.memex}`;

  const std = await createStandard(memexId, { title: "Rules", sections: [{ sectionType: "do", content: "Do X." }] });
  createdDocIds.push(std.id);
  const item = (body: string) => flagDrift(memexId, std.sections[0].id, body);
  const mine1 = await item("mine one");
  const mine2 = await item("mine two");
  const theirs = await item("theirs");
  await item("nobody's");
  const asMe = { actorUserId: me.id };
  await assignComment(memexId, mine1.id, me.id, asMe);
  await assignComment(memexId, mine2.id, me.id, asMe);
  await assignComment(memexId, theirs.id, colleague.id, asMe);
});

afterAll(async () => {
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
});

describe("list({ of: 'drift', assignee }) (spec-605 t-7)", () => {
  it("narrows to the items assigned to any listed person, or to unassigned ones", async () => {
    tagAc(acRef(26));
    tagAc(acRef(22));
    const cases: Array<{ assignee: string[]; expected: string[] }> = [
      { assignee: ["me"], expected: ["mine one", "mine two"] },
      { assignee: [colleague.email], expected: ["theirs"] },
      { assignee: [me.email, colleague.email], expected: ["mine one", "mine two", "theirs"] },
      { assignee: [colleague.id], expected: ["theirs"] },
      { assignee: ["none"], expected: ["nobody's"] },
      { assignee: ["me", "none"], expected: ["mine one", "mine two", "nobody's"] },
    ];
    for (const c of cases) {
      const r = await call(me.id, "list", { of: "drift", memex: memexArg, assignee: c.assignee });
      const body = text(r);
      expect(r.isError, body).toBeFalsy();
      expect({ case: c.assignee, got: observationsIn(body) }).toStrictEqual({ case: c.assignee, got: [...c.expected].sort() });
      expect(body).toContain(`${c.expected.length} open item${c.expected.length === 1 ? "" : "s"}`);
    }
  });

  it("the total and the count-only read honour the assignee filter", async () => {
    tagAc(acRef(26));
    const filters = [
      { userIds: [me.id], unassigned: false },
      { userIds: [colleague.id], unassigned: false },
      { userIds: [], unassigned: true },
      { userIds: [me.id, colleague.id], unassigned: true },
    ];
    for (const assignees of filters) {
      const page = await listDriftInbox(memexId, { assignees });
      const count = await countDriftInbox(memexId, { assignees });
      expect({ assignees, total: page.total, count }).toStrictEqual({ assignees, total: page.items.length, count: page.items.length });
    }
    expect(await countDriftInbox(memexId, { assignees: { userIds: [me.id], unassigned: false } })).toBe(2);
  });

  it("every row names its assignee or says unassigned, and the first page says how many are the caller's", async () => {
    tagAc(acRef(27));
    tagAc(acRef(22));
    const body = text(await call(me.id, "list", { of: "drift", memex: memexArg }));
    expect(body).toContain("4 open items, 2 assigned to you");
    const rows = rowsIn(body);
    expect(rows).toHaveLength(4);
    expect(rows.filter((l) => l.includes("assigned to Synthetic me"))).toHaveLength(2);
    expect(rows.filter((l) => l.includes("assigned to Synthetic colleague"))).toHaveLength(1);
    expect(rows.filter((l) => l.includes("unassigned"))).toHaveLength(1);

    const theirView = text(await call(colleague.id, "list", { of: "drift", memex: memexArg }));
    expect(theirView).toContain("4 open items, 1 assigned to you");
  });

  it("counts the caller's items inside the active filter, and drops the clause when the filter leaves them out", async () => {
    tagAc(acRef(27));
    const unassigned = text(await call(me.id, "list", { of: "drift", memex: memexArg, assignee: ["none"] }));
    expect(unassigned).toContain("1 open item, 1 on this page");
    expect(unassigned).not.toContain("assigned to you");

    const theirs = text(await call(me.id, "list", { of: "drift", memex: memexArg, assignee: [colleague.email] }));
    expect(theirs).toContain("1 open item, 1 on this page");
    expect(theirs).not.toContain("assigned to you");

    const both = text(await call(me.id, "list", { of: "drift", memex: memexArg, assignee: ["me", colleague.email] }));
    expect(both).toContain("3 open items, 2 assigned to you, 3 on this page");
  });

  it("a reader who is not a member of a public Memex sees the rows without who they are assigned to", async () => {
    tagAc(acRef(27));
    await db.update(memexes).set({ visibility: "public" }).where(eq(memexes.id, memexId));
    try {
      const body = text(await call(outsider.id, "list", { of: "drift", memex: memexArg }));
      const rows = rowsIn(body);
      expect(rows).toHaveLength(4);
      for (const row of rows) expect(row).not.toMatch(/assigned to|unassigned/);
      expect(body).not.toContain("Synthetic");
      expect(body).not.toContain("assigned to you");

      // Filtering by assignee would test membership, so a non-member cannot.
      for (const assignee of [["me"], ["none"], [me.email]]) {
        const refused = await call(outsider.id, "list", { of: "drift", memex: memexArg, assignee });
        expect(refused.isError).toBe(true);
        expect(text(refused)).toContain(`\`assignee\` is available to members of ${memexArg} only`);
      }
    } finally {
      await db.update(memexes).set({ visibility: "private" }).where(eq(memexes.id, memexId));
    }
  });

  it("refuses a person who is not a member, without saying whether they exist elsewhere", async () => {
    tagAc(acRef(26));
    const known = await call(me.id, "list", { of: "drift", memex: memexArg, assignee: [outsider.email] });
    const unknownEmail = `nobody-${unique()}@example.test`;
    const unknown = await call(me.id, "list", { of: "drift", memex: memexArg, assignee: [unknownEmail] });
    expect(known.isError).toBe(true);
    expect(unknown.isError).toBe(true);
    // The same refusal either way: membership is the only thing the caller learns.
    expect(text(known).replace(outsider.email, "<who>")).toBe(text(unknown).replace(unknownEmail, "<who>"));
    expect(text(known)).toContain(`No member of ${memexArg} matches '${outsider.email}'`);
  });
});
