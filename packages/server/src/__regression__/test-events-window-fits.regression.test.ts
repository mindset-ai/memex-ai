// spec-520 ac-14 — the retention window is longer than what the surviving raw-log
// consumers need.
//
// ac-14's first half — "the window is set by configuration rather than hardcoded" — is
// covered in test-events-partitioned.integration.test.ts. This file held the other half:
// that the consumers still reading raw test_events resolve FULLY from the retained
// partitions. Its windowed consumer was Pulse's test-signal read; spec-646 removed Pulse
// and that read, so what remains is the activity feed's clause below.

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC_WINDOW = "mindset-prod/memex-building-itself/specs/spec-520/acs/ac-14";

describe("spec-520 ac-14 — raw-log consumers fit inside the retention window", () => {
  it("states what ac-14's activity-feed clause actually resolves to", () => {
    tagAc(AC_WINDOW);
    // ac-14 names "the activity feed's lookback". The feed has
    // NO lookback bound — activity_view's test_events arm is unfiltered by time and the
    // reader paginates instead. So there is no window to fit inside, and the clause is
    // satisfied vacuously rather than by anything this code does.
    //
    // Recorded as an assertion rather than left as prose so the claim is checkable: if a
    // lookback interval is ever added to that arm, this fails and whoever added it has to
    // re-check it against the retention window.
    const dir = join(__dirname, "..", "..", "drizzle");
    const viewFile = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .reverse()
      .find((f) => readFileSync(join(dir, f), "utf-8").includes("CREATE OR REPLACE VIEW activity_view"));
    expect(viewFile, "activity_view's defining migration must be findable").toBeTruthy();
    const sqlText = readFileSync(join(dir, viewFile!), "utf-8");
    const teArm = sqlText.slice(sqlText.indexOf("FROM test_events"));
    expect(teArm.slice(0, 400)).not.toMatch(/created_at\s*>=?\s*now\(\)\s*-/i);
  });
});
