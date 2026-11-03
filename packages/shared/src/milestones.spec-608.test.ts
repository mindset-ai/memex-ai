// spec-608 t-2 — the refusal codes spec-608 and spec-599 share, landed with the one
// migration so every later task reads them from @memex/shared (std-50). One code per
// refusal, distinct from every other milestone or tag code, so the page and an agent can
// tell "archived" from "carried" from "name reserved" by code alone.

import { describe, it, expect } from "vitest";
import * as shared from "./index.js";
import {
  MILESTONE_ARCHIVED_CODE,
  TAG_ARCHIVED_NAME_RESERVED_CODE,
  TAG_CARRIED_BY_SPECS_CODE,
  TAG_MILESTONE_BOUND_CODE,
} from "./index.js";

describe("spec-608 t-2: the archive and tag refusal codes", () => {
  it("exports the milestone-archived, tag-carried and archived-name-reserved codes", () => {
    expect(MILESTONE_ARCHIVED_CODE).toBe("milestone_archived");
    expect(TAG_CARRIED_BY_SPECS_CODE).toBe("TAG_CARRIED_BY_SPECS");
    expect(TAG_ARCHIVED_NAME_RESERVED_CODE).toBe("TAG_ARCHIVED_NAME_RESERVED");
  });

  it("gives each a value no other exported *_CODE carries", () => {
    const codes = Object.entries(shared)
      .filter(([name, value]) => name.endsWith("_CODE") && typeof value === "string")
      .map(([, value]) => value as string);
    for (const code of [MILESTONE_ARCHIVED_CODE, TAG_CARRIED_BY_SPECS_CODE, TAG_ARCHIVED_NAME_RESERVED_CODE]) {
      expect(codes.filter((c) => c === code), code).toHaveLength(1);
    }
    expect(TAG_CARRIED_BY_SPECS_CODE).not.toBe(TAG_MILESTONE_BOUND_CODE);
  });
});
