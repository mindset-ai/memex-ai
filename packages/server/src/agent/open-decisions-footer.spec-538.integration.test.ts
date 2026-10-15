// spec-538 t-17 (issue-7, dec-13) — the draft/specify footer names each open
// decision, it does not repeat it.
//
// Measured on int: spec-20 (specify, 9 open decisions) carried a 15,203-char
// "open decisions to resolve" block in its footer, every decision's full context
// copied from the body. Nothing reserved it and nothing bounded it, and the
// ac-34 drift guard could not see it because its fixture Spec has no decisions.
// This is that guard's missing fixture: a Spec whose open decisions carry long
// context, through the real seat.
import { describe, it, expect, afterAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { eq, inArray } from "drizzle-orm";
import { BASE_SCAFFOLD, toNudge, toHandoffEssence } from "@memex/shared";
import { db } from "../db/connection.js";
import { memexes, documents, decisions, docSections, users } from "../db/schema.js";
import { makeTestMemex } from "../services/test-helpers.js";
import { createDocDraft } from "../services/documents.js";
import { ENVELOPE_SEAT_ALLOWANCE_CHARS } from "../mcp/response-budget.js";
import { composeGuidanceEnvelope, type ToolCtx } from "./tool-specs.js";

const AC_39 = "mindset-prod/memex-building-itself/specs/spec-538/acs/ac-39";

const cleanup = { memexes: [] as string[], docs: [] as string[], users: [] as string[] };

afterAll(async () => {
  if (cleanup.docs.length) {
    await db.delete(decisions).where(inArray(decisions.docId, cleanup.docs)).catch(() => {});
    await db.delete(docSections).where(inArray(docSections.docId, cleanup.docs)).catch(() => {});
    await db.delete(documents).where(inArray(documents.id, cleanup.docs)).catch(() => {});
  }
  for (const id of cleanup.memexes) await db.delete(memexes).where(eq(memexes.id, id)).catch(() => {});
  for (const id of cleanup.users) await db.delete(users).where(eq(users.id, id)).catch(() => {});
});

const OPEN = 9;
const contextOf = (n: number) => `CONTEXT-OF-DECISION-${n} `.repeat(80); // ~2k each

describe("the draft/specify footer names open decisions without repeating them (ac-39)", () => {
  it("lists each open decision by number, title and handle, and its size stays inside the seat allowance", async () => {
    tagAc(AC_39);
    const [u] = await db
      .insert(users)
      .values({ email: `s538opendec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@memex.ai` } as never)
      .returning();
    cleanup.users.push(u.id);
    const memexId = await makeTestMemex("s538opendec");
    cleanup.memexes.push(memexId);
    const doc = await createDocDraft(memexId, "Open decisions fixture", "Overview body.", "spec");
    cleanup.docs.push(doc.id);
    await db.update(documents).set({ status: "specify" }).where(eq(documents.id, doc.id));
    await db.insert(decisions).values(
      Array.from({ length: OPEN }, (_, i) => ({
        memexId,
        docId: doc.id,
        seq: i + 1,
        title: `Open question ${i + 1}`,
        status: "open",
        context: contextOf(i + 1),
      })) as never,
    );

    const ctx = {
      userId: u.id,
      verbose: true,
      workspaceUrl: async () => "https://test.example",
      footerSlot: {},
    } as unknown as ToolCtx;
    const { header, footer } = await composeGuidanceEnvelope(memexId, doc.id, ctx);
    const text = footer ?? "";

    // Names every open decision, so the agent still knows what to resolve…
    for (let n = 1; n <= OPEN; n++) {
      expect(text).toContain(`D-${n}: "Open question ${n}"`);
      expect(text).toContain(`dec-${n}`);
    }
    // …without copying the context the body already carries in full.
    expect(text).not.toContain("CONTEXT-OF-DECISION-");

    // And the seat's dynamic additions are back inside the allowance the
    // budget reserves for them (the bound ac-34 asserts on a decision-less Spec).
    const known =
      toNudge({ dataset: BASE_SCAFFOLD, phase: "specify", grounding: "not_grounded" }).length +
      (toHandoffEssence(BASE_SCAFFOLD, "specify") ?? "").length;
    const seatAdditions = (header?.length ?? 0) + text.length - known;
    expect(
      seatAdditions,
      `the seat added ${seatAdditions} chars beyond the projection and handoff, ` +
        `against an allowance of ${ENVELOPE_SEAT_ALLOWANCE_CHARS}`,
    ).toBeLessThanOrEqual(ENVELOPE_SEAT_ALLOWANCE_CHARS);
  });
});
