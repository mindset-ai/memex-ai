// spec-600 t-1 (ac-1): a criterion a person accepted by hand reads as accepted to
// an agent. `list(of:'acs')` printed a hard-coded `0 tests · UNTESTED` for every
// test-less row — even when the derived state was `accepted` — and counted it in
// the UNTESTED breakdown and the "untested" nudge; `get` on the AC printed no
// acceptance at all. Exercised through executeServerTool, as an agent reaches it.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../../db/connection.js";
import { memexes } from "../../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../../services/test-helpers.js";
import { getUserByEmail } from "../../services/users.js";
import { createDocDraft, updateDocStatus } from "../../services/documents.js";
import { createAc, setAcAcceptance } from "../../services/acs.js";
import { executeServerTool } from "../tools.js";

const AC_1 = "mindset-prod/memex-building-itself/specs/spec-600/acs/ac-1";
const ACTOR = "Test Reviewer";

let memexId: string;
let userId: string;
let specRef: string;
let acceptedRef: string;
let untestedRef: string;
let acceptedAt: Date;

const run = (tool: string, input: Record<string, unknown>): Promise<string> =>
  executeServerTool(memexId, tool, input, userId);

/** The same minute-precision stamp milestone criteria already print. */
const minute = (at: Date) => `${at.toISOString().slice(0, 16)}Z`;

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("s600");
  memexId = seeded.memexId;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;

  const doc = await createDocDraft(memexId, "Hand acceptance read", "purpose", "spec");
  await updateDocStatus(memexId, doc.id, "specify");
  specRef = `${seeded.slug}/main/specs/${doc.handle}`;

  const accepted = await createAc({ memexId, briefId: doc.id, kind: "scope", statement: "Accepted by hand" });
  const untested = await createAc({ memexId, briefId: doc.id, kind: "scope", statement: "Nobody looked" });
  const signed = await setAcAcceptance(memexId, accepted.id, ACTOR);
  acceptedAt = signed.acceptedAt!;
  acceptedRef = `${specRef}/acs/ac-${accepted.seq}`;
  untestedRef = `${specRef}/acs/ac-${untested.seq}`;
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

const rowFor = (out: string, ref: string) => out.split("\n").find((l) => l.startsWith(`- ref: ${ref} `))!;

describe("list(of:'acs') on a criterion accepted by hand", () => {
  it("prints who accepted it and when, never UNTESTED", async () => {
    tagAc(AC_1);
    const out = await run("list", { of: "acs", ref: specRef });
    const row = rowFor(out, acceptedRef);
    expect(row).toContain(`0 tests · accepted by ${ACTOR} on ${minute(acceptedAt)}`);
    expect(row).not.toMatch(/UNTESTED/);
  });

  it("still prints UNTESTED for a test-less criterion nobody accepted", async () => {
    tagAc(AC_1);
    const out = await run("list", { of: "acs", ref: specRef });
    expect(rowFor(out, untestedRef)).toContain("0 tests · UNTESTED");
  });

  it("counts it as accepted in the breakdown, and leaves it out of the untested nudge", async () => {
    tagAc(AC_1);
    const out = await run("list", { of: "acs", ref: specRef });
    expect(out).toMatch(/^Breakdown: 1 accepted, 1 UNTESTED$/m);
    expect(out).toContain("1 AC is untested.");
  });
});

describe("get on a criterion accepted by hand", () => {
  it("prints who accepted it and when", async () => {
    tagAc(AC_1);
    const out = await run("get", { ref: acceptedRef });
    expect(out).toContain(`· accepted by ${ACTOR} on ${minute(acceptedAt)}`);
  });

  it("prints no acceptance on a criterion nobody accepted", async () => {
    tagAc(AC_1);
    const out = await run("get", { ref: untestedRef });
    expect(out).toContain('"Nobody looked"');
    expect(out).not.toMatch(/accepted by/);
  });
});
