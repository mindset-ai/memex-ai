// Journey 135 — spec-666 (ac-1, ac-5): a reader of a PUBLIC Memex who is
// not a member sees a decision appear on the open Spec page without reloading.
//
// Reproduced on prod 2026-12-02: a signed-out reader's Spec page read fine, but
// every change stream answered 401 and retried forever, so an MCP write never
// showed until a manual refresh.
//
// What this journey can and cannot prove: e2e runs with dev auth, so a request with
// no credential is signed in as dev@memex.ai, and the truly ANONYMOUS reader is out
// of reach here. That red→green lives in the server test
// routes/doc-events.anonymous.spec-666.integration.test.ts, which turns dev auth off.
// This journey pins the nearest browser-reachable case, which stays green on both
// sides of the fix: a signed-in NON-member reading someone else's public Memex (the
// Explore reader) sees a write made elsewhere arrive on the open Spec page. The
// signed-in MEMBER path is pinned by journey-16 "decision-reactive-via-mcp".

import {
  test,
  expect,
  tenantPath,
  ensureUser,
  seedOrg,
  setMemexVisibility,
  setFeaturedDemo,
  seedOpenDecision,
  emitAcEvents,
} from "./helpers/index.js";
import { seedSpec } from "./helpers/retained.js";

const ACS = [
  "mindset-prod/memex-building-itself/specs/spec-666/acs/ac-1",
  "mindset-prod/memex-building-itself/specs/spec-666/acs/ac-5",
];

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    ACS,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-135-spec-666-public-reader-live.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test("a public Memex's reader sees a new decision appear on the open Spec without a reload", async ({
  page,
  resources,
}) => {
  test.setTimeout(90_000);

  const ownerEmail = resources.email("live-owner");
  await ensureUser(ownerEmail);
  const org = await seedOrg({
    ownerEmail,
    slug: resources.slug("live-666"),
    name: "Live Org",
    memexName: "Live Public",
  });
  await setMemexVisibility({ memexId: org.memexId, visibility: "public" });
  await setFeaturedDemo({ memexId: org.memexId, isFeaturedDemo: true });
  const spec = await seedSpec({ memexId: org.memexId, title: "Live for readers", purpose: "Watch it change." });

  // Record any stream the server refuses — the defect's signature.
  const refusedStreams: string[] = [];
  page.on("response", (res) => {
    const url = new URL(res.url());
    if (url.pathname.includes(`/docs/events/${spec.docId}`) && res.status() >= 400) {
      refusedStreams.push(`${res.status()} ${url.pathname}`);
    }
  });

  await page.goto(tenantPath(org.namespaceSlug, org.memexSlug, `/specs/${spec.handle}`), { waitUntil: "commit" });
  const sheet = page.getByTestId("spec-page");
  await expect(sheet.getByText("Live for readers").first()).toBeVisible({ timeout: 15_000 });
  // Let the page's change stream attach before the out-of-band write.
  await page.waitForTimeout(1_500);

  // A write made elsewhere (the same service an agent's MCP call reaches).
  const decision = await seedOpenDecision({
    memexId: org.memexId,
    docId: spec.docId,
    title: "Appears without a reload",
    options: [{ label: "Yes" }, { label: "No" }],
  });

  await expect(sheet.locator(`#dec-${decision.seq}`)).toContainText("Appears without a reload", {
    timeout: 15_000,
  });
  expect(refusedStreams, "the reader's change stream must not be refused").toEqual([]);
});
