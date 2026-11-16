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
import { parseRef } from "../services/refs.js";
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

/** A specify Spec with `count` open decisions, composed through the real seat. */
async function composeFor(count: number, titleOf: (n: number) => string) {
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
    Array.from({ length: count }, (_, i) => ({
      memexId,
      docId: doc.id,
      seq: i + 1,
      title: titleOf(i + 1),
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
  return { header: header ?? "", footer: footer ?? "" };
}

/** What the seat adds beyond the projection and handoff the budget reserves. */
function seatAdditions(header: string, footer: string): number {
  const known =
    toNudge({ dataset: BASE_SCAFFOLD, phase: "specify", grounding: "not_grounded" }).length +
    (toHandoffEssence(BASE_SCAFFOLD, "specify") ?? "").length;
  return header.length + footer.length - known;
}

describe("the draft/specify footer names open decisions without repeating them (ac-39)", () => {
  it("lists each open decision by number, title and a ref that resolves, without its context", async () => {
    tagAc(AC_39);
    const { header, footer } = await composeFor(OPEN, (n) => `Open question ${n}`);

    for (let n = 1; n <= OPEN; n++) {
      const line = footer.split("\n").find((l) => l.includes(`D-${n}: "Open question ${n}"`));
      expect(line, `no footer line names D-${n}`).toBeDefined();
      // The ref must be one an agent can pass straight back: canonical, not a
      // bare handle the parser rejects (PR #848 round 1, M1).
      const ref = line!.split("→ ")[1]?.trim() ?? "";
      expect(parseRef(ref).ok, `"${ref}" does not parse as a ref`).toBe(true);
      expect(ref.endsWith(`/decisions/dec-${n}`)).toBe(true);
    }
    expect(footer).not.toContain("CONTEXT-OF-DECISION-");
    expect(seatAdditions(header, footer)).toBeLessThanOrEqual(ENVELOPE_SEAT_ALLOWANCE_CHARS);
  });

  it("stays inside the seat allowance at ANY count: long lists end with a marker pointing at the body", async () => {
    tagAc(AC_39);
    // 60 open decisions with 100-char titles would spend ~7k unbounded (L2).
    const { header, footer } = await composeFor(60, (n) => `Open question ${n} `.padEnd(100, "x"));

    expect(
      seatAdditions(header, footer),
      `the seat added ${seatAdditions(header, footer)} chars against ${ENVELOPE_SEAT_ALLOWANCE_CHARS}`,
    ).toBeLessThanOrEqual(ENVELOPE_SEAT_ALLOWANCE_CHARS);
    expect(footer).toMatch(/\+\d+ more open decisions? — listed with their refs in the body above/);
    expect(footer).toContain("**60 open decisions to resolve before `build`:**");
  });
});
