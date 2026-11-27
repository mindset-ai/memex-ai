import {
  test,
  expect,
  tenantPath,
  switchToEditing,
  viewPhase,
  emitAcEvents,
} from "./helpers/index.js";
import { seedOrgTenant, seedFacetScenario } from "./helpers/retained.js";

// Journey 50 — spec-423 (dec-7): a cast facet ballot renders as pills on the task
// and decision cards, so users meet no new concept. This is the only end-to-end
// proof that the consume-side ballot surfaces in the web UI.
const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-423/acs/ac-${n}`;
const ACS = [15].map(AC);

test.afterEach(async ({}, testInfo) => {
  await emitAcEvents(
    ACS,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-50-spec-423-facet-pills.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});
