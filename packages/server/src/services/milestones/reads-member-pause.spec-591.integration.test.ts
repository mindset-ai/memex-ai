// spec-591 t-22 (issue-4) — every member Spec in the milestone read carries its own pause
// (spec-589): who paused it, when and why, in every stage, so the page's Spec rows draw the
// board's Paused pill with the board's tooltip in Plan and In progress, not only at Sign off.
//
// What it pins:
// - a paused member's `pause` is its latest `paused` row (byName, at, reason); an unpaused
//   member's, and one paused then unpaused, is null — in Plan and in In progress;
// - the cost (std-39, spec-592 ac-20): the pauses ride the members statement the read already
//   makes, so nothing paused, one paused and four paused members cost the same statements.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { sqlClient } from "../../db/connection.js";
import type { RequestCtx } from "../mutate.js";
import { pauseSpec, unpauseSpec } from "../spec-pause.js";
import { createMilestone, startMilestone } from "./index.js";
import { getMilestone, type MilestoneDetail } from "./reads.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC42 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-42";

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s591mpau");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

let valueSeq = 0;

async function newMilestone(label: string, specs: readonly FixtureSpec[]) {
  valueSeq += 1;
  const ms = await createMilestone(ctx, fx.memexId, {
    title: `Member pause ${label} ${valueSeq}`,
    ownerUserId: fx.actor.id,
    targetDate: "2027-01-15",
    tag: { kind: "new", value: `member-pause-${label}-${valueSeq}` },
  });
  await linkTag(fx.memexId, ms.tag.id, specs.map((s) => s.id));
  return { id: ms.id, handle: ms.handle };
}

const pause = (spec: FixtureSpec, reason: string) =>
  pauseSpec(fx.memexId, spec.id, reason, { actorUserId: fx.actor.id, channel: "rest_ui" });

async function read(id: string): Promise<MilestoneDetail> {
  const m = await getMilestone(fx.memexId, id);
  expect(m).not.toBeNull();
  return m as MilestoneDetail;
}

const specOf = (m: MilestoneDetail, handle: string) => m.specs.find((s) => s.handle === handle)!;

describe("getMilestone: each member Spec's own pause", () => {
  const s: Record<string, FixtureSpec> = {};
  let ms: { id: string; handle: string };

  beforeAll(async () => {
    s.plain = await seedSpec(fx.memexId, { status: "build" });
    s.paused = await seedSpec(fx.memexId, { status: "build" });
    s.resumed = await seedSpec(fx.memexId, { status: "specify" });
    ms = await newMilestone("stages", Object.values(s));
    await pause(s.paused, "Waiting for the vendor's API");
    await pause(s.resumed, "Parked for a week");
    await unpauseSpec(fx.memexId, s.resumed.id, "Back on", { actorUserId: fx.actor.id, channel: "rest_ui" });
  });

  function expectPauses(m: MilestoneDetail) {
    const paused = specOf(m, s.paused.handle);
    expect(paused.pausedAt).toBeInstanceOf(Date);
    expect(paused.pause).toMatchObject({ byName: fx.actor.name, reason: "Waiting for the vendor's API" });
    expect(paused.pause!.at).toBeInstanceOf(Date);
    expect(specOf(m, s.plain.handle).pause).toBeNull();
    // Unpaused since: its old `paused` row is history, not a pause.
    expect(specOf(m, s.resumed.handle)).toMatchObject({ pausedAt: null, pause: null });
  }

  it("carries who paused a member, when and why in Plan; null for one not paused (ac-42)", async () => {
    tagAc(AC42);
    const m = await read(ms.id);
    expect(m.stage).toBe("plan");
    expectPauses(m);
  });

  it("carries the same in In progress (ac-42)", async () => {
    tagAc(AC42);
    await startMilestone(ctx, fx.memexId, ms.handle);
    const m = await read(ms.id);
    expect(m.stage).toBe("in_progress");
    expectPauses(m);
  });
});

// Counts what reaches Postgres, at the driver (as reads-signoff.spec-591 does): `statements`
// is statements run, `checkouts` pool connections taken. Tenant plumbing is not counted.
async function countStatements<T>(fn: () => Promise<T>) {
  let statements = 0;
  let checkouts = 0;
  const plumbing = /^\s*(SELECT set_config\(|begin\b)/i;
  type Unsafe = (...args: unknown[]) => unknown;
  type Tx = postgres.TransactionSql;
  const originalBegin = sqlClient.begin.bind(sqlClient) as unknown as (cb: (tx: Tx) => unknown) => Promise<unknown>;
  const originalUnsafe = sqlClient.unsafe.bind(sqlClient) as Unsafe;
  const begin = vi.spyOn(sqlClient, "begin").mockImplementation(((cb: (tx: Tx) => unknown) => {
    checkouts++;
    return originalBegin(async (tx) => {
      const txUnsafe = tx.unsafe.bind(tx) as Unsafe;
      tx.unsafe = ((...args: unknown[]) => {
        if (!plumbing.test(String(args[0]))) statements++;
        return txUnsafe(...args);
      }) as never;
      return cb(tx);
    });
  }) as never);
  const unsafe = vi.spyOn(sqlClient, "unsafe").mockImplementation(((...args: unknown[]) => {
    if (!plumbing.test(String(args[0]))) {
      statements++;
      checkouts++;
    }
    return originalUnsafe(...args);
  }) as never);
  try {
    const result = await fn();
    return { result, statements, checkouts };
  } finally {
    begin.mockRestore();
    unsafe.mockRestore();
  }
}

describe("the member pauses' cost (std-39)", () => {
  it("reads every member's pause in the statements the read already makes, paused or not (ac-42)", async () => {
    tagAc(AC42);
    const specsOf = async (n: number) => Promise.all(Array.from({ length: n }, () => seedSpec(fx.memexId, { status: "build" })));
    const [none, one, four] = [await specsOf(2), await specsOf(2), await specsOf(5)];
    const msNone = await newMilestone("cost-none", none);
    const msOne = await newMilestone("cost-one", one);
    const msFour = await newMilestone("cost-four", four);
    await pause(one[0]!, "One parked");
    for (const spec of four.slice(0, 4)) await pause(spec, "Four parked");

    const idle = await countStatements(() => getMilestone(fx.memexId, msNone.id));
    const small = await countStatements(() => getMilestone(fx.memexId, msOne.id));
    const big = await countStatements(() => getMilestone(fx.memexId, msFour.id));

    expect(big.result!.specs.filter((sp) => sp.pause !== null)).toHaveLength(4);
    expect(small.result!.specs.filter((sp) => sp.pause !== null)).toHaveLength(1);
    // No statement of its own: a paused member costs what an unpaused one does.
    expect(small.statements).toBe(idle.statements);
    expect(big.statements).toBe(idle.statements);
    expect(big.checkouts).toBe(idle.checkouts);
  });
});
