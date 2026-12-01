// The reviewer sandbox seed (seed-reviewer-sandbox.ts), run against a local database the
// way seed-reviewer.ts runs it on prod: content seeded through the live MCP tools, then a
// RESET_SANDBOX rebuild. The directory submission's use-case prompts name this content,
// so the test pins what they rely on: the PDF Spec in build with one open decision.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { db, runWithMemexId } from "./connection.js";
import { decisions, documents, issues, memexes, tasks, users } from "./schema.js";
import { memexSlugsById } from "../mcp/refs.js";
import {
  SANDBOX_ANCHOR_TITLE,
  archiveSandbox,
  sandboxIsSeeded,
  seedSandboxContent,
} from "./seed-reviewer-sandbox.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

let fx: MilestoneFixtureMemex;
let label: string;
let ownerEmail: string;

const liveDocs = () =>
  runWithMemexId(fx.memexId, () =>
    db
      .select({ id: documents.id, title: documents.title, docType: documents.docType, status: documents.status, draftAt: documents.draftAt })
      .from(documents)
      .where(and(eq(documents.memexId, fx.memexId), isNull(documents.archivedAt))),
  );

const shape = (docs: Awaited<ReturnType<typeof liveDocs>>) =>
  docs.map((d) => `${d.docType}:${d.status}${d.draftAt ? "+draft" : ""}:${d.title}`).sort();

beforeAll(async () => {
  fx = await seedMilestoneMemex("revsandbox");
  const slugs = await memexSlugsById(fx.memexId);
  label = `${slugs!.namespace}/${slugs!.memex}`;
  // As the prod sandbox is: milestones off, so the seed must switch them on.
  await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, fx.memexId));
  const [actor] = await db.select({ email: users.email }).from(users).where(eq(users.id, fx.actor.id));
  ownerEmail = actor.email;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("reviewer sandbox seed", () => {
  it("seeds a project in specify (one flagged draft), specify and build, plus a Standard, a milestone and a Skill", async () => {
    expect(await sandboxIsSeeded(fx.memexId)).toBe(false);
    await seedSandboxContent(fx.memexId, label, fx.actor.id, ownerEmail);
    expect(await sandboxIsSeeded(fx.memexId)).toBe(true);

    expect(shape(await liveDocs())).toEqual(
      [
        `spec:build:${SANDBOX_ANCHOR_TITLE}`,
        "spec:specify:Invite teammates by link",
        // spec-664: a Spec starts in specify; this one is marked as draft on purpose.
        "spec:specify+draft:Work offline",
        "standard:approved:Accessibility",
        "milestone:draft:Sharing release",
        "skill:draft:release-notes",
      ].sort(),
    );
  });

  it("leaves the PDF Spec as the use-case prompts expect: one open decision, tasks in each status, an issue", async () => {
    const pdf = (await liveDocs()).find((d) => d.title === SANDBOX_ANCHOR_TITLE)!;
    const [decs, tks, iss] = await runWithMemexId(fx.memexId, () =>
      Promise.all([
        db.select({ status: decisions.status, title: decisions.title }).from(decisions).where(eq(decisions.docId, pdf.id)),
        db.select({ status: tasks.status }).from(tasks).where(eq(tasks.docId, pdf.id)),
        db.select({ id: issues.id }).from(issues).where(eq(issues.docId, pdf.id)),
      ]),
    );
    expect(decs.filter((d) => d.status === "open").map((d) => d.title)).toEqual([
      "What happens when an export takes more than a minute?",
    ]);
    expect(decs.filter((d) => d.status === "resolved")).toHaveLength(2);
    expect(tks.map((t) => t.status).sort()).toEqual(["complete", "in_progress", "not_started"]);
    expect(iss).toHaveLength(1);
  });

  it("rebuilds on reset: archives everything but the milestone, then seeds the same content again", async () => {
    const before = await liveDocs();
    const milestone = before.find((d) => d.docType === "milestone")!;

    expect(await archiveSandbox(fx.memexId, fx.actor.id)).toBe(before.length - 1);
    expect(await sandboxIsSeeded(fx.memexId)).toBe(false);
    await seedSandboxContent(fx.memexId, label, fx.actor.id, ownerEmail);

    const after = await liveDocs();
    expect(shape(after)).toEqual(shape(before));
    expect(after.find((d) => d.docType === "milestone")!.id).toBe(milestone.id);
    expect(after.filter((d) => before.some((b) => b.id === d.id))).toHaveLength(1);
  });
});
