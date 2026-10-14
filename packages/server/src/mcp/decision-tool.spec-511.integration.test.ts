// spec-511 t-13: create_decision, update_decision, delete_decision, resolve_decision,
// approve_candidate and reject_candidate fold into one `decision` tool. Every verb is
// soft (delete is a status that update restores), so none carries a destructiveHint and
// they share one tool [per std-54]. The six verbs share one schema, so what each old
// tool required, and what it never took, is now the handler's job: it refuses before
// any lookup or write. The in-app path does not run the zod schema (spec-511 issue-5),
// so these checks are the ones that hold there. Exercised through executeServerTool,
// and every refusal is checked against the stored rows.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { asc, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { resolveRetiredCall, retiredToolNames, toolManifest } from "@memex/shared";
import { db } from "../db/connection.js";
import { decisions, memexes } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createDocDraft, updateDocStatus } from "../services/documents.js";
import { executeServerTool } from "../agent/tools.js";
import { toolSpecs } from "../agent/tool-specs.js";

const AC_DESTRUCTIVE = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-8";
const AC_ALIAS = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-11";

const VERBS = ["approve", "create", "delete", "reject", "resolve", "update"];
const OLD_NAMES: Record<string, string> = {
  create_decision: "create",
  update_decision: "update",
  delete_decision: "delete",
  resolve_decision: "resolve",
  approve_candidate: "approve",
  reject_candidate: "reject",
};

let memexId: string;
let slug: string;
let userId: string;

const run = (tool: string, input: Record<string, unknown>): Promise<string> =>
  executeServerTool(memexId, tool, input, userId);

/** Run an OLD name exactly as the alias layer rewrites it. */
function runRetired(name: string, args: Record<string, unknown>): Promise<string> {
  const resolved = resolveRetiredCall(name, args);
  if (resolved?.kind !== "dispatch") throw new Error(`${name} does not dispatch`);
  return run(resolved.tool, resolved.arguments);
}

async function makeSpec(title: string) {
  const doc = await createDocDraft(memexId, title, "purpose", "spec");
  await updateDocStatus(memexId, doc.id, "specify");
  return { id: doc.id, ref: `${slug}/main/specs/${doc.handle}` };
}

const rows = (docId: string) =>
  db.select().from(decisions).where(eq(decisions.docId, docId)).orderBy(asc(decisions.seq));

const OPTIONS = [
  { label: "Postgres", trade_offs: "One more table." },
  { label: "Redis", trade_offs: "One more service." },
];

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("dct");
  memexId = seeded.memexId;
  slug = seeded.slug;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

describe("the decision tool's surface", () => {
  it("one `decision` tool with six verbs, none destructive, each home to specify", () => {
    tagAc(AC_DESTRUCTIVE);
    const decision = toolManifest.find((e) => e.name === "decision")!;
    expect(Object.keys(decision.verbs).sort()).toEqual(VERBS);
    for (const [verb, entry] of Object.entries(decision.verbs)) {
      expect(entry, verb).toMatchObject({ homePhase: "specify", readOnly: false, destructive: false });
    }
    // The registered spec carries the same truth the client sees.
    const annotations = toolSpecs.find((s) => s.name === "decision")!.annotations;
    expect(annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });

  it("the six old names alias to its verbs and are gone from the surface", () => {
    tagAc(AC_ALIAS);
    for (const [old, verb] of Object.entries(OLD_NAMES)) {
      expect(retiredToolNames[old as keyof typeof retiredToolNames], old).toMatchObject({ tool: "decision", verb });
      expect(toolManifest.some((e) => e.name === old), `${old} is still a live tool`).toBe(false);
      expect(toolSpecs.some((s) => s.name === old), `${old} still has a server spec`).toBe(false);
    }
  });

  it("refuses an unknown verb, prototype keys included, and writes nothing", async () => {
    const spec = await makeSpec("Unknown verb");
    for (const verb of ["propose", "constructor", "__proto__", undefined]) {
      await expect(run("decision", { verb, ref: spec.ref, title: "t" })).rejects.toThrow(
        /^Invalid arguments for tool decision: /,
      );
    }
    expect(await rows(spec.id)).toHaveLength(0);
  });
});

describe("decision(verb: create)", () => {
  it("creates an open decision, and a candidate with its options", async () => {
    const spec = await makeSpec("Create");
    const open = await run("decision", { verb: "create", ref: spec.ref, title: "Which store?" });
    expect(open).toMatch(new RegExp(`^Decision created: ref: ${spec.ref}/decisions/dec-1 "Which store\\?"`));
    const candidate = await run("decision", {
      verb: "create",
      ref: spec.ref,
      title: "Which cache?",
      status: "candidate",
      options: OPTIONS,
    });
    expect(candidate).toMatch(/^Candidate decision proposed: ref: .*\/decisions\/dec-2 "Which cache\?" \(2 options\)/);
    expect((await rows(spec.id)).map((r) => [r.title, r.status])).toEqual([
      ["Which store?", "open"],
      ["Which cache?", "candidate"],
    ]);
  });

  it("needs a title — create_decision's required set — and writes nothing", async () => {
    const spec = await makeSpec("Needs");
    await expect(run("decision", { verb: "create", ref: spec.ref })).rejects.toThrow(
      /`decision\(verb: "create"\)` needs `title`/,
    );
    await expect(run("decision", { verb: "create", ref: spec.ref, title: "" })).rejects.toThrow(/needs `title`/);
    expect(await rows(spec.id)).toHaveLength(0);
  });

  it("takes status open or candidate only: the shared enum's other values are update's", async () => {
    const spec = await makeSpec("Create status");
    // resolved and rejected are in the shared enum, so the handler refuses them;
    // deleted is not, so the schema does.
    for (const status of ["resolved", "rejected"]) {
      await expect(run("decision", { verb: "create", ref: spec.ref, title: "t", status })).rejects.toThrow(
        /`decision\(verb: "create"\)` takes status "open" or "candidate"/,
      );
    }
    await expect(run("decision", { verb: "create", ref: spec.ref, title: "t", status: "deleted" })).rejects.toThrow(
      /^Invalid arguments for tool decision: [^]*→ at status/,
    );
    expect(await rows(spec.id)).toHaveLength(0);
  });

  it("refuses arguments only another verb owns instead of dropping them, and writes nothing", async () => {
    const spec = await makeSpec("Create forbids");
    for (const stray of [{ resolution: "Postgres." }, { chosenOptionIndex: 0 }, { reason: "no" }]) {
      await expect(run("decision", { verb: "create", ref: spec.ref, title: "t", ...stray })).rejects.toThrow(
        /`decision\(verb: "create"\)` does not take/,
      );
    }
    expect(await rows(spec.id)).toHaveLength(0);
  });

  it("an explicit null context on create is no context at all", async () => {
    const spec = await makeSpec("Null context");
    await run("decision", { verb: "create", ref: spec.ref, title: "t", context: null });
    const [row] = await rows(spec.id);
    expect(row.context).toBeNull();
  });
});

describe("the other five verbs", () => {
  it("resolve, reopen through update, delete, and restore through update", async () => {
    const spec = await makeSpec("Lifecycle");
    // Options are stored on the candidate path only (an open create has never kept them),
    // so the option pick goes through a candidate approved into the open set.
    await run("decision", { verb: "create", ref: spec.ref, title: "Which store?", status: "candidate", options: OPTIONS });
    const dec = `${spec.ref}/decisions/dec-1`;
    await run("decision", { verb: "approve", ref: dec });

    expect(await run("decision", { verb: "resolve", ref: dec, chosenOptionIndex: 1 })).toMatch(
      /^Decision resolved: ref: .*\/decisions\/dec-1 "Which store\?" — Redis\./,
    );
    expect((await rows(spec.id))[0]).toMatchObject({ status: "resolved", resolution: "Redis", chosenOptionIndex: 1 });

    expect(await run("decision", { verb: "update", ref: dec, status: "open" })).toMatch(/^Decision reopened:/);
    expect((await rows(spec.id))[0].status).toBe("open");

    const deleted = await run("decision", { verb: "delete", ref: dec });
    // The restore hint names the live call, not the retired update_decision.
    expect(deleted).toContain(`Restore with decision({verb: 'update', ref, status: 'open'}).`);
    expect((await rows(spec.id))[0]).toMatchObject({ status: "deleted", previousStatus: "open" });

    expect(await run("decision", { verb: "update", ref: dec, status: "open" })).toMatch(/^Decision restored:/);
    expect((await rows(spec.id))[0].status).toBe("open");
  });

  it("approve opens a candidate; reject keeps its reason as the resolution", async () => {
    const spec = await makeSpec("Candidates");
    await run("decision", { verb: "create", ref: spec.ref, title: "A", status: "candidate", options: OPTIONS });
    await run("decision", { verb: "create", ref: spec.ref, title: "B", status: "candidate", options: OPTIONS });
    expect(await run("decision", { verb: "approve", ref: `${spec.ref}/decisions/dec-1` })).toMatch(
      /^Candidate approved: .* → status=open/,
    );
    expect(await run("decision", { verb: "reject", ref: `${spec.ref}/decisions/dec-2`, reason: "Not a fork." })).toMatch(
      /^Candidate rejected:/,
    );
    expect((await rows(spec.id)).map((r) => [r.status, r.resolution])).toEqual([
      ["open", null],
      ["rejected", "Not a fork."],
    ]);
  });

  it("each verb refuses what it never took, before any write", async () => {
    const spec = await makeSpec("Forbids");
    await run("decision", { verb: "create", ref: spec.ref, title: "Before", status: "candidate", options: OPTIONS });
    const dec = `${spec.ref}/decisions/dec-1`;
    const before = await rows(spec.id);
    const refused: Array<[string, Record<string, unknown>]> = [
      // options are immutable once written; update never took them.
      ["update", { title: "After", options: OPTIONS }],
      ["update", { title: "After", reason: "no" }],
      // a status on delete or resolve would otherwise be dropped in silence.
      ["delete", { status: "open" }],
      ["delete", { title: "After" }],
      ["resolve", { resolution: "x", title: "After" }],
      ["resolve", { resolution: "x", status: "resolved" }],
      ["approve", { reason: "no" }],
      ["approve", { title: "After" }],
      ["reject", { reason: "no", resolution: "x" }],
    ];
    for (const [verb, extra] of refused) {
      await expect(run("decision", { verb, ref: dec, ...extra }), `${verb} ${Object.keys(extra)}`).rejects.toThrow(
        new RegExp(`\`decision\\(verb: "${verb}"\\)\` does not take`),
      );
    }
    await expect(run("decision", { verb: "reject", ref: dec })).rejects.toThrow(
      /`decision\(verb: "reject"\)` needs `reason`/,
    );
    expect(await rows(spec.id)).toEqual(before);
  });

  it("a doc ref is refused where a decision ref is meant, naming the verb", async () => {
    const spec = await makeSpec("Wrong kind");
    await expect(run("decision", { verb: "resolve", ref: spec.ref, resolution: "x" })).rejects.toThrow(
      /`decision\(verb: "resolve"\)` expects a decision ref; got/,
    );
  });
});

describe("the old names keep working through the alias layer (ac-11)", () => {
  it("all six old names reach the same rows as the new verbs", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-511/acs/ac-24"); // old names dispatch to their replacement (scope)
    tagAc(AC_ALIAS);
    const spec = await makeSpec("Aliases");
    const dec = (n: number) => `${spec.ref}/decisions/dec-${n}`;
    await runRetired("create_decision", { ref: spec.ref, title: "One" });
    await runRetired("create_decision", { ref: spec.ref, title: "Two", status: "candidate", options: OPTIONS });
    await runRetired("create_decision", { ref: spec.ref, title: "Three", status: "candidate", options: OPTIONS });
    await runRetired("update_decision", { ref: dec(1), context: "Reworded." });
    await runRetired("resolve_decision", { ref: dec(1), resolution: "Postgres." });
    await runRetired("approve_candidate", { ref: dec(2) });
    await runRetired("reject_candidate", { ref: dec(3), reason: "Not a fork." });
    expect(await runRetired("delete_decision", { ref: dec(2) })).toMatch(/^Decision deleted:/);
    expect((await rows(spec.id)).map((r) => [r.title, r.status, r.context])).toEqual([
      ["One", "resolved", "Reworded."],
      ["Two", "deleted", null],
      ["Three", "rejected", null],
    ]);
  });

  it("an old name carrying an argument the old tool silently ignored is now refused, and nothing is written", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-511/acs/ac-24"); // ignored arguments are now refused (scope)
    const spec = await makeSpec("Ignored args");
    await runRetired("create_decision", { ref: spec.ref, title: "Kept" });
    const before = await rows(spec.id);
    // resolve_decision never took `title`; it used to drop it and resolve.
    await expect(
      runRetired("resolve_decision", { ref: `${spec.ref}/decisions/dec-1`, resolution: "Postgres.", title: "Renamed" }),
    ).rejects.toThrow(/`decision\(verb: "resolve"\)` does not take `title`/);
    expect(await rows(spec.id)).toEqual(before);
  });
});
