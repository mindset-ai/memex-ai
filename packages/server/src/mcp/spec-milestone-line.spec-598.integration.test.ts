// spec-598 t-6 (dec-3; ac-13) — a Spec's orientation reads name the live milestone it is
// in, driven through createMcpServer's registered handlers (the production choke point
// and seat):
//   - a tagged Spec's get_doc (terse and verbose), assess_spec and list(of: 'acs') carry
//     the line after the footer delimiter, with the milestone's canonical ref and stage;
//   - an untagged Spec, a Spec whose milestone is archived, and a Spec in a Memex with
//     Milestones off carry none;
//   - the lookup is ONE statement on a tagged Spec's orientation read, none for an
//     untagged Spec, none on a mutation [per std-39];
//   - EXPLAIN of that statement rides document_tags_memex_document_idx and
//     milestones_tag_id_unique, with no sequential scan.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { milestoneStageLabel, renderSpecInMilestoneLine } from "@memex/shared";
import { db, sqlClient } from "../db/connection.js";
import { memexes } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { FOOTER_DELIMITER } from "./footer-delimiter.js";
import type { RequestCtx } from "../services/mutate.js";
import { archiveMilestone, createMilestone, startMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC13 = "mindset-prod/memex-building-itself/specs/spec-598/acs/ac-13";
// The scope AC: an agent reading a Spec in a milestone is told which and its stage.
const AC27 = "mindset-prod/memex-building-itself/specs/spec-598/acs/ac-27";
const LINE_START = "This Spec is in milestone";

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

async function call(userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  const registry = (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
  return registry[tool].handler(args, {} as unknown);
}

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");
function footerOf(r: ToolResult): string {
  expect(r.isError, text(r)).toBeFalsy();
  return text(r).split(FOOTER_DELIMITER)[1] ?? "";
}

let on: MilestoneFixtureMemex;
let off: MilestoneFixtureMemex;
let onMemex: string;
let offMemex: string;
let seq = 0;

const ctxOf = (fx: MilestoneFixtureMemex): RequestCtx => ({ actorUserId: fx.actor.id, channel: "rest_ui" });
const refOf = (memex: string, s: FixtureSpec) => `${memex}/specs/${s.handle}`;

/** A milestone in `fx` (started when asked) and a Spec carrying its tag. */
async function taggedSpec(fx: MilestoneFixtureMemex, opts: { started?: boolean } = {}) {
  seq += 1;
  const spec = await seedSpec(fx.memexId);
  const ms = await createMilestone(ctxOf(fx), fx.memexId, {
    title: `Line ${seq}`,
    ownerUserId: fx.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `s598l-${seq}` },
  });
  await linkTag(fx.memexId, ms.tag.id, [spec.id]);
  if (opts.started) await startMilestone(ctxOf(fx), fx.memexId, ms.handle);
  return { spec, ms };
}

/** The three orientation reads, terse get_doc and verbose get_doc. */
const orientReads = (ref: string): Array<[string, Record<string, unknown>]> => [
  ["get_doc", { ref }],
  ["get_doc", { ref, verbose: true }],
  ["assess_spec", { ref, mode: "phase", target: "verify" }],
  ["list", { of: "acs", ref }],
];

beforeAll(async () => {
  on = await seedMilestoneMemex("s598lon");
  off = await seedMilestoneMemex("s598loff");
  const a = (await memexSlugsById(on.memexId))!;
  const b = (await memexSlugsById(off.memexId))!;
  onMemex = `${a.namespace}/${a.memex}`;
  offMemex = `${b.namespace}/${b.memex}`;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("a tagged Spec's orientation reads name its milestone (ac-13)", () => {
  it("get_doc (terse and verbose), assess_spec and list(of: 'acs') carry the line with the ref and stage", async () => {
    tagAc(AC13);
    tagAc(AC27);
    const { spec, ms } = await taggedSpec(on, { started: true });
    const line = renderSpecInMilestoneLine(ms.handle, milestoneStageLabel("in_progress"), `${onMemex}/milestones/${ms.handle}`);
    for (const [tool, args] of orientReads(refOf(onMemex, spec))) {
      expect(footerOf(await call(on.actor.id, tool, args)), `${tool} ${JSON.stringify(args)}`).toContain(line);
    }
  });

  it("a mutation carries no line", async () => {
    tagAc(AC13);
    const { spec } = await taggedSpec(on);
    const r = await call(on.actor.id, "spec", { verb: "update", ref: refOf(onMemex, spec), title: "Renamed" });
    expect(footerOf(r)).not.toContain(LINE_START);
  });
});

describe("no line where the Spec is in no live milestone (ac-13)", () => {
  it("an untagged Spec", async () => {
    tagAc(AC13);
    const spec = await seedSpec(on.memexId);
    for (const [tool, args] of orientReads(refOf(onMemex, spec))) {
      expect(footerOf(await call(on.actor.id, tool, args))).not.toContain(LINE_START);
    }
  });

  it("a Spec whose milestone is archived", async () => {
    tagAc(AC13);
    const { spec, ms } = await taggedSpec(on);
    await archiveMilestone(ctxOf(on), on.memexId, ms.handle, "Archived in a test");
    for (const [tool, args] of orientReads(refOf(onMemex, spec))) {
      expect(footerOf(await call(on.actor.id, tool, args))).not.toContain(LINE_START);
    }
  });

  it("a Spec in a Memex with Milestones off", async () => {
    tagAc(AC13);
    const { spec } = await taggedSpec(off);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    try {
      for (const [tool, args] of orientReads(refOf(offMemex, spec))) {
        expect(footerOf(await call(off.actor.id, tool, args))).not.toContain(LINE_START);
      }
    } finally {
      await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, off.memexId));
    }
  });
});

// ── The lookup's cost [per std-39] ───────────────────────────────────────────

interface Captured {
  query: string;
  params: unknown[];
}

// The capture recipe of burnup.spec-592 / phase-history.spec-592: every statement leaves
// postgres-js as sqlClient.unsafe or inside sqlClient.begin; the RLS seam's set_config and
// a transaction's own begin are plumbing.
async function capture<T>(fn: () => Promise<T>): Promise<{ result: T; statements: Captured[] }> {
  const statements: Captured[] = [];
  const plumbing = /^\s*(SELECT set_config\(|begin\b)/i;
  const record = (args: unknown[]) => {
    if (!plumbing.test(String(args[0]))) statements.push({ query: String(args[0]), params: (args[1] as unknown[]) ?? [] });
  };
  type Unsafe = (...args: unknown[]) => unknown;
  type Tx = postgres.TransactionSql;
  const originalBegin = sqlClient.begin.bind(sqlClient) as unknown as (cb: (tx: Tx) => unknown) => Promise<unknown>;
  const originalUnsafe = sqlClient.unsafe.bind(sqlClient) as Unsafe;
  const begin = vi.spyOn(sqlClient, "begin").mockImplementation(((cb: (tx: Tx) => unknown) =>
    originalBegin(async (tx) => {
      const txUnsafe = tx.unsafe.bind(tx) as Unsafe;
      tx.unsafe = ((...args: unknown[]) => {
        record(args);
        return txUnsafe(...args);
      }) as never;
      return cb(tx);
    })) as never);
  const unsafe = vi.spyOn(sqlClient, "unsafe").mockImplementation(((...args: unknown[]) => {
    record(args);
    return originalUnsafe(...args);
  }) as never);
  try {
    return { result: await fn(), statements };
  } finally {
    // std-37 cl-5: restore what the test replaced.
    begin.mockRestore();
    unsafe.mockRestore();
  }
}

/** The binding lookup: document_tags joined to milestones (bindingsOfSpecWhenEnabled). */
const lookups = (statements: Captured[]) =>
  statements.filter((s) => /from "document_tags" inner join "milestones"/i.test(s.query));

/** The one index each table's scans must use; any other index of that table is a competitor. */
const TARGETS: ReadonlyArray<{ prefix: string; target: string }> = [
  { prefix: "document_tags_", target: "document_tags_memex_document_idx" },
  { prefix: "milestones_", target: "milestones_tag_id_unique" },
];
const competitor = (name: string) => TARGETS.some((t) => name.startsWith(t.prefix) && name !== t.target);

/**
 * EXPLAIN a captured statement with its own parameters, in a transaction that rolls back,
 * with enable_seqscan off (on near-empty test tables the planner's choice between equally
 * cheap paths is noise). A competing document_tags or milestones index the planner reaches
 * for is dropped, inside that transaction, until it must use the target or fall back to a
 * scan (burnup.spec-592's helper). The DDL never commits.
 */
async function explain(stmt: Captured): Promise<string> {
  let plan = "";
  await sqlClient
    .begin(async (tx) => {
      await tx.unsafe("SET LOCAL enable_seqscan = off");
      for (let i = 0; i < 8; i++) {
        const rows = (await tx.unsafe(`EXPLAIN ${stmt.query}`, stmt.params as never[])) as unknown as Array<
          Record<string, string>
        >;
        plan = rows.map((r) => Object.values(r)[0]).join("\n");
        const other = [...plan.matchAll(/Index (?:Only )?Scan using (\S+)|Bitmap Index Scan on (\S+)/g)]
          .map((m) => (m[1] ?? m[2])!)
          .find(competitor);
        if (!other) break;
        const [owner] = (await tx.unsafe(
          `SELECT conname, conrelid::regclass::text AS tbl FROM pg_constraint WHERE conindid = $1::regclass`,
          [other],
        )) as unknown as Array<{ conname: string; tbl: string }>;
        await tx.unsafe(owner ? `ALTER TABLE ${owner.tbl} DROP CONSTRAINT "${owner.conname}" CASCADE` : `DROP INDEX "${other}"`);
      }
      throw new Error("rollback");
    })
    .catch((err: Error) => {
      if (err.message !== "rollback") throw err;
    });
  return plan;
}

describe("the lookup's cost (ac-13, std-39)", () => {
  it("no statement for an untagged Spec, one for a tagged Spec's read, none on a mutation", async () => {
    tagAc(AC13);
    const plain = await seedSpec(on.memexId);
    const untagged = await capture(() => call(on.actor.id, "get_doc", { ref: refOf(onMemex, plain) }));
    expect(lookups(untagged.statements)).toHaveLength(0);

    const { spec } = await taggedSpec(on);
    for (const [tool, args] of orientReads(refOf(onMemex, spec))) {
      const read = await capture(() => call(on.actor.id, tool, args));
      expect(lookups(read.statements), `${tool} ${JSON.stringify(args)}`).toHaveLength(1);
    }

    const mutation = await capture(() =>
      call(on.actor.id, "spec", { verb: "update", ref: refOf(onMemex, spec), title: "Renamed again" }),
    );
    expect(footerOf(mutation.result)).not.toContain(LINE_START);
    expect(lookups(mutation.statements)).toHaveLength(0);
  });

  it("EXPLAIN: document_tags by (memex_id, document_id), milestones by its unique tag_id, no sequential scan", async () => {
    tagAc(AC13);
    const { spec } = await taggedSpec(on);
    const { statements } = await capture(() => call(on.actor.id, "get_doc", { ref: refOf(onMemex, spec) }));
    const [stmt] = lookups(statements);
    expect(stmt).toBeDefined();
    const plan = await explain(stmt!);
    expect(plan).not.toMatch(/Seq Scan/);
    expect(plan).toContain("document_tags_memex_document_idx");
    expect(plan).toContain("milestones_tag_id_unique");
  });
});
