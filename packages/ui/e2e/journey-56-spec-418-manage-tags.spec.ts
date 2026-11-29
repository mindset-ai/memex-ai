import { test, expect, tenantPath } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, seedTags } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-418 t-7 — the PR-gate e2e journey for the tag-admin / curation surface
// (std-28). Drives the REAL UI end-to-end against a freshly-seeded, isolated
// tenant: from the Specs page, open the ⋯ menu → "Manage tags" (spec-647 moved the
// entry there from the TagFilter dropdown) →
// land on /:ns/:mx/specs/tags, then walk the three curation mutations through the
// real dialogs and the real REST routes (POST /tags, PATCH /tags/:id, DELETE
// /tags/:id). No raw SQL, no faked server — seeding goes through the env-gated
// /api/__test__ surface (applyTagStrings), which emits on the bus like a real
// write, and every mutation runs the actual tags service.
//
// AC coverage (tagged in the afterEach installed below):
//   ac-25 — a member can CREATE a tag directly from the manage-tags surface
//           without first attaching it to a Spec (it appears at 0 Specs).
//   ac-2  — a member can RENAME a tag; the new name is reflected on every Spec
//           that carried it (proven on the Specs list's tag filter, not just the catalogue).
//   ac-3  — a rename that would DUPLICATE an existing tag is refused with a plain
//           reason and makes no change.
//
// spec-599 t-5 rewrote step 5 and added step 6 (dec-1 to dec-4). A tag Specs carry is no
// longer deleted: Delete opens "[tag] can't be deleted" and "Archive instead" archives
// it, so spec-418 ac-4 ("deleting removes it from every carrying Spec") is no longer
// emitted here — the deletable case is a tag no Spec carries, and step 5 deletes one.
//   spec-599 ac-3  — a person archives and restores a tag no milestone holds; the Specs
//                    that carry it keep it (proven on the board and the Spec page).
//   spec-599 ac-4  — an archived tag appears only in the Archived view: not in the live
//                    list, not offered by the Spec's tag picker.
//   spec-599 ac-11 — the archived tag's chip stays on its Specs; the picker leaves it out.
//   spec-599 ac-12 — typing its exact name in the picker says it is archived, and offers
//                    no Create.

const SPEC = "mindset-prod/memex-building-itself/specs/spec-418";
const AC_RENAME = `${SPEC}/acs/ac-2`;
const AC_DUP_REFUSED = `${SPEC}/acs/ac-3`;
const AC_CREATE = `${SPEC}/acs/ac-25`;
const SPEC_599 = "mindset-prod/memex-building-itself/specs/spec-599";

const TITLE =
  "a member creates, renames (and is blocked on a duplicate), archives a carried tag instead of deleting it, deletes an unused one, and restores the archived one";

installAcEmission(test, import.meta.url, {
  [TITLE]: [
    AC_CREATE,
    AC_RENAME,
    AC_DUP_REFUSED,
    `${SPEC_599}/acs/ac-3`,
    `${SPEC_599}/acs/ac-4`,
    `${SPEC_599}/acs/ac-11`,
    `${SPEC_599}/acs/ac-12`,
  ],
});

test(TITLE, async ({ page, resources }) => {
  // Twelve page loads in one journey: ~12s locally, past the 30s default on a CI shard
  // (PR #1003, 3/3 timeouts at different steps). The journey is long, not stuck.
  test.setTimeout(90_000);
  // ── Seed: a tenant + two Specs sharing a flat tag, plus a second distinct tag
  // (the collision target for the duplicate-rename block). Flat tags only, so no
  // per-scope exclusivity concerns muddy the rename/duplicate assertions.
  const slug = resources.slug("j56");
  const tenant = await seedOrgTenant({ slug });

  const alpha = await seedSpec({
    memexId: tenant.memexId,
    title: "Curation Alpha",
    purpose: "Alpha spec.",
  });
  const beta = await seedSpec({
    memexId: tenant.memexId,
    title: "Curation Beta",
    purpose: "Beta spec.",
  });
  // spec-599 review M3: a third Spec that never carries "shared"/"renamed", so its tag
  // picker shows the archived-name note with nothing else hiding Create.
  const gamma = await seedSpec({
    memexId: tenant.memexId,
    title: "Curation Gamma",
    purpose: "Gamma spec.",
  });
  // "shared" rides both Specs (2 Specs); "keeper" rides only Alpha (1 Spec).
  await seedTags({ memexId: tenant.memexId, docId: alpha.docId, tags: ["shared", "keeper"] });
  await seedTags({ memexId: tenant.memexId, docId: beta.docId, tags: ["shared"] });

  const boardUrl = tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs");

  // Locators reused across the journey. Match on the tag VALUE exactly (not a
  // loose subtree substring) — the row's Rename/Delete controls carry the value in
  // their accessible name, so `filter({ hasText })` matched every row; scope the
  // filter to an exact-text `tag-chip-value` so each helper resolves one row/chip.
  // spec-647: board cards no longer render tag chips, so "which Specs carry this tag"
  // is read from the Specs list filtered by it (?tags=, the TagFilter's own URL).
  const specsCarrying = async (name: string) => {
    await page.goto(`${boardUrl}?tags=${encodeURIComponent(name)}`);
    await expect(page.getByTestId("spec-list")).toBeVisible({ timeout: 15_000 });
    return page.getByTestId("spec-row");
  };
  const tagRow = (name: string) =>
    page
      .getByTestId("tag-row")
      .filter({ has: page.getByTestId("tag-chip-value").getByText(name, { exact: true }) });

  // ── 1) Open the Specs page; both Specs carry the shared tag. ──────────
  await expect(await specsCarrying("shared")).toHaveCount(2);
  await page.goto(boardUrl);
  await expect(page.getByTestId("spec-list")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Curation Alpha")).toBeVisible();
  await expect(page.getByText("Curation Beta")).toBeVisible();

  // ── 2) Enter the surface via the SINGLE affordance: ⋯ → "Manage tags" (spec-647).
  await page.getByRole("button", { name: "More filters and views" }).click();
  await page.getByRole("menuitem", { name: "Manage tags" }).click();
  await page.waitForURL(/\/specs\/tags(\?|$)/, { timeout: 15_000 });
  await expect(page.getByTestId("manage-tags-new")).toBeVisible({ timeout: 15_000 });
  // Baseline catalogue: shared (2), keeper (1).
  await expect(tagRow("shared").getByTestId("tag-count")).toHaveText("2");
  await expect(tagRow("keeper").getByTestId("tag-count")).toHaveText("1");

  // ── 3) CREATE a brand-new tag → appears at 0 Specs (ac-25). ────────────────
  await page.getByTestId("manage-tags-new").click();
  const createDialog = page.getByTestId("tag-create-dialog");
  await expect(createDialog).toBeVisible();
  await createDialog.getByTestId("tag-dialog-input").fill("fresh");
  await createDialog.getByTestId("tag-dialog-confirm").click();
  await expect(createDialog).toBeHidden();
  // The new tag is attached to no Spec — it starts at 0.
  await expect(tagRow("fresh").getByTestId("tag-count")).toHaveText("0");

  // ── 4a) RENAME the shared tag; every carrying Spec follows the new name (ac-2).
  await tagRow("shared").getByTestId("tag-rename").click();
  const renameDialog = page.getByTestId("tag-rename-dialog");
  await expect(renameDialog).toBeVisible();
  await renameDialog.getByTestId("tag-dialog-input").fill("renamed");
  await renameDialog.getByTestId("tag-dialog-confirm").click();
  await expect(renameDialog).toBeHidden();
  // Catalogue reflects the rename, count preserved (still 2 Specs).
  await expect(tagRow("renamed").getByTestId("tag-count")).toHaveText("2");
  await expect(tagRow("shared")).toHaveCount(0);

  // The rename is reflected on EVERY Spec that carried it — proven on the Specs list.
  await expect(await specsCarrying("renamed")).toHaveCount(2);
  await expect(await specsCarrying("shared")).toHaveCount(0);
  // Alpha's other tag is untouched.
  await expect(await specsCarrying("keeper")).toHaveCount(1);

  // ── 4b) A rename that DUPLICATES an existing tag is refused, no change (ac-3).
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs/tags"));
  await expect(page.getByTestId("manage-tags-new")).toBeVisible({ timeout: 15_000 });
  await tagRow("renamed").getByTestId("tag-rename").click();
  const dupDialog = page.getByTestId("tag-rename-dialog");
  await expect(dupDialog).toBeVisible();
  await dupDialog.getByTestId("tag-dialog-input").fill("keeper");
  // Plain-reason block, and the confirm is disabled — the rename can't proceed.
  await expect(dupDialog.getByTestId("tag-dialog-block")).toHaveText(/already exists/i);
  await expect(dupDialog.getByTestId("tag-dialog-confirm")).toBeDisabled();
  await dupDialog.getByTestId("tag-dialog-cancel").click();
  await expect(dupDialog).toBeHidden();
  // No change: "renamed" still at 2, "keeper" still at 1.
  await expect(tagRow("renamed").getByTestId("tag-count")).toHaveText("2");
  await expect(tagRow("keeper").getByTestId("tag-count")).toHaveText("1");

  // ── 5a) DELETE a carried tag is refused; "Archive instead" archives it (spec-599 dec-3).
  await tagRow("renamed").getByTestId("tag-delete").click();
  const carriedDialog = page.getByRole("dialog", { name: "renamed can't be deleted" });
  await expect(carriedDialog).toBeVisible();
  await expect(carriedDialog).toContainText("2 Specs carry it. Archive it instead: those Specs keep it.");
  const archived = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/archive"),
    { timeout: 15_000 },
  );
  await carriedDialog.getByRole("button", { name: "Archive instead" }).click();
  expect((await archived).ok(), "the archive succeeded").toBe(true);
  await expect(carriedDialog).toBeHidden();
  // It leaves the live list for the collapsed Archived section (spec-599 ac-4).
  await expect(tagRow("renamed")).toHaveCount(0);
  const archivedToggle = page.getByRole("button", { name: "Archived (1)" });
  await expect(archivedToggle).toHaveAttribute("aria-expanded", "false");
  await archivedToggle.click();
  const archivedRow = page
    .getByTestId("archived-tag-row")
    .filter({ has: page.getByTestId("tag-chip-value").getByText("renamed", { exact: true }) });
  await expect(archivedRow).toContainText("2 Specs");
  await expect(archivedRow).toContainText(/Archived \d{1,2} \w{3} \d{4}/);

  // ── 5b) DELETE a tag no Spec carries: "Delete [tag]", then it is gone. ──────
  await tagRow("fresh").getByTestId("tag-delete").click();
  const deleteDialog = page.getByRole("dialog", { name: "Delete fresh" });
  await expect(deleteDialog).toContainText("No Spec carries it. This can't be undone.");
  await deleteDialog.getByRole("button", { name: "Delete tag" }).click();
  await expect(deleteDialog).toBeHidden();
  await expect(page.getByTestId("manage-tags-toast")).toContainText("fresh");
  await expect(tagRow("fresh")).toHaveCount(0);

  // The archived tag stays on every Spec that carries it (spec-599 dec-1), and their
  // other tags are untouched.
  await expect(await specsCarrying("renamed")).toHaveCount(2);
  await expect(await specsCarrying("keeper")).toHaveCount(1);

  // ── 6) The archived tag leaves the Spec's picker but stays on the Spec; restore it. ─
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${alpha.handle}`));
  const picker = page.getByTestId("tag-picker");
  await expect(picker).toBeVisible({ timeout: 15_000 });
  await expect(
    picker.getByTestId("tag-chip").filter({ has: page.getByTestId("tag-chip-value").getByText("renamed", { exact: true }) }),
    "the chip stays on the Spec, unchanged",
  ).toHaveCount(1);
  // On a Spec that does NOT carry it, typing its exact name says it is archived and offers
  // neither the tag nor a Create: the archived rule alone hides Create (ac-12).
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${gamma.handle}`));
  const gammaPicker = page.getByTestId("tag-picker");
  await expect(gammaPicker).toBeVisible({ timeout: 15_000 });
  await expect(gammaPicker.getByTestId("tag-chip"), "Gamma carries no tag").toHaveCount(0);
  await gammaPicker.getByTestId("tag-picker-add").click();
  const pickerInput = gammaPicker.getByTestId("tag-picker-input");
  await pickerInput.fill("renamed");
  await expect(gammaPicker.getByTestId("tag-picker-archived-note")).toHaveText("renamed is archived. Restore it to use it.");
  await expect(gammaPicker.getByTestId("tag-picker-create")).toHaveCount(0);
  await expect(gammaPicker.getByTestId("tag-picker-option")).toHaveCount(0);
  await pickerInput.fill("rename");
  await expect(gammaPicker.getByTestId("tag-picker-archived-note"), "no note on a partial match").toHaveCount(0);
  await expect(gammaPicker.getByTestId("tag-picker-create"), "a partial name may still be created").toHaveCount(1);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs/tags"));
  await page.getByRole("button", { name: "Archived (1)" }).click({ timeout: 15_000 });
  const restored = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/restore"),
    { timeout: 15_000 },
  );
  await page.getByRole("button", { name: "Restore renamed", exact: true }).click();
  expect((await restored).ok(), "the restore succeeded").toBe(true);
  await expect(tagRow("renamed").getByTestId("tag-count")).toHaveText("2");
  await expect(page.getByTestId("archived-tags")).toHaveCount(0);
});
