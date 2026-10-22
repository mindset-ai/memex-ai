// spec-589 t-5 (dec-5) — how an agent sees a pause in its tool responses.
//
// Three things, each composed by the one guidance seat (composeGuidanceEnvelope)
// and none written by a handler:
//   - the HEADER LINE: `⏸ PAUSED by {name} on {date}: {reason}. Ask before working:
//     unpause or proceed.` leads every Spec-resolving response on a paused Spec, at
//     most 200 characters, after the supersession line when both apply (ac-15, ac-5);
//   - the `spec-paused` GuidanceBlock in the footer, cadenced once per session (ac-16);
//   - the status line's Next step on a paused Spec (ac-16).
// And the negative half: a Spec that is not paused reads exactly as it did (ac-15).
//
// Both surfaces are driven for real: the MCP server's registered handler (channel
// mcp) and executeServerTool (the in-app agent's ctx). The cadence test calls the
// seat directly with a session key, the way spec-538's cadence tests do.
//
// std-37: a fresh namespace / org / Memex / user per file; teardown deletes only
// this file's rows. TAGGED with tagAc → emits to the PROD memex.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray, like } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  BASE_SCAFFOLD,
  PAUSED_NEXT_ACTION,
  renderPausedHeaderLine,
  renderPausedProceedingHeaderLine,
} from "@memex/shared";
import { db } from "../db/connection.js";
import {
  users,
  namespaces,
  orgs,
  orgMemberships,
  memexes,
  documents,
  decisions,
  tasks,
  acs,
  specLifecycleEvents,
  agentSessionClaims,
} from "../db/schema.js";
import { createDocDraft } from "../services/documents.js";
import { createDecision } from "../services/decisions.js";
import { createTask } from "../services/tasks.js";
import { createAc } from "../services/acs.js";
import { supersedeSpec } from "../services/supersession.js";
import {
  latestPauseByDoc,
  pauseSpec,
  proceedPausedSpec,
  unpauseSpec,
  type PauseCtx,
} from "../services/spec-pause.js";
import { createMcpServer } from "../mcp/tools.js";
import { splitToolResult } from "../mcp/footer-delimiter.js";
import { executeServerTool } from "./tools.js";
import {
  composeGuidanceEnvelope,
  composeStatusOverview,
  type StatusFacts,
  type ToolCtx,
} from "./tool-specs.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-589/acs/ac-${n}`;

const ACTOR_NAME = "Pause Tester";
const REASON = "Waiting on the design review before anyone builds this";
const NOTE = "folded into a later Spec";
const ASK = "Ask before working: unpause or proceed.";
const SHOWN_EARLIER = "guidance shown earlier this session";
const CADENCE_KEY_PREFIX = "paused-guidance-589-";

const created = {
  users: [] as string[],
  memexes: [] as string[],
  docs: [] as string[],
  cadenceKeys: [] as string[],
};
let memexId: string;
let nsSlug: string;
let userId: string;
let otherUserId: string;
let pauseCtx: PauseCtx;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

/** Call a tool through the MCP server's registered handler — the MCP ctx. */
async function callMcp(
  name: string,
  args: Record<string, unknown>,
  asUser: string = userId,
): Promise<string> {
  const server = createMcpServer(asUser);
  const registry = (
    server as unknown as {
      _registeredTools: Record<
        string,
        { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> | ToolResult }
      >;
    }
  )._registeredTools;
  const res = await registry[name].handler(args, {} as unknown);
  return res.content.map((c) => c.text).join("\n");
}

/** Call a tool through the in-app agent's ctx. */
function callInApp(
  name: string,
  args: Record<string, unknown>,
  asUser: string = userId,
): Promise<string> {
  return executeServerTool(memexId, name, args, asUser);
}

const SURFACES: ReadonlyArray<
  [string, (n: string, a: Record<string, unknown>, asUser?: string) => Promise<string>]
> = [
  ["mcp", callMcp],
  ["in-app", callInApp],
];

const firstLine = (out: string): string => out.split("\n")[0] ?? "";
const footerOf = (out: string): string => splitToolResult(out).footer ?? "";

interface SpecFixture {
  id: string;
  handle: string;
  ref: string;
}

async function makeSpec(title: string, phase = "build"): Promise<SpecFixture> {
  const doc = await createDocDraft(memexId, title, `Purpose of ${title}.`, "spec");
  created.docs.push(doc.id);
  await db.update(documents).set({ status: phase }).where(eq(documents.id, doc.id));
  return { id: doc.id, handle: doc.handle, ref: `${nsSlug}/main/specs/${doc.handle}` };
}

/** The header line the seat should lead with, from the latest `paused` row. */
async function expectedHeader(docId: string): Promise<string> {
  const info = (await latestPauseByDoc(memexId, [docId])).get(docId);
  if (!info) throw new Error(`no paused row for ${docId}`);
  return renderPausedHeaderLine({ by: info.byName, at: info.at, reason: info.reason });
}

/** The variant the caller sees once THEY have proceeded past the latest pause. */
async function expectedProceedingHeader(docId: string): Promise<string> {
  const info = (await latestPauseByDoc(memexId, [docId])).get(docId);
  if (!info) throw new Error(`no paused row for ${docId}`);
  return renderPausedProceedingHeaderLine({ by: info.byName, at: info.at, reason: info.reason });
}

function spec_paused_text(): string {
  const block = BASE_SCAFFOLD.baseGuidance.find((b) => b.id === "spec-paused");
  if (!block) throw new Error("no spec-paused block in BASE_SCAFFOLD");
  return block.text;
}

/** A unique, cleaned-up cadence key — a session that has seen nothing yet. */
function freshKey(): string {
  const key = `${CADENCE_KEY_PREFIX}${process.pid}-${Date.now()}-${created.cadenceKeys.length}`;
  created.cadenceKeys.push(key);
  return key;
}

function seatCtx(extra: Partial<ToolCtx> = {}): ToolCtx {
  return {
    userId,
    verbose: true,
    toolName: "get_doc",
    workspaceUrl: async () => "https://test.example",
    footerSlot: {},
    ...extra,
  } as unknown as ToolCtx;
}

let paused: SpecFixture;

beforeAll(async () => {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const [u] = await db
    .insert(users)
    .values({ email: `pg589-${tag}@memex.ai`, name: ACTOR_NAME } as typeof users.$inferInsert)
    .returning();
  userId = u.id;
  created.users.push(u.id);
  const [ns] = await db.insert(namespaces).values({ slug: `pg589-${tag}`, kind: "org" }).returning();
  nsSlug = ns.slug;
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `T ${tag}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [m] = await db
    .insert(memexes)
    .values({ namespaceId: ns.id, slug: "main", name: `T ${tag}` })
    .returning();
  memexId = m.id;
  created.memexes.push(m.id);
  await db.insert(orgMemberships).values({ userId: u.id, orgId: org.id, role: "administrator" });
  // A second member: a proceed is one person's choice, so their agent still asks.
  const [o] = await db
    .insert(users)
    .values({ email: `pg589b-${tag}@memex.ai`, name: "Other Member" } as typeof users.$inferInsert)
    .returning();
  otherUserId = o.id;
  created.users.push(o.id);
  await db.insert(orgMemberships).values({ userId: o.id, orgId: org.id, role: "member" });
  pauseCtx = { actorUserId: userId, channel: "rest_ui" };

  // The main fixture: a paused build-phase Spec with a decision, a task and an AC,
  // so a decision ref and a task ref have something to resolve.
  paused = await makeSpec("A paused Spec");
  await createDecision(memexId, paused.id, "A fork in the road.");
  await createTask(memexId, paused.id, "A task to complete.", "Body.");
  await createAc({ memexId, briefId: paused.id, kind: "scope", statement: "An observable outcome." });
  await pauseSpec(memexId, paused.id, REASON, pauseCtx);
});

afterAll(async () => {
  // This file's claim rows, by their prefix — which also clears any a crashed
  // earlier run left behind. Not swallowed: a teardown that silently fails leaks
  // rows into every later run (std-37).
  await db.delete(agentSessionClaims).where(like(agentSessionClaims.sessionId, `${CADENCE_KEY_PREFIX}%`));
  if (created.docs.length) {
    await db
      .update(documents)
      .set({ supersededByDocId: null })
      .where(inArray(documents.id, created.docs))
      .catch(() => {});
    await db.delete(specLifecycleEvents).where(inArray(specLifecycleEvents.briefId, created.docs)).catch(() => {});
    await db.delete(acs).where(inArray(acs.briefId, created.docs)).catch(() => {});
    await db.delete(tasks).where(inArray(tasks.docId, created.docs)).catch(() => {});
    await db.delete(decisions).where(inArray(decisions.docId, created.docs)).catch(() => {});
    await db.delete(documents).where(inArray(documents.id, created.docs)).catch(() => {});
  }
  if (created.memexes.length) {
    await db.delete(memexes).where(inArray(memexes.id, created.memexes)).catch(() => {});
  }
  if (created.users.length) {
    await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
  }
});

// ══════════════════════════════════════════════════════════════════
// ac-15 / ac-5 — the header line leads every Spec-resolving response
// ══════════════════════════════════════════════════════════════════

describe("ac-15 — every Spec-resolving response on a paused Spec opens with the paused line", () => {
  it("get_doc (terse and verbose), a decision ref, a task ref and list(of: acs) all open with it, on MCP and in-app", async () => {
    tagAc(AC(15));
    tagAc(AC(5));
    const header = await expectedHeader(paused.id);
    expect(header).toContain(`by ${ACTOR_NAME}`);
    expect(header).toContain(REASON);
    expect(header.endsWith(ASK)).toBe(true);
    expect(header.length).toBeLessThanOrEqual(200);

    const reads: Array<[string, Record<string, unknown>]> = [
      ["get_doc", { ref: paused.ref }],
      ["get_doc", { ref: paused.ref, verbose: true }],
      ["get_doc", { ref: `${paused.ref}/decisions/dec-1` }],
      ["get_doc", { ref: `${paused.ref}/tasks/t-1` }],
      ["get", { ref: `${paused.ref}/tasks/t-1` }],
      ["list", { of: "acs", ref: paused.ref }],
      ["list", { of: "tasks", ref: paused.ref }],
    ];
    for (const [surface, call] of SURFACES) {
      for (const [tool, args] of reads) {
        const out = await call(tool, args);
        expect(firstLine(out), `${surface} ${tool} ${JSON.stringify(args)}`).toBe(header);
      }
    }
  });

  it("an agent reading the paused Spec sees who paused it and why before anything else", async () => {
    tagAc(AC(5));
    tagAc(AC(15));
    for (const [surface, call] of SURFACES) {
      const out = await call("get_doc", { ref: paused.ref });
      const pauseAt = out.indexOf("⏸ PAUSED");
      expect(pauseAt, surface).toBe(0);
      expect(out.indexOf(REASON), surface).toBeLessThan(out.indexOf("A paused Spec"));
    }
  });

  it("a write the pause never stops (a decision) also opens with the paused line", async () => {
    tagAc(AC(15));
    const spec = await makeSpec("Paused, still open for decisions");
    await pauseSpec(memexId, spec.id, REASON, pauseCtx);
    const header = await expectedHeader(spec.id);
    for (const [surface, call] of SURFACES) {
      const out = await call("decision", { verb: "create", ref: spec.ref, title: `A fork via ${surface}` });
      expect(firstLine(out), surface).toBe(header);
    }
  });

  it("a reason too long for the line is truncated with an ellipsis; the line holds 200 chars and keeps the ask", async () => {
    tagAc(AC(15));
    const spec = await makeSpec("A Spec paused at length");
    const longReason = `${"The reason runs on and on ".repeat(10)}`.slice(0, 280);
    await pauseSpec(memexId, spec.id, longReason, pauseCtx);
    for (const [surface, call] of SURFACES) {
      const line = firstLine(await call("get_doc", { ref: spec.ref }));
      expect(line.startsWith(`⏸ PAUSED by ${ACTOR_NAME}`), surface).toBe(true);
      expect(line.length, surface).toBeLessThanOrEqual(200);
      expect(line, surface).toContain("…");
      expect(line.endsWith(ASK), surface).toBe(true);
    }
  });

  it("a re-pause shows the LATEST reason — who, when and why describe one act", async () => {
    tagAc(AC(15));
    const spec = await makeSpec("A Spec paused twice");
    await pauseSpec(memexId, spec.id, "The first reason", pauseCtx);
    await pauseSpec(memexId, spec.id, "The second reason", pauseCtx);
    const line = firstLine(await callMcp("get_doc", { ref: spec.ref }));
    expect(line).toContain("The second reason");
    expect(line).not.toContain("The first reason");
    expect(line).toBe(await expectedHeader(spec.id));
  });

  it("a Spec both superseded and paused leads with the supersession line, then the paused line", async () => {
    tagAc(AC(15));
    const pred = await makeSpec("Superseded and paused");
    const succ = await makeSpec("The successor");
    await supersedeSpec(memexId, pred.id, succ.id, NOTE, pauseCtx);
    await pauseSpec(memexId, pred.id, REASON, pauseCtx);
    const header = await expectedHeader(pred.id);
    for (const [surface, call] of SURFACES) {
      // The supersession lead is two lines (the pointer, then "Read spec-N for
      // current intent…"); the paused line comes straight after it.
      const lines = (await call("get_doc", { ref: pred.ref })).split("\n");
      expect(lines[0], surface).toContain("SUPERSEDED BY");
      expect(lines[0], surface).toContain(succ.handle);
      expect(lines[1], surface).toContain(`Read ${succ.handle} for current intent`);
      expect(lines[2], surface).toBe(header);
    }
  });

  it("a paused Spec that replaces others states the pause before the informational Replaces line", async () => {
    tagAc(AC(15));
    // The banner order (c-15): Superseded, Paused, Replaces. The pause is the state an
    // agent must act on; "Replaces" is bookkeeping and must not push it down.
    const pred = await makeSpec("An absorbed Spec");
    const succ = await makeSpec("A paused successor");
    await supersedeSpec(memexId, pred.id, succ.id, NOTE, pauseCtx);
    await pauseSpec(memexId, succ.id, REASON, pauseCtx);
    const lines = (await callMcp("get_doc", { ref: succ.ref })).split("\n");
    expect(lines[0]).toBe(await expectedHeader(succ.id));
    expect(lines[1]).toBe(`Replaces ${pred.handle}.`);
  });

  it("the paused line survives when the rest of the guidance composition fails", async () => {
    tagAc(AC(15));
    // The phase/guidance composition throws (the workspace URL cannot be resolved);
    // the seat's fallback must still carry the lead, as it does the supersession line.
    const { header } = await composeGuidanceEnvelope(
      memexId,
      paused.id,
      seatCtx({
        workspaceUrl: async () => {
          throw new Error("workspace url unavailable");
        },
      }),
    );
    expect(header?.split("\n")[0]).toBe(await expectedHeader(paused.id));
  });
});

// ══════════════════════════════════════════════════════════════════
// ac-15 — an unpaused Spec reads exactly as it did
// ══════════════════════════════════════════════════════════════════

describe("ac-15 / ac-16 — an unpaused Spec gains no pause text, and a pause leaves no trace once ended", () => {
  it("a never-paused Spec carries no paused line, no spec-paused block and its ordinary Next line", async () => {
    tagAc(AC(15));
    tagAc(AC(16));
    const spec = await makeSpec("Never paused");
    await createTask(memexId, spec.id, "Its only task.", "Body.");
    const blockText = spec_paused_text();
    for (const [surface, call] of SURFACES) {
      for (const verbose of [false, true]) {
        const out = await call("get_doc", { ref: spec.ref, verbose });
        expect(out, `${surface} verbose=${verbose}`).not.toContain("PAUSED");
        expect(out, `${surface} verbose=${verbose}`).not.toContain(blockText);
        expect(out, `${surface} verbose=${verbose}`).not.toContain(PAUSED_NEXT_ACTION);
        expect(footerOf(out), `${surface} verbose=${verbose}`).toContain("Next: complete t-1.");
      }
    }
  });

  it("pause then unpause: every read is byte-identical to the read before the pause", async () => {
    tagAc(AC(15));
    const spec = await makeSpec("Paused and unpaused");
    await createTask(memexId, spec.id, "A task.", "Body.");
    // list(of: tasks) and list(of: acs) carry no activity block, so nothing time- or
    // history-dependent can differ between the two reads except the pause itself.
    const reads: Array<[string, Record<string, unknown>]> = [
      ["list", { of: "tasks", ref: spec.ref }],
      ["list", { of: "acs", ref: spec.ref }],
      ["list", { of: "acs", ref: spec.ref, verbose: true }],
    ];
    const before = await Promise.all(reads.map(([t, a]) => callMcp(t, a)));
    await pauseSpec(memexId, spec.id, REASON, pauseCtx);
    const during = await Promise.all(reads.map(([t, a]) => callMcp(t, a)));
    await unpauseSpec(memexId, spec.id, "The review is done", pauseCtx);
    const after = await Promise.all(reads.map(([t, a]) => callMcp(t, a)));
    during.forEach((out, i) => expect(out, JSON.stringify(reads[i])).not.toBe(before[i]));
    after.forEach((out, i) => expect(out, JSON.stringify(reads[i])).toBe(before[i]));
  });
});

// ══════════════════════════════════════════════════════════════════
// ac-16 — the spec-paused footer block, cadenced, and the Next line
// ══════════════════════════════════════════════════════════════════

describe("ac-16 — the spec-paused block rides the footer once per session", () => {
  it("a verbose read of a paused Spec carries the block in its footer, never in the header", async () => {
    tagAc(AC(16));
    const out = await callMcp("get_doc", { ref: paused.ref, verbose: true });
    const { body, footer } = splitToolResult(out);
    expect(footer ?? "").toContain(spec_paused_text());
    expect(body).not.toContain(spec_paused_text());
  });

  it("is shown once per session, then the pointer — while the paused line keeps leading every response", async () => {
    tagAc(AC(16));
    tagAc(AC(15));
    const key = freshKey();
    const header = await expectedHeader(paused.id);
    const first = await composeGuidanceEnvelope(memexId, paused.id, seatCtx({ cadenceKey: async () => key }));
    const second = await composeGuidanceEnvelope(memexId, paused.id, seatCtx({ cadenceKey: async () => key }));
    expect(first.footer ?? "").toContain(spec_paused_text());
    expect(second.footer ?? "").not.toContain(spec_paused_text());
    expect(second.footer ?? "").toContain(SHOWN_EARLIER);
    expect(first.header?.split("\n")[0]).toBe(header);
    expect(second.header?.split("\n")[0]).toBe(header);
  });

  it("a session that saw the unpaused footer still gets spec-paused once when the Spec becomes paused", async () => {
    tagAc(AC(16));
    const spec = await makeSpec("Paused mid-session");
    const key = freshKey();
    const ctx = seatCtx({ cadenceKey: async () => key });
    await composeGuidanceEnvelope(memexId, spec.id, ctx);
    const unpausedAgain = await composeGuidanceEnvelope(memexId, spec.id, ctx);
    expect(unpausedAgain.footer ?? "").toContain(SHOWN_EARLIER);

    await pauseSpec(memexId, spec.id, REASON, pauseCtx);
    const onPause = await composeGuidanceEnvelope(memexId, spec.id, ctx);
    expect(onPause.footer ?? "").toContain(spec_paused_text());
    const afterThat = await composeGuidanceEnvelope(memexId, spec.id, ctx);
    expect(afterThat.footer ?? "").not.toContain(spec_paused_text());
  });
});

describe("ac-16 — the status line's Next step on a paused Spec", () => {
  it("get_doc's footer says to ask the user to unpause or proceed, on MCP and in-app", async () => {
    tagAc(AC(16));
    for (const [surface, call] of SURFACES) {
      const footer = footerOf(await call("get_doc", { ref: paused.ref }));
      expect(footer, surface).toContain(`Next: ${PAUSED_NEXT_ACTION}.`);
      expect(footer, surface).not.toMatch(/Next: complete t-\d/);
    }
  });

  it("a superseded Spec's Next wins over the pause: it has nothing to do at all", async () => {
    tagAc(AC(16));
    const pred = await makeSpec("Superseded, then paused");
    const succ = await makeSpec("Its successor");
    await supersedeSpec(memexId, pred.id, succ.id, NOTE, pauseCtx);
    await pauseSpec(memexId, pred.id, REASON, pauseCtx);
    const footer = footerOf(await callMcp("get_doc", { ref: pred.ref }));
    expect(footer).toContain(`superseded by ${succ.handle}`);
    expect(footer).not.toContain(PAUSED_NEXT_ACTION);
  });

  it("composeStatusOverview: paused outranks a failing test, superseded outranks paused, unpaused is unchanged", () => {
    tagAc(AC(16));
    const base: StatusFacts = {
      handle: "spec-1",
      phase: "build",
      decisionsTotal: 0,
      decisionsUnresolved: 0,
      openDecisions: [],
      resolvedDecisionsWithoutImplAc: [],
      scopeAcsActive: 1,
      tasksTotal: 1,
      incompleteTasks: ["t-1"],
      acsTotal: 1,
      untestedAcs: [],
      failingAcs: ["ac-1"],
      supersededBy: null,
      paused: false,
      pauseOverridden: false,
    };
    expect(composeStatusOverview({ ...base, paused: true })).toMatch(
      new RegExp(`Next: ${PAUSED_NEXT_ACTION}\\.$`),
    );
    expect(composeStatusOverview({ ...base, paused: true, supersededBy: "spec-2" })).toContain(
      "Next: nothing here — superseded by spec-2",
    );
    expect(composeStatusOverview(base)).toContain("Next: fix the failing test for ac-1.");
    // dec-1: a caller who proceeded past the pause gets the ordinary next step.
    expect(composeStatusOverview({ ...base, paused: true, pauseOverridden: true })).toBe(
      composeStatusOverview(base),
    );
  });
});

// ══════════════════════════════════════════════════════════════════
// dec-1 — after `proceed`, that person's agent is no longer asked
// ══════════════════════════════════════════════════════════════════

describe("ac-15 / ac-16 — a caller who proceeded sees the pause without the ask, until the next pause", () => {
  it("the proceeding caller gets the variant line and the normal Next; another member still gets the ask; a re-pause asks again", async () => {
    tagAc(AC(15));
    tagAc(AC(16));
    const spec = await makeSpec("Paused, then proceeded");
    await createTask(memexId, spec.id, "The work to carry on with.", "Body.");
    await pauseSpec(memexId, spec.id, REASON, pauseCtx);
    await proceedPausedSpec(memexId, spec.id, "The fix cannot wait for the review", pauseCtx);

    const proceeding = await expectedProceedingHeader(spec.id);
    expect(proceeding).toContain(REASON);
    expect(proceeding).not.toContain("Ask before working");
    for (const [surface, call] of SURFACES) {
      const out = await call("get_doc", { ref: spec.ref });
      expect(firstLine(out), `${surface} proceeding caller`).toBe(proceeding);
      expect(footerOf(out), `${surface} proceeding caller`).toContain("Next: complete t-1.");
      expect(footerOf(out), `${surface} proceeding caller`).not.toContain(PAUSED_NEXT_ACTION);

      const theirs = await call("get_doc", { ref: spec.ref }, otherUserId);
      expect(firstLine(theirs), `${surface} other member`).toBe(await expectedHeader(spec.id));
      expect(footerOf(theirs), `${surface} other member`).toContain(`Next: ${PAUSED_NEXT_ACTION}.`);
    }

    // A fresh pause is a fresh question: the override covered the previous one only.
    await pauseSpec(memexId, spec.id, "Paused again for a new reason", pauseCtx);
    const asked = await expectedHeader(spec.id);
    expect(asked).toContain("Paused again for a new reason");
    for (const [surface, call] of SURFACES) {
      const out = await call("get_doc", { ref: spec.ref });
      expect(firstLine(out), `${surface} after re-pause`).toBe(asked);
      expect(footerOf(out), `${surface} after re-pause`).toContain(`Next: ${PAUSED_NEXT_ACTION}.`);
    }
  });
});
