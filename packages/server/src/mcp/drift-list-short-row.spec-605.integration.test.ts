// spec-605 ac-10 — a row too large for a response on its own never stalls or skips.
//
// The response budget is shrunk for this file so that no row fits whole. Each call must
// still show one row (in its short form, naming the ref to read it with), and following
// the continuations must read every item exactly once. Without that, a page whose first
// row does not fit shows nothing and hands out a cursor past every row it dropped.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.mock("./response-budget.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./response-budget.js")>();
  return {
    ...actual,
    boundRenderedList: (entries: string[], opts: { budgetChars?: number; reservedChars?: number } = {}) =>
      actual.boundRenderedList(entries, { ...opts, budgetChars: 900 }),
  };
});

import { db } from "../db/connection.js";
import { documents, orgMemberships } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { createStandard, flagDrift } from "../services/standards.js";
import { getOrgIdForMemex } from "../services/memexes.js";
import { upsertUserByEmail } from "../services/users.js";
import { makeTestMemex } from "../services/test-helpers.js";

const AC_10 = "mindset-prod/memex-building-itself/specs/spec-605/acs/ac-10";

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
const refsIn = (body: string) =>
  [...body.matchAll(/^- \[[a-z_]+\] ref: (\S+\/comments\/c-\d+)/gm)].map((m) => m[1]);
const cursorIn = (body: string) => /cursor: '([A-Za-z0-9_-]+)'/.exec(body)?.[1] ?? null;

const ITEMS = 3;
const createdDocIds: string[] = [];
let memexArg: string;
let userId: string;

beforeAll(async () => {
  const memexId = await makeTestMemex("drift-605-shortrow");
  const orgId = await getOrgIdForMemex(memexId);
  if (!orgId) throw new Error("fixture memex has no org");
  const user = await upsertUserByEmail(`drift-605-shortrow-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`);
  await db.insert(orgMemberships).values({ userId: user.id, orgId, role: "member" });
  userId = user.id;
  const slugs = await memexSlugsById(memexId);
  memexArg = `${slugs!.namespace}/${slugs!.memex}`;
  const std = await createStandard(memexId, { title: "Rules", sections: [{ sectionType: "do", content: "Do X." }] });
  createdDocIds.push(std.id);
  for (let i = 0; i < ITEMS; i++) await flagDrift(memexId, std.sections[0].id, `${i}: ${"a long observation ".repeat(30)}`);
});

afterAll(async () => {
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
});

describe("list({ of: 'drift' }) with rows larger than a response (spec-605 ac-10)", () => {
  it("shows one row per call in its short form and reads every item exactly once", async () => {
    tagAc(AC_10);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < ITEMS + 2; i++) {
      const body = text(await call(userId, "list", { of: "drift", memex: memexArg, ...(cursor ? { cursor } : {}) }));
      const refs = refsIn(body);
      expect(refs, body).toHaveLength(1);
      expect(body).toContain(`too long to show here: read it with get({ ref: '${refs[0]}' })`);
      seen.push(...refs);
      cursor = cursorIn(body);
      if (!cursor) break;
    }
    expect(seen).toHaveLength(ITEMS);
    expect(new Set(seen).size).toBe(ITEMS);
  });
});
