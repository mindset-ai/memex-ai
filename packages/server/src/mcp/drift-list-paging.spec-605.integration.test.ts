// spec-605 — list(of: 'drift') pages through the whole inbox without losing a row.
//
//   ac-10  a page the response budget cuts short resumes after the last row SHOWN, so
//          following every continuation reads every item exactly once; an unreadable
//          cursor is refused; the continuation keeps the caller's `limit`
//   ac-12  `doc` narrows by a handle or by that document's canonical ref, and a ref to
//          another Memex is refused rather than answered with an empty inbox
//
// Every call goes through the registered MCP tool.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, orgMemberships } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { createStandard, flagDrift } from "../services/standards.js";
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
const refsIn = (body: string) =>
  [...body.matchAll(/^- \[[a-z_]+\] ref: (\S+\/comments\/c-\d+)/gm)].map((m) => m[1]);
const cursorIn = (body: string) => /cursor: '([A-Za-z0-9_-]+)'/.exec(body)?.[1] ?? null;

/** Enough rows, each long enough, that one page of 200 cannot fit in one response. */
const ITEMS = 130;
const LONG = "The exporter still writes one file per invoice although the rule asks for one per batch. ".repeat(6);

const createdDocIds: string[] = [];
let memexArg: string;
let userId: string;
let busyHandle: string;
let quietHandle: string;

beforeAll(async () => {
  const memexId = await makeTestMemex("drift-605-paging");
  const orgId = await getOrgIdForMemex(memexId);
  if (!orgId) throw new Error("fixture memex has no org");
  const user = await upsertUserByEmail(`drift-605-paging-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`);
  await db.insert(orgMemberships).values({ userId: user.id, orgId, role: "member" });
  userId = user.id;
  const slugs = await memexSlugsById(memexId);
  memexArg = `${slugs!.namespace}/${slugs!.memex}`;

  const busy = await createStandard(memexId, { title: "Busy", sections: [{ sectionType: "do", content: "Do X." }] });
  const quiet = await createStandard(memexId, { title: "Quiet", sections: [{ sectionType: "do", content: "Do Y." }] });
  createdDocIds.push(busy.id, quiet.id);
  busyHandle = busy.handle!;
  quietHandle = quiet.handle!;
  for (let i = 0; i < ITEMS; i++) await flagDrift(memexId, busy.sections[0].id, `${i}: ${LONG}`);
  await flagDrift(memexId, quiet.sections[0].id, "the quiet one");
}, 120_000);

afterAll(async () => {
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
});

describe("list({ of: 'drift' }) paging (spec-605)", () => {
  it("a page the response budget cuts short resumes after the last row shown, so every item is read once", async () => {
    tagAc(acRef(10));
    const seen: string[] = [];
    let cursor: string | null = null;
    let truncated = 0;
    for (let call_ = 0; call_ < 20; call_++) {
      const body = text(await call(userId, "list", { of: "drift", memex: memexArg, limit: 200, ...(cursor ? { cursor } : {}) }));
      if (body.includes("did not fit in one response")) truncated += 1;
      seen.push(...refsIn(body));
      cursor = cursorIn(body);
      if (!cursor) break;
    }
    // The case under test happened: at least one response was cut short.
    expect(truncated).toBeGreaterThan(0);
    expect(seen).toHaveLength(ITEMS + 1);
    expect(new Set(seen).size).toBe(ITEMS + 1);
  });

  it("refuses a cursor it cannot read instead of starting again from the newest item", async () => {
    tagAc(acRef(10));
    const r = await call(userId, "list", { of: "drift", memex: memexArg, cursor: "cut-sho" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("cursor could not be read");
    expect(refsIn(text(r))).toStrictEqual([]);
  });

  it("the continuation keeps the caller's limit", async () => {
    tagAc(acRef(10));
    const body = text(await call(userId, "list", { of: "drift", memex: memexArg, limit: 5 }));
    expect(refsIn(body)).toHaveLength(5);
    expect(body).toMatch(/More: list\(\{ of: 'drift', memex: '[^']+', limit: 5, cursor: '[A-Za-z0-9_-]+' \}\)/);
  });

  it("narrows by a document's canonical ref as by its handle, and refuses a ref to another Memex", async () => {
    tagAc(acRef(12));
    const byHandle = text(await call(userId, "list", { of: "drift", memex: memexArg, doc: quietHandle }));
    const byRef = text(await call(userId, "list", { of: "drift", memex: memexArg, doc: `${memexArg}/standards/${quietHandle}` }));
    expect(refsIn(byHandle)).toHaveLength(1);
    expect(refsIn(byRef)).toStrictEqual(refsIn(byHandle));

    const elsewhere = await call(userId, "list", { of: "drift", memex: memexArg, doc: `other-ns/other-mx/standards/${busyHandle}` });
    expect(elsewhere.isError).toBe(true);
    expect(text(elsewhere)).toContain("names a document in another Memex");
  });
});
