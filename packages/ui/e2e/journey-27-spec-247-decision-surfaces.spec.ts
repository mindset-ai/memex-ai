import {
  test,
  expect,
  tenantPath,
  openBuildItem,
  buildItem,
  emitAcEvents,
} from "./helpers/index.js";
import {
  seedOrgTenant,
  seedSpec,
  setDocStatus,
  seedOpenDecision,
} from "./helpers/retained.js";
import { openAgent } from "./helpers/mindset-fake.js";

// The ACs this end-to-end journey genuinely exercises against the running app.
// ChatPanel's unit tests also cover ac-11/12; the
// reload-survival path (ac-18, ac-22) and the scope-level "one obvious place /
// honest labels / grounded panel" outcomes (ac-1, ac-2, ac-3) have NO other
// verifying test — this journey is their only proof, so it must emit.
const AC = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-247/acs/ac-${n}`;
// ac-9 (discussion behind a collapsed toggle, no composer on the answering path) is not
// emitted: spec-645 gives the decision drawer its comment tray beside the options, so
// that behaviour no longer exists to prove.
const ACS = [1, 2, 3, 6, 7, 11, 12, 18, 22].map(AC);

test.afterEach(async ({}, testInfo) => {
  await emitAcEvents(
    ACS,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-27-spec-247-decision-surfaces.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

// Journey 27 — spec-247: resolving a decision has ONE obvious place to answer.
//
//   • The open decision carries NO CTA button — the option rows are the only
//     answering affordance (ac-6).
//   • Clicking an option records the answer immediately and it SURVIVES a full
//     page reload — the prod failure (answers silently dropped on navigation)
//     is unreproducible (ac-7, ac-18, ac-22).
//   • Re-selecting a different option on the resolved card updates the choice
//     in place (ac-7).
//   • The left panel introduces itself as the Spec assistant and discloses
//     its grounding without any interaction (ac-11, ac-12).

test("answer-by-click persists across reload, re-select updates, assistant discloses grounding", async ({
  page,
  resources,
}) => {
  const slug = resources.slug("j27");
  const tenant = await seedOrgTenant({ slug });
  const seeded = await seedSpec({
    memexId: tenant.memexId,
    title: "Decision Surface Spec",
    purpose: "Exercise the one-obvious-place-to-answer surface.",
  });
  await setDocStatus({ memexId: tenant.memexId, docId: seeded.docId, status: "specify" });
  await seedOpenDecision({
    memexId: tenant.memexId,
    docId: seeded.docId,
    title: "Pick the cache layer",
    context: "Two options on the table.",
    options: [
      { label: "Redis", trade_offs: "Battle-tested; another box." },
      { label: "In-process LRU", trade_offs: "Zero-ops; per-instance only." },
    ],
  });

  await page.goto(
    tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${seeded.handle}`)
  );

  // ── The assistant names itself and discloses grounding (ac-11 / ac-12) ──
  // spec-648: the Spec assistant arrives closed; open it, then its heading anchors the page.
  await openAgent(page);
  await expect(page.getByText("Spec assistant")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Private Agent")).toHaveCount(0);
  const grounding = page.getByTestId("chat-grounding-line");
  await expect(grounding).toBeVisible();
  await expect(grounding).toContainText(/Hasn't read your code/);
  await expect(
    grounding.getByRole("link", { name: /connect a coding agent/i })
  ).toBeVisible();

  // ── The decision in its drawer: its options are the answer — no Resolve button.
  //    (spec-645: its discussion is the drawer's comment tray, below the options.) ──
  const panel = await openBuildItem(page, "dec-1");
  await expect(panel).toContainText(/Pick the cache layer/, { timeout: 15_000 });
  await expect(panel.getByRole("button", { name: /^Resolve$/ })).toHaveCount(0);

  // ── Answer by clicking an option — that IS the resolution ──
  await panel.getByTestId("open-option-1").check();
  await expect(buildItem(page, "dec-1")).toHaveAttribute("data-state", "settled", { timeout: 15_000 });

  // ── The answer survives a full reload (the agent-craft prod scenario) ──
  await page.reload();
  const panelAfter = await openBuildItem(page, "dec-1");
  await expect(panelAfter.getByTestId("resolved-option-1")).toBeChecked({ timeout: 15_000 });

  // ── Re-select: a different option click updates the recorded choice ──
  const saved = page.waitForResponse((r) => r.request().method() === "POST" && /\/decisions\/[^/]+\/resolve/.test(r.url()));
  await panelAfter.getByTestId("resolved-option-0").check();
  expect((await saved).ok()).toBe(true);
  await page.reload();
  await expect((await openBuildItem(page, "dec-1")).getByTestId("resolved-option-0")).toBeChecked({ timeout: 15_000 });
});
