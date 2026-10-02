import { test, expect, tenantPath, bareUrl, DEV_NAME } from "./helpers/index.js";
import { seedOrgTenant } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-1 — the PR-gate journey (std-28) for the new-design switch.
//
// What only a browser can show: the switch is reachable from the account menu
// (dec-12 put it on My profile), the choice survives a real reload, and the only
// request a toggle sends is its usage event, so the choice itself never reaches the
// server (dec-9).
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";

const T1 =
  "a user turns the new design on from My profile, it survives a reload, and only the usage event leaves the browser";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-38`, `${SPEC}/acs/ac-32`, `${SPEC}/acs/ac-12`],
});

test(T1, async ({ page, resources }) => {
  const slug = resources.slug("j79a");
  const tenant = await seedOrgTenant({ slug });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));
  await page.getByText(DEV_NAME, { exact: true }).click();
  await page.getByTestId("user-menu-profile").click();
  await expect(page).toHaveURL(bareUrl("/settings/profile"));

  const toggle = page.getByRole("switch", { name: /new design/i });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText(/only for you, in this browser/i)).toBeVisible();

  // Record every write the toggle causes.
  // Only requests to the app's own host count: the claim is about what reaches
  // Memex's server, and third-party analytics (GA's collect) can fire at any time.
  const appHost = new URL(bareUrl("/")).hostname;
  const writes: { url: string; body: string }[] = [];
  page.on("request", (req) => {
    if (req.method() !== "GET" && new URL(req.url()).hostname === appHost) {
      writes.push({ url: req.url(), body: req.postData() ?? "" });
    }
  });

  const telemetry = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/telemetry"),
  );
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  const sent = JSON.parse((await telemetry).postData() ?? "{}");
  expect(sent).toEqual({ name: "new_design.toggled", props: { state: "on", surface: "profile" } });
  expect(writes.filter((w) => !w.url.endsWith("/telemetry"))).toEqual([]);

  // A real reload: the choice was kept by this browser.
  await page.reload();
  await expect(page.getByRole("switch", { name: /new design/i })).toHaveAttribute(
    "aria-checked",
    "true",
  );

  // And back off.
  await page.getByRole("switch", { name: /new design/i }).click();
  await page.reload();
  await expect(page.getByRole("switch", { name: /new design/i })).toHaveAttribute(
    "aria-checked",
    "false",
  );
});
