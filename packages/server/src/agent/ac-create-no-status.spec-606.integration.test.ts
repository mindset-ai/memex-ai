// spec-606 dec-1 (option A): `ac({ verb: 'create' })` no longer takes `status`.
// `proposed` was the spike's queue for an exceptional per-criterion flag, but no
// path ever admitted a proposed criterion without certifying it — agents created
// them in bulk and the criteria sat outside coverage forever. Now a criterion is
// always created active, and a `status` argument is REFUSED (never dropped in
// silence) with a message that names a flag path which exists [per std-34].
//
// Both surfaces are driven through their real argument parsing — the in-app
// agent via executeServerTool, MCP via POST /mcp — because the refusal depends
// on an argument the schema no longer declares still reaching the handler.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { randomBytes, createHash } from "node:crypto";
import { tagAc } from "@memex-ai-ac/vitest";
import { toolManifest } from "@memex/shared";
import { app } from "../app.js";
import { db } from "../db/connection.js";
import { acs, documents, mcpTokens, memexes, namespaces, users } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { upsertUserByEmail } from "../services/users.js";
import { createDocDraft } from "../services/documents.js";
import { executeServerTool } from "./tools.js";
import { toolSpecs } from "./tool-specs.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-606/acs/ac-${n}`;

/** What every refusal must say: the rule, and a flag path that exists — never a UI step. */
function expectFlagPathRefusal(message: string) {
  expect(message).toMatch(/does not take `status`/);
  expect(message).toMatch(/always created active/);
  expect(message).toMatch(/type: 'question'/);
  expect(message).not.toMatch(/web app|in the UI|approve/i);
}

const created = { docs: [] as string[], tokens: [] as string[], users: [] as string[], namespaces: [] as string[] };

afterAll(async () => {
  if (created.docs.length) {
    await db.delete(acs).where(inArray(acs.briefId, created.docs)).catch(() => {});
    await db.delete(documents).where(inArray(documents.id, created.docs)).catch(() => {});
  }
  for (const id of created.tokens) await db.delete(mcpTokens).where(eq(mcpTokens.id, id)).catch(() => {});
  if (created.namespaces.length)
    await db.delete(namespaces).where(inArray(namespaces.id, created.namespaces)).catch(() => {});
  for (const id of created.users) await db.delete(users).where(eq(users.id, id)).catch(() => {});
});

async function acCount(briefId: string): Promise<number> {
  return (await db.select({ id: acs.id }).from(acs).where(eq(acs.briefId, briefId))).length;
}

describe("in-app agent: ac create", () => {
  let memexId: string;
  let devUserId: string;
  let specRef: string;
  let briefId: string;

  beforeAll(async () => {
    const made = await makeTestMemexWithDevAdmin("s606inapp");
    memexId = made.memexId;
    devUserId = (await upsertUserByEmail("dev@memex.ai")).id;
    const doc = await createDocDraft(memexId, "Proposed refusal probe", "Probe.", "spec");
    created.docs.push(doc.id);
    briefId = doc.id;
    const mx = await db.query.memexes.findFirst({ where: eq(memexes.id, memexId) });
    const ns = await db.query.namespaces.findFirst({ where: eq(namespaces.id, mx!.namespaceId) });
    specRef = `${ns!.slug}/${mx!.slug}/specs/${doc.handle}`;
  });

  const create = (extra: Record<string, unknown>) =>
    executeServerTool(
      memexId,
      "ac",
      { verb: "create", ref: specRef, kind: "scope", statement: "The probe holds.", ...extra },
      devUserId,
    );

  it.each(["proposed", "active"])("refuses status '%s' before any write, naming the flag path", async (status) => {
    tagAc(AC(5));
    tagAc(AC(1));
    const before = await acCount(briefId);
    const err = await create({ status }).then(
      () => null,
      (e: Error) => e,
    );
    expect(err, "the call must be refused").not.toBeNull();
    expectFlagPathRefusal(err!.message);
    expect(await acCount(briefId)).toBe(before);
  });

  it("keeps the status reason to the status refusal: decision_ref is refused on its own terms", async () => {
    tagAc(AC(5));
    const err = await create({ decision_ref: `${specRef}/decisions/dec-1` }).then(
      () => null,
      (e: Error) => e,
    );
    expect(err!.message).toMatch(/does not take `decision_ref`\.$/);
    expect(err!.message).not.toMatch(/always created active/);
  });

  it("creates the criterion active when no status is passed", async () => {
    tagAc(AC(7));
    await create({});
    const rows = await db
      .select({ status: acs.status })
      .from(acs)
      .where(and(eq(acs.briefId, briefId), eq(acs.statement, "The probe holds.")));
    expect(rows.map((r) => r.status)).toEqual(["active"]);
  });
});

describe("MCP: ac create over POST /mcp", () => {
  let token: string;
  let memex: string;
  let memexId: string;

  async function call(name: string, args: Record<string, unknown>) {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    const data = text.split("\n").find((line) => line.startsWith("data: "));
    const body = JSON.parse(data ? data.slice(6) : text) as {
      result?: { isError?: boolean; content?: Array<{ text: string }> };
    };
    return { isError: !!body.result?.isError, text: body.result?.content?.[0]?.text ?? "" };
  }

  beforeAll(async () => {
    const sub = `s606-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
    const [u] = await db.insert(users).values({ email: `${sub}@memex.ai` } as never).returning();
    created.users.push(u.id);
    const [ns] = await db
      .insert(namespaces)
      .values({ slug: sub, kind: "user", ownerUserId: u.id } as never)
      .returning();
    created.namespaces.push(ns.id);
    const [mx] = await db
      .insert(memexes)
      .values({ name: "Personal", slug: "personal", namespaceId: ns.id } as never)
      .returning();
    memexId = mx.id;
    token = `mxt_${randomBytes(24).toString("hex")}`;
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const [tok] = await db
      .insert(mcpTokens)
      .values({ userId: u.id, label: "spec-606", tokenHash, prefix: token.slice(0, 12) } as never)
      .returning();
    created.tokens.push(tok.id);
    memex = `${sub}/personal`;
  });

  it("refuses status 'proposed' with the flag-path message and writes nothing", async () => {
    tagAc(AC(5));
    tagAc(AC(1));
    const doc = await call("create_doc", { memex, title: "MCP refusal probe", purpose: "Probe." });
    expect(doc.isError, doc.text).toBe(false);
    const spec = doc.text.match(new RegExp(`${memex}/specs/spec-\\d+`))![0];
    // A handle is unique per Memex only — every test Memex has its own spec-1.
    const row = await db.query.documents.findFirst({
      where: and(eq(documents.memexId, memexId), eq(documents.handle, spec.split("/").pop()!)),
      columns: { id: true },
    });
    created.docs.push(row!.id);

    const refused = await call("ac", {
      verb: "create",
      ref: spec,
      kind: "scope",
      statement: "The probe holds.",
      status: "proposed",
    });
    expect(refused.isError, refused.text).toBe(true);
    expectFlagPathRefusal(refused.text);
    expect(await acCount(row!.id)).toBe(0);

    const ok = await call("ac", { verb: "create", ref: spec, kind: "scope", statement: "The probe holds." });
    expect(ok.isError, ok.text).toBe(false);
    tagAc(AC(7));
    const rows = await db.select({ status: acs.status }).from(acs).where(eq(acs.briefId, row!.id));
    expect(rows.map((r) => r.status)).toEqual(["active"]);
  });
});

describe("the ac tool contract no longer offers status", () => {
  it("is absent from the schema, the description and the shared manifest", () => {
    tagAc(AC(6));
    tagAc(AC(1));
    const spec = toolSpecs.find((s) => s.name === "ac")!;
    expect(Object.keys(spec.schema)).not.toContain("status");
    expect(spec.description).not.toMatch(/'proposed'/);
    const entry = toolManifest.find((e) => e.name === "ac")!;
    expect(entry.args).not.toMatch(/\bstatus\b/);
  });
});
