// spec-660 dec-5 / dec-8 — the scope boundaries of assets, held by a check rather than a
// promise:
//   - dec-5: assets carry no design version pinning and no conformance gate (spec-405's
//     territory, which it re-scopes on top of assets): the table has no version or
//     capture columns, and no phase or done gate reads assets.
//   - dec-8: assets are fair-code core, so no file of theirs carries the `.ee.` marker.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { docAssets } from "../db/schema.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-660";
const SERVER = join(__dirname, "..");
const REPO = join(SERVER, "../../..");

/** Every file that makes up assets, across the server, shared package and the page. */
const ASSET_FILES = [
  "packages/server/drizzle/0218_spec660_doc_assets.sql",
  "packages/server/drizzle/reverts/0218_spec660_doc_assets.revert.sql",
  "packages/server/src/services/assets.ts",
  "packages/server/src/agent/handlers/assets.ts",
  "packages/server/src/routes/assets.ts",
  "packages/server/src/routes/storage-local.ts",
  "packages/server/src/guidance/assets.json",
  "packages/shared/src/assets.ts",
  "packages/ui/src/api/assets.ts",
  "packages/ui/src/spec-page/Assets.tsx",
  "packages/ui/e2e/journey-133-spec-660-assets.spec.ts",
];

describe("spec-660: what assets are not", () => {
  it("dec-5: no version pinning or conformance gate — no such columns, and no gate reads assets", () => {
    tagAc(`${SPEC}/acs/ac-16`);
    const columns = Object.keys(getTableColumns(docAssets));
    for (const c of columns) expect(c).not.toMatch(/version|captured|pinned|conform/i);
    const services = join(SERVER, "services");
    const gates = readdirSync(services).filter((f) => /gate|phase-assessment|readiness/.test(f) && !f.includes(".test."));
    expect(gates.length).toBeGreaterThan(0);
    for (const f of gates) {
      expect(readFileSync(join(services, f), "utf8"), f).not.toMatch(/docAssets|doc_assets|\/assets\.js/);
    }
  });

  it("dec-8: fair-code core — no asset file carries the .ee. licence marker, and each exists", () => {
    tagAc(`${SPEC}/acs/ac-20`);
    for (const rel of ASSET_FILES) {
      expect(rel).not.toMatch(/(^|[./])ee([./]|$)/);
      expect(() => readFileSync(join(REPO, rel)), rel).not.toThrow();
    }
  });
});
