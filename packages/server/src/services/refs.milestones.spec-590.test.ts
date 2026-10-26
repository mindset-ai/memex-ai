// spec-590 t-4 — the milestone doc type registered in the ref grammar and in every
// pure docType → path / kind mapper. A milestone is a `documents` row with
// doc_type 'milestone', URL segment `milestones` and handle `ms-N`, so its canonical
// ref is `<ns>/<mx>/milestones/ms-N`. Several mappers fall back to `docs` for an
// unknown type; the load-bearing assertion throughout is that a milestone is never
// emitted as `docs/ms-N` (ac-36).

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { docTypePath } from "@memex/shared";
import { parseRef, formatRef } from "./refs.js";
import { docTypeForUrl, buildDocRef, buildChildRef } from "../mcp/refs.js";
import {
  docTypeToPathSegment,
  buildDocPath,
  kindForDocType,
} from "./memex-search/refs.js";
import { inScopeDocTypes } from "./memex-search/retrieval.js";
import { parseDecisionHandle } from "./decisions.js";
import { docUrl } from "../formatting/formatters.js";
import { DOC_TYPES } from "../types/roles.js";
import { scanForEntityHandles, canarySamplesNotFlagged } from "../db/portability-scan.js";

const AC_36 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-36";
const SLUGS = { namespace: "acme", memex: "main" };
const MILESTONE = { docType: "milestone", handle: "ms-3" };

describe("ref grammar: milestones/ms-N (ac-36)", () => {
  it("parses a milestone ref and formats it back byte-identically", () => {
    tagAc(AC_36);
    const input = "acme/main/milestones/ms-3";
    const parsed = parseRef(input);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.ref).toEqual({ namespace: "acme", memex: "main", docType: "milestones", docHandle: "ms-3" });
    expect(formatRef(parsed.ref)).toBe(input);
  });

  it("parses section and comment children of a milestone and round-trips them", () => {
    tagAc(AC_36);
    for (const input of ["acme/main/milestones/ms-3/sections/s-2", "acme/main/milestones/ms-3/comments/c-7"]) {
      const parsed = parseRef(input);
      expect(parsed.ok, input).toBe(true);
      if (parsed.ok) expect(formatRef(parsed.ref)).toBe(input);
    }
  });

  it("refuses a milestone handle under another doc type, and a non-ms handle under milestones", () => {
    tagAc(AC_36);
    expect(parseRef("acme/main/docs/ms-3").ok).toBe(false);
    expect(parseRef("acme/main/specs/ms-3").ok).toBe(false);
    expect(parseRef("acme/main/milestones/doc-3").ok).toBe(false);
    expect(parseRef("acme/main/milestones/ms-0").ok).toBe(false);
    expect(parseRef("acme/main/milestones/MS-3").ok).toBe(false);
  });

  it("names the canonical milestone ref when the doc-type segment is missing", () => {
    tagAc(AC_36);
    const res = parseRef("acme/main/ms-3");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain('did you mean "acme/main/milestones/ms-3"');
  });
});

describe("ref emission: a milestone is never docs/ms-N (ac-36)", () => {
  it("maps the milestone DB doc type to the milestones URL segment", () => {
    tagAc(AC_36);
    expect(docTypeForUrl("milestone")).toBe("milestones");
  });

  it("builds the doc ref and child refs under milestones/", () => {
    tagAc(AC_36);
    expect(buildDocRef(SLUGS, MILESTONE)).toBe("acme/main/milestones/ms-3");
    expect(buildChildRef(SLUGS, MILESTONE, { type: "sections", seq: 2 })).toBe(
      "acme/main/milestones/ms-3/sections/s-2",
    );
    expect(buildChildRef(SLUGS, MILESTONE, { type: "comments", seq: 4 })).toBe(
      "acme/main/milestones/ms-3/comments/c-4",
    );
  });

  it("every emitted milestone ref parses back to the same milestone", () => {
    tagAc(AC_36);
    const emitted = buildDocRef(SLUGS, MILESTONE);
    const parsed = parseRef(emitted);
    expect(parsed.ok && parsed.ref.docType).toBe("milestones");
    expect(parsed.ok && parsed.ref.docHandle).toBe("ms-3");
  });

  it("the shared docTypePath, search path mapper and web URL builder all use milestones", () => {
    tagAc(AC_36);
    expect(docTypePath("milestone")).toBe("milestones");
    expect(docTypeToPathSegment("milestone")).toBe("milestones");
    expect(buildDocPath({ namespace_slug: "acme", memex_slug: "main" }, "milestone", "ms-3")).toBe(
      "acme/main/milestones/ms-3",
    );
    expect(docUrl("https://memex.example", "milestone", "ms-3")).toBe("https://memex.example/milestones/ms-3");
  });

  it("registers milestone as a DB doc type, appended after the pinned entries", () => {
    tagAc(AC_36);
    expect(DOC_TYPES[0]).toBe("spec");
    expect(DOC_TYPES[1]).toBe("standard");
    expect(DOC_TYPES[DOC_TYPES.length - 1]).toBe("milestone");
  });
});

describe("search kinds and decision cites know milestones (ac-36)", () => {
  it("a milestone search hit carries the milestone kind", () => {
    tagAc(AC_36);
    expect(kindForDocType("milestone")).toBe("milestone");
  });

  it("kind 'milestone' scopes to milestone rows, and an unscoped search includes them", () => {
    tagAc(AC_36);
    // spec-590 t-12 review (L3, std-50): the switch is a required input, never a
    // default that fails open.
    const on = { milestonesEnabled: true };
    const off = { milestonesEnabled: false };
    expect(inScopeDocTypes("milestone", on)).toEqual(["milestone"]);
    expect(inScopeDocTypes(undefined, on)).toContain("milestone");
    expect(inScopeDocTypes("document", on)).not.toContain("milestone");
    expect(inScopeDocTypes("milestone", off)).toBeNull();
    expect(inScopeDocTypes(undefined, off)).not.toContain("milestone");
  });

  it("a qualified ms-N:D-M cite parses, and stays distinct from the mis- Spec cite", () => {
    tagAc(AC_36);
    expect(parseDecisionHandle("ms-4:D-2")).toEqual({ docHandle: "ms-4", decSeq: 2, parentKind: "any" });
    expect(parseDecisionHandle("mis-4:D-2")).toEqual({ docHandle: "spec-4", decSeq: 2, parentKind: "spec" });
  });
});

describe("portable prose: a bare ms-N is flagged, a qualified milestone ref is not (ac-36, std-22)", () => {
  it("flags a bare ms-N handle", () => {
    tagAc(AC_36);
    const found = scanForEntityHandles([{ where: "probe", text: "Track this under ms-4 until it ships." }]);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("ms-4");
  });

  it("does not flag ms-N inside a fully qualified milestones ref", () => {
    tagAc(AC_36);
    expect(scanForEntityHandles([{ where: "probe", text: "See acme/main/milestones/ms-4 for the plan." }])).toEqual([]);
  });

  it("the deny-list canaries, including the ms-N one, are all flagged", () => {
    tagAc(AC_36);
    expect(canarySamplesNotFlagged()).toEqual([]);
  });
});
