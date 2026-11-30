// spec-664 t-1 / t-2 (dec-1, dec-2, dec-3) — Draft is a deliberate flag, not where a
// Spec starts. Against a real Postgres:
//   - creation: a new Spec starts in specify, unflagged, on every channel (ac-1, ac-7);
//   - the acts: markSpecDraft / markSpecReady set and clear the flag and its std-32
//     attribution through one mutate() each, never move the phase, and are silent
//     no-ops when the Spec already is what the call asks for (ac-2, ac-6);
//   - the phase vocabulary: a Spec can no longer be moved INTO draft, by the status
//     service or by the database (ac-7, ac-10);
//   - the MCP verbs spec(verb: "draft" | "ready") on the existing tool (ac-4, ac-8);
//   - dec-3: the flag gates nothing, and no other call changes it (ac-11);
//   - the migration (0216 + 0217): every Spec in the draft phase moves to specify,
//     unflagged; other documents keep 'draft'; the CHECK refuses a draft Spec (ac-5,
//     ac-10).
//
// Fixtures follow std-37: a fresh Memex per file, per-call unique Specs, bus
// subscriptions released in `finally`.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { resolveRetiredCall } from "@memex/shared";
import { db } from "../db/connection.js";
import { documents, memexes, namespaces, orgMemberships, orgs, users } from "../db/schema.js";
import { bus, type ChangeEvent } from "./bus.js";
import { createDocDraft, listDocs, updateDocStatus } from "./documents.js";
import { markSpecDraft, markSpecReady, type DraftCtx } from "./spec-draft.js";
import { pauseSpec, unpauseSpec } from "./spec-pause.js";
import { createTask } from "./tasks.js";
import { createMcpServer } from "../mcp/tools.js";
import { executeServerTool } from "../agent/tools.js";
import { NotFoundError, ValidationError } from "../types/errors.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-664/acs/ac-${n}`;

const created = { users: [] as string[], namespaces: [] as string[] };

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
interface RegisteredToolLike {
  handler: (args: Record<string, unknown>, extra: unknown) => Promise<ToolResult> | ToolResult;
}

/** Channel 'mcp', through the real createMcpServer registry (the seam wraps each handler). */
async function callMcp(userId: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const server = createMcpServer(userId);
  const registry = (server as unknown as { _registeredTools: Record<string, RegisteredToolLike> })._registeredTools;
  const tool = registry[name];
  if (!tool) throw new Error(`Tool not registered: ${name}`);
  return await tool.handler(args, {} as unknown);
}

/** A Memex in its own org namespace, with two members. Unique per call [std-37]. */
async function setupMemex(prefix: string) {
  const sub = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase().slice(0, 39);
  const [owner] = await db
    .insert(users)
    .values({ email: `d664-${sub}@example.com`, name: "Fixture Owner" } as typeof users.$inferInsert)
    .returning();
  const [member] = await db
    .insert(users)
    .values({ email: `d664-m-${sub}@example.com`, name: "Fixture Member" } as typeof users.$inferInsert)
    .returning();
  created.users.push(owner!.id, member!.id);
  const [ns] = await db.insert(namespaces).values({ slug: sub, kind: "org" } as typeof namespaces.$inferInsert).returning();
  created.namespaces.push(ns!.id);
  const [org] = await db.insert(orgs).values({ namespaceId: ns!.id, name: `D664 ${sub}` } as typeof orgs.$inferInsert).returning();
  await db.update(namespaces).set({ ownerOrgId: org!.id }).where(eq(namespaces.id, ns!.id));
  const [mx] = await db
    .insert(memexes)
    .values({ name: `D664 ${sub}`, slug: "main", namespaceId: ns!.id } as typeof memexes.$inferInsert)
    .returning();
  await db.insert(orgMemberships).values([
    { userId: owner!.id, orgId: org!.id, role: "administrator" },
    { userId: member!.id, orgId: org!.id, role: "member" },
  ] as Array<typeof orgMemberships.$inferInsert>);
  return { memexId: mx!.id, slug: ns!.slug, owner: owner!, member: member!, orgId: org!.id };
}

let fx: Awaited<ReturnType<typeof setupMemex>>;
let other: Awaited<ReturnType<typeof setupMemex>>;
let restCtx: DraftCtx;
let mcpCtx: DraftCtx;

beforeAll(async () => {
  fx = await setupMemex("d664");
  other = await setupMemex("d664b");
  restCtx = { actorUserId: fx.member.id, channel: "rest_ui" };
  mcpCtx = { actorUserId: fx.owner.id, channel: "mcp" };
});

afterAll(async () => {
  for (const id of created.namespaces) {
    await db.delete(memexes).where(eq(memexes.namespaceId, id)).catch(() => {});
    await db.delete(orgs).where(eq(orgs.namespaceId, id)).catch(() => {});
    await db.delete(namespaces).where(eq(namespaces.id, id)).catch(() => {});
  }
  for (const id of created.users) await db.delete(users).where(eq(users.id, id)).catch(() => {});
});

let n = 0;
async function newSpec(title = "Fixture") {
  n += 1;
  return createDocDraft(fx.memexId, `${title} ${n}`, "Overview body.", "spec", undefined, undefined, fx.owner.id, mcpCtx);
}

async function row(id: string) {
  const [r] = await db.select().from(documents).where(eq(documents.id, id));
  return r!;
}

async function capture<T>(memexId: string, fn: () => Promise<T>): Promise<{ out: T; events: ChangeEvent[] }> {
  const events: ChangeEvent[] = [];
  const off = bus.subscribe({ memexId }, (e) => events.push(e));
  try {
    return { out: await fn(), events };
  } finally {
    off();
  }
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (err: unknown) => err,
  );
}

const refOf = (handle: string) => `${fx.slug}/main/specs/${handle}`;

describe("spec-664 — a new Spec starts in specify, unflagged, on every channel (ac-1, ac-7)", () => {
  it("the service default: createDocDraft starts a Spec in specify with no draft flag", async () => {
    tagAc(AC(1));
    tagAc(AC(7));
    const doc = await newSpec("service default");
    const r = await row(doc.id);
    expect(r.status).toBe("specify");
    expect(r.draftAt).toBeNull();
    // Other document types are untouched: a free document still starts in 'draft'.
    const free = await createDocDraft(fx.memexId, "A free document", "Body.", "document", undefined, undefined, fx.owner.id, mcpCtx);
    expect((await row(free.id)).status).toBe("draft");
  });

  it("create_doc over MCP and through the in-app agent both land in specify", async () => {
    tagAc(AC(1));
    tagAc(AC(7));
    const viaMcp = await callMcp(fx.owner.id, "create_doc", {
      memex: `${fx.slug}/main`,
      title: "Created over MCP",
      purpose: "Overview body.",
    });
    expect(viaMcp.isError).toBeFalsy();
    const viaAgent = await executeServerTool(
      fx.memexId,
      "create_doc",
      { title: "Created by the in-app agent", purpose: "Overview body." },
      fx.owner.id,
    );
    expect(viaAgent).toBeTruthy();
    const rows = (await listDocs(fx.memexId, { docType: "spec" })).filter((d) =>
      ["Created over MCP", "Created by the in-app agent"].includes(d.title),
    );
    expect(rows).toHaveLength(2);
    for (const d of rows) {
      expect(d.status).toBe("specify");
      expect(d.draftAt ?? null).toBeNull();
    }
  });
});

describe("spec-664 — marking a Spec draft and ready (ac-2, ac-6)", () => {
  it("marks draft with who / when / how, emits one document event, and leaves the phase", async () => {
    tagAc(AC(2));
    tagAc(AC(6));
    const doc = await newSpec("mark draft");
    const { out, events } = await capture(fx.memexId, () => markSpecDraft(fx.memexId, doc.id, restCtx));
    expect(out.changed).toBe(true);
    const r = await row(doc.id);
    expect(r.status).toBe("specify");
    expect(r.draftAt).toBeInstanceOf(Date);
    expect(r.draftByUserId).toBe(fx.member.id);
    expect(r.draftByName).toBe("Fixture Member");
    expect(r.draftChannel).toBe("rest_ui");
    const mine = events.filter((e) => e.docId === doc.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ entity: "document", action: "updated", channel: "rest_ui" });
    expect(mine[0]!.narrative).toBe(`marked ${doc.handle} as draft`);
  });

  it("marks ready: clears the flag and its attribution together, phase unchanged", async () => {
    tagAc(AC(2));
    tagAc(AC(6));
    const doc = await newSpec("mark ready");
    await updateDocStatus(fx.memexId, doc.id, "build");
    await markSpecDraft(fx.memexId, doc.id, mcpCtx);
    const { out, events } = await capture(fx.memexId, () => markSpecReady(fx.memexId, doc.id, restCtx));
    expect(out.changed).toBe(true);
    const r = await row(doc.id);
    expect(r.status).toBe("build");
    expect([r.draftAt, r.draftByUserId, r.draftByName, r.draftChannel]).toEqual([null, null, null, null]);
    const mine = events.filter((e) => e.docId === doc.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.narrative).toBe(`marked ${doc.handle} as ready`);
  });

  it("draft on a draft, or ready on a ready Spec, writes nothing and emits nothing", async () => {
    tagAc(AC(6));
    const doc = await newSpec("no-op");
    const ready = await capture(fx.memexId, () => markSpecReady(fx.memexId, doc.id, restCtx));
    expect(ready.out.changed).toBe(false);
    expect(ready.events.filter((e) => e.docId === doc.id)).toHaveLength(0);

    await markSpecDraft(fx.memexId, doc.id, mcpCtx);
    const first = await row(doc.id);
    const again = await capture(fx.memexId, () => markSpecDraft(fx.memexId, doc.id, restCtx));
    expect(again.out.changed).toBe(false);
    expect(again.events.filter((e) => e.docId === doc.id)).toHaveLength(0);
    const after = await row(doc.id);
    // The first act's attribution stands: a repeat is not a second act.
    expect(after.draftAt?.getTime()).toBe(first.draftAt?.getTime());
    expect(after.draftChannel).toBe("mcp");
  });

  it("a Spec in any phase can be marked draft and stays in that phase", async () => {
    tagAc(AC(2));
    for (const phase of ["specify", "build", "verify", "done"] as const) {
      const doc = await newSpec(`phase ${phase}`);
      if (phase !== "specify") await updateDocStatus(fx.memexId, doc.id, phase);
      await markSpecDraft(fx.memexId, doc.id, restCtx);
      const r = await row(doc.id);
      expect(r.status, phase).toBe(phase);
      expect(r.draftAt, phase).not.toBeNull();
    }
  });

  it("refuses a non-Spec, an archived Spec (for draft), and a Spec of another Memex [std-7]", async () => {
    tagAc(AC(6));
    const free = await createDocDraft(fx.memexId, "Not a Spec", "Body.", "document", undefined, undefined, fx.owner.id, mcpCtx);
    expect(await rejection(markSpecDraft(fx.memexId, free.id, restCtx))).toBeInstanceOf(ValidationError);

    const archived = await newSpec("archived");
    await db.update(documents).set({ archivedAt: new Date() }).where(eq(documents.id, archived.id));
    expect(await rejection(markSpecDraft(fx.memexId, archived.id, restCtx))).toBeInstanceOf(ValidationError);

    const doc = await newSpec("cross-memex");
    expect(await rejection(markSpecDraft(other.memexId, doc.id, restCtx))).toBeInstanceOf(NotFoundError);
    expect((await row(doc.id)).draftAt).toBeNull();
  });

  it("listDocs projects the flag and who set it, so the list and board need no second call", async () => {
    tagAc(AC(3));
    const doc = await newSpec("listed");
    await markSpecDraft(fx.memexId, doc.id, restCtx);
    const listed = (await listDocs(fx.memexId, { docType: "spec" })).find((d) => d.id === doc.id)!;
    expect(listed.draftAt).toBeInstanceOf(Date);
    expect(listed.draftByName).toBe("Fixture Member");
    expect(listed.status).toBe("specify");
  });
});

describe("spec-664 — draft is not a phase any more (ac-7, ac-10)", () => {
  it("the status service refuses a move into draft, naming the draft verb", async () => {
    tagAc(AC(7));
    const doc = await newSpec("no draft phase");
    const err = await rejection(updateDocStatus(fx.memexId, doc.id, "draft"));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toContain('spec({ verb: "draft", ref })');
    expect((await row(doc.id)).status).toBe("specify");
  });

  it("the database refuses a Spec in the draft phase from any path (documents_spec_not_draft)", async () => {
    tagAc(AC(10));
    const doc = await newSpec("check");
    const err = await rejection(db.update(documents).set({ status: "draft" }).where(eq(documents.id, doc.id)));
    expect(String((err as Error)?.message ?? err) + String((err as { cause?: unknown })?.cause ?? "")).toMatch(
      /documents_spec_not_draft/,
    );
  });

  it("the database refuses a half-set flag (documents_draft_attribution_together)", async () => {
    tagAc(AC(6));
    const doc = await newSpec("half set");
    const err = await rejection(db.update(documents).set({ draftAt: new Date() }).where(eq(documents.id, doc.id)));
    expect(err).not.toBeNull();
    expect((await row(doc.id)).draftAt).toBeNull();
  });
});

describe("spec-664 — the MCP verbs on the existing spec tool (ac-4, ac-8)", () => {
  it('spec(verb: "draft") then spec(verb: "ready") set and clear the flag; the phase stays', async () => {
    tagAc(AC(4));
    tagAc(AC(8));
    const doc = await newSpec("mcp verbs");
    await updateDocStatus(fx.memexId, doc.id, "build");
    const drafted = await callMcp(fx.owner.id, "spec", { verb: "draft", ref: refOf(doc.handle) });
    expect(drafted.isError).toBeFalsy();
    expect(drafted.content[0]!.text).toContain("marked as draft");
    let r = await row(doc.id);
    expect(r.draftAt).not.toBeNull();
    expect(r.draftChannel).toBe("mcp");
    expect(r.status).toBe("build");

    const again = await callMcp(fx.owner.id, "spec", { verb: "draft", ref: refOf(doc.handle) });
    expect(again.content[0]!.text).toContain("already marked as draft");

    const readied = await callMcp(fx.owner.id, "spec", { verb: "ready", ref: refOf(doc.handle) });
    expect(readied.isError).toBeFalsy();
    expect(readied.content[0]!.text).toContain("marked as ready");
    r = await row(doc.id);
    expect(r.draftAt).toBeNull();
    expect(r.status).toBe("build");
  });

  it("the verbs take only a ref; spec(verb: update, status: draft) is refused on a Spec", async () => {
    tagAc(AC(8));
    tagAc(AC(7));
    const doc = await newSpec("mcp refusals");
    const extra = await callMcp(fx.owner.id, "spec", { verb: "draft", ref: refOf(doc.handle), reason: "why" });
    expect(extra.isError).toBe(true);
    const asStatus = await callMcp(fx.owner.id, "spec", { verb: "update", ref: refOf(doc.handle), status: "draft" });
    expect(asStatus.isError).toBe(true);
    expect(asStatus.content[0]!.text).toContain("not a phase of a Spec");
    expect((await row(doc.id)).draftAt).toBeNull();
  });

  it("the retired publish_spec alias now marks the Spec ready", async () => {
    tagAc(AC(8));
    const doc = await newSpec("publish alias");
    await markSpecDraft(fx.memexId, doc.id, mcpCtx);
    const resolved = resolveRetiredCall("publish_spec", { ref: refOf(doc.handle) });
    if (resolved?.kind !== "dispatch") throw new Error("publish_spec does not dispatch");
    expect(resolved.tool).toBe("spec");
    expect(resolved.arguments).toMatchObject({ verb: "ready" });
    const res = await callMcp(fx.owner.id, resolved.tool, resolved.arguments);
    expect(res.isError).toBeFalsy();
    const r = await row(doc.id);
    expect(r.draftAt).toBeNull();
    expect(r.status).toBe("specify");
  });
});

describe("spec-664 dec-3 — the flag gates nothing and nothing else changes it (ac-11)", () => {
  it("a draft Spec takes phase moves and build work exactly as an unflagged one, and keeps its flag", async () => {
    tagAc(AC(11));
    const doc = await newSpec("gates nothing");
    await markSpecDraft(fx.memexId, doc.id, restCtx);
    const ref = refOf(doc.handle);

    const moved = await callMcp(fx.owner.id, "spec", { verb: "update", ref, status: "build" });
    expect(moved.isError).toBeFalsy();
    const task = await callMcp(fx.owner.id, "task", {
      verb: "create",
      ref,
      title: "Build it",
      description: "The work.",
      facetBallot: { verdict: {}, none: true },
    });
    expect(task.content[0]!.text).not.toContain("draft");
    await callMcp(fx.owner.id, "decision", { verb: "create", ref, title: "A fork" });
    await callMcp(fx.owner.id, "spec", { verb: "update", ref, title: "Gates nothing, renamed", tags: ["area::draft-flag"] });
    await pauseSpec(fx.memexId, doc.id, "Waiting", restCtx);
    await unpauseSpec(fx.memexId, doc.id, "Done waiting", restCtx);
    await createTask(fx.memexId, doc.id, "Seeded", "No ctx.");

    const r = await row(doc.id);
    expect(r.status).toBe("build");
    expect(r.draftAt).not.toBeNull();
    expect(r.draftChannel).toBe("rest_ui");
  });
});

// ── The migration (0216 + 0217) ─────────────────────────────────────────────────

const __dirname = dirname(fileURLToPath(import.meta.url));
const DRIZZLE_DIR = resolve(__dirname, "../../drizzle");
const stripOuterTransaction = (s: string) => s.replace(/^\s*BEGIN\s*;/im, "").replace(/COMMIT\s*;\s*$/im, "");
const UP = readFileSync(resolve(DRIZZLE_DIR, "0216_spec664_draft_flag.sql"), "utf8");
const VALIDATE = readFileSync(resolve(DRIZZLE_DIR, "0217_spec664_draft_flag_validate.sql"), "utf8");
const DOWN = stripOuterTransaction(readFileSync(resolve(DRIZZLE_DIR, "reverts/0216_spec664_draft_flag.revert.sql"), "utf8"));

type Row = Record<string, unknown>;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Rebuild the pre-0216 shape inside a rolled-back transaction, seed it, then run `body`. */
async function withPreMigration(body: (tx: Tx, ids: { memexId: string; orgId: string }) => Promise<void>): Promise<void> {
  await db
    .transaction(async (tx) => {
      await tx.execute(sql.raw(DOWN));
      const memexId = fx.memexId;
      await body(tx, { memexId, orgId: fx.orgId });
      tx.rollback();
    })
    .catch((e) => {
      if (!(e instanceof Error && e.message.includes("Rollback"))) throw e;
    });
}

describe("spec-664 — the migration moves every draft-phase Spec to specify, unflagged (ac-5, ac-10)", () => {
  it("moves draft-phase Specs to specify, leaves other documents and phases alone, then refuses a draft Spec", async () => {
    tagAc(AC(5));
    tagAc(AC(10));
    await withPreMigration(async (tx, { memexId, orgId }) => {
      const insert = async (handle: string, docType: string, status: string) =>
        ((await tx.execute(
          sql`insert into documents (memex_id, handle, title, doc_type, status)
              values (${memexId}, ${handle}, ${handle}, ${docType}, ${status}) returning id`,
        )) as unknown as Row[])[0]!.id as string;
      const draftSpec = await insert("spec-9001", "spec", "draft");
      const buildSpec = await insert("spec-9002", "spec", "build");
      const freeDoc = await insert("doc-9001", "document", "draft");
      await tx.execute(
        sql`insert into org_scaffold_additions (org_id, target_phase, text, rationale, author_id)
            values (${orgId}, 'draft', 'draft-phase block', 'why', ${fx.owner.id})`,
      );

      await tx.execute(sql.raw(UP));
      await tx.execute(sql.raw(VALIDATE));

      const statusOf = async (id: string) =>
        ((await tx.execute(sql`select status, draft_at from documents where id = ${id}`)) as unknown as Row[])[0]!;
      expect(await statusOf(draftSpec)).toEqual({ status: "specify", draft_at: null });
      expect(await statusOf(buildSpec)).toEqual({ status: "build", draft_at: null });
      expect(await statusOf(freeDoc)).toEqual({ status: "draft", draft_at: null });

      const left = (await tx.execute(
        sql`select count(*)::int as n from documents where doc_type = 'spec' and status = 'draft'`,
      )) as unknown as Row[];
      expect(left[0]!.n).toBe(0);
      const additions = (await tx.execute(
        sql`select target_phase from org_scaffold_additions where org_id = ${orgId}`,
      )) as unknown as Row[];
      expect(additions.map((a) => a.target_phase)).toEqual(["specify"]);

      // The CHECK refuses a Spec written into the draft phase again (savepoint-isolated).
      let refused = false;
      await tx
        .transaction(async (sp) => {
          await sp.execute(sql`update documents set status = 'draft' where id = ${buildSpec}`);
        })
        .catch(() => {
          refused = true;
        });
      expect(refused).toBe(true);

      // Every new constraint is validated (convalidated = true).
      const cons = (await tx.execute(sql`
        select conname, convalidated from pg_constraint
         where conname in ('documents_spec_not_draft', 'documents_draft_channel_valid',
                           'documents_draft_attribution_together', 'org_scaffold_additions_target_phase_valid')
         order by conname`)) as unknown as Row[];
      expect(cons).toHaveLength(4);
      for (const c of cons) expect(c.convalidated, String(c.conname)).toBe(true);
    });
  });
});
