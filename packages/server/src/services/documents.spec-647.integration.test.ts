// spec-647 t-1 — the two include tokens the Specs list reads, against a real database.
//
//   ac-7   include=openDecisions → `openDecisions` per Spec: open and not retired only, one
//          grouped query, absent at zero and when not asked for.
//   ac-11  include=qaReport → `hasQaReport` per Spec: any non-deleted qa_report /
//          qa_report-N section, absent otherwise.

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, decisions } from "../db/schema.js";
import { createDocDraft, listDocs } from "./documents.js";
import { addSection } from "./sections.js";
import { createDecision, resolveDecision, deleteDecision } from "./decisions.js";
import { appendQaReport } from "./qa-reports.js";
import { makeTestMemex } from "./test-helpers.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-647";
const ac = (n: number) => `${SPEC}/acs/ac-${n}`;

const createdDocIds: string[] = [];
let memexId: string;
let withDecisions: { id: string; handle: string };
let allResolved: { id: string; handle: string };
let withReport: { id: string; handle: string };
let lookalike: { id: string; handle: string };

afterAll(async () => {
  for (const id of createdDocIds) await db.delete(documents).where(eq(documents.id, id));
});

beforeAll(async () => {
  memexId = await makeTestMemex();
  const a = await createDocDraft(memexId, "Two open decisions", "purpose", "spec");
  const b = await createDocDraft(memexId, "Every decision settled", "purpose", "spec");
  const c = await createDocDraft(memexId, "Has a QA report", "purpose", "spec");
  const d = await createDocDraft(memexId, "Only a lookalike section", "purpose", "spec");
  for (const x of [a, b, c, d]) createdDocIds.push(x.id);
  withDecisions = a;
  allResolved = b;
  withReport = c;
  lookalike = d;

  // Spec A: two open, one resolved, one deleted, one retired-but-open.
  await createDecision(memexId, a.id, "open one");
  await createDecision(memexId, a.id, "open two");
  const resolved = await createDecision(memexId, a.id, "settled");
  await resolveDecision(memexId, resolved.id, "done");
  const deleted = await createDecision(memexId, a.id, "thrown away");
  await deleteDecision(memexId, deleted.id);
  const retired = await createDecision(memexId, a.id, "retired with an old version");
  await db.update(decisions).set({ retiredAtVersion: 1 }).where(eq(decisions.id, retired.id));

  // Spec B: only a resolved decision.
  const onlyOne = await createDecision(memexId, b.id, "settled");
  await resolveDecision(memexId, onlyOne.id, "done");

  // Spec C: a QA report. Spec D: a section whose key merely STARTS with qa_report.
  await appendQaReport(memexId, c.id, "what this session changed");
  await addSection(memexId, d.id, "qa_report_notes", "not a report");
});

describe("include=openDecisions (spec-647 ac-7)", () => {
  it("counts only open decisions that are not retired", async () => {
    tagAc(ac(7));
    const rows = await listDocs(memexId, {
      handles: [withDecisions.handle, allResolved.handle],
      includeOpenDecisions: true,
    });
    const a = rows.find((r) => r.handle === withDecisions.handle);
    const b = rows.find((r) => r.handle === allResolved.handle);
    expect(a?.openDecisions).toBe(2);
    // Absent at zero — the status falls through to the next rung.
    expect(b?.openDecisions).toBeUndefined();
  });

  it("is off unless asked for", async () => {
    tagAc(ac(7));
    const [row] = await listDocs(memexId, { handles: [withDecisions.handle] });
    expect(row?.openDecisions).toBeUndefined();
  });
});

describe("include=qaReport (spec-647 ac-11)", () => {
  it("marks a Spec with a QA report, and not one with a lookalike section key", async () => {
    tagAc(ac(11));
    const rows = await listDocs(memexId, {
      handles: [withReport.handle, lookalike.handle, allResolved.handle],
      includeQaReport: true,
    });
    expect(rows.find((r) => r.handle === withReport.handle)?.hasQaReport).toBe(true);
    expect(rows.find((r) => r.handle === lookalike.handle)?.hasQaReport).toBeUndefined();
    expect(rows.find((r) => r.handle === allResolved.handle)?.hasQaReport).toBeUndefined();
  });

  it("is off unless asked for", async () => {
    tagAc(ac(11));
    const [row] = await listDocs(memexId, { handles: [withReport.handle] });
    expect(row?.hasQaReport).toBeUndefined();
  });
});
