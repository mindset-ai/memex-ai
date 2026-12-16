// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// Journey 139 — spec-692 (Outcomes, Unit 1): the hidden Outcome page, end to end.
//
// A member of a Memex opens `/:ns/:mx/measured-outcomes/ms-N` for an Outcome with two measured
// behaviours. Every write goes through a real surface, as a customer's would:
//   - the Outcome and its two criteria are seeded through the milestone service (the env-gated
//     __test__ seed, std-28 cl-5, no SQL);
//   - each behaviour gets its measure from a coding agent speaking real MCP: `milestone` verb
//     `measure`, with an MCP token minted for a second member of the Memex (a teammate who set
//     up the measures). Not the dev user: connecting an agent records `mcp.connected` for its
//     person for good, and later journeys need the dev user unactivated (journey-66);
//   - that teammate mints an Outcome events sending key through the real REST route, and one
//     event is
//     sent through the real `/api/outcome-events` endpoint with it. The e2e server runs the
//     ingest worker (MEMEX_INGEST_WORKER=1), so the drain counts it as memex-ingest would.
// The page then shows one step with a count ("1 person · 1 event") and one step that says it
// has had no events. A Memex off the allow-list and a non-member each get the not-found page.
//
// The allow-list is static for the server's life (playwright.config.ts sets
// OUTCOME_PAGE_MEMEXES to `${ALLOWED_NAMESPACE}/${ALLOWED_MEMEX}`), so the allowed Memex has a
// fixed slug. It is removed before the test (a crashed earlier run cannot collide with it)
// and tracked for the fixture's teardown.

import type { APIRequestContext } from "@playwright/test";
import {
  test,
  expect,
  tenantPath,
  installAcEmission,
  seedOrg,
  cleanup,
  clearOrgMemberships,
  setMemexVisibility,
  setFeaturedDemo,
  signupWithToken,
  addOrgMember,
  DEV_EMAIL,
} from "../../helpers/index.js";
import { seedMilestone, setMilestonesEnabled } from "../../helpers/milestones.js";

/** Must match OUTCOME_PAGE_MEMEXES in playwright.config.ts. */
const ALLOWED_NAMESPACE = "outcome-journey-692";
const ALLOWED_MEMEX = "onboarding";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-692/acs/ac-${n}`;
const API_URL = process.env.E2E_API_URL ?? `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`;

const T_PAGE =
  "a member sees a measured step with a count from a real event and a step with no events; off the allow-list and as a non-member it is not found";

installAcEmission(test, import.meta.url, {
  [T_PAGE]: [AC(20), AC(5), AC(14), AC(11), AC(2)],
});

test.describe.configure({ timeout: 120_000 });

/** A real signed-in session for a new person: signup, then the email link's verify call. */
async function signedInPerson(request: APIRequestContext, email: string): Promise<string> {
  const { verificationToken } = await signupWithToken({ email, password: "correct-horse-battery-staple-9" });
  const verified = await request.post(`${API_URL}/api/auth/verify-email`, { data: { token: verificationToken } });
  expect(verified.ok(), `verify-email: ${verified.status()} ${await verified.text()}`).toBeTruthy();
  const { token } = (await verified.json()) as { token: string };
  expect(token).toBeTruthy();
  return token;
}

/** A coding agent signed in as `session`'s person, speaking real MCP. */
async function connectAgent(request: APIRequestContext, session: string) {
  const minted = await request.post(`${API_URL}/api/mcp/tokens`, {
    headers: { Authorization: `Bearer ${session}` },
    data: { label: "journey-139 agent" },
  });
  expect(minted.ok(), `mint MCP token: ${minted.status()} ${await minted.text()}`).toBeTruthy();
  const body = (await minted.json()) as { token?: string; rawToken?: string };
  const token = (body.token ?? body.rawToken) as string;
  expect(token).toMatch(/^mxt_/);
  let id = 0;
  const rpc = async (method: string, params: Record<string, unknown>) => {
    const res = await request.post(`${API_URL}/mcp`, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      data: { jsonrpc: "2.0", id: ++id, method, params },
    });
    expect(res.ok(), `MCP ${method}: ${res.status()}`).toBeTruthy();
    const text = await res.text();
    const line = text.split("\n").find((l) => l.startsWith("data: "));
    return line ? JSON.parse(line.slice(6)) : JSON.parse(text);
  };
  await rpc("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "claude-code", version: "1.0.0" },
  });
  return {
    measure: async (ref: string, measure: { eventKey: string; target: number; windowDays: number }) => {
      const reply = await rpc("tools/call", { name: "milestone", arguments: { verb: "measure", ref, measure } });
      expect(reply?.result?.isError, JSON.stringify(reply?.result ?? reply)).toBeFalsy();
    },
  };
}

test(T_PAGE, async ({ page, request, resources }) => {
  // ── The allowed Memex (fixed slug), owned by the dev user, with Milestones on.
  await cleanup({ namespaceSlugs: [ALLOWED_NAMESPACE] });
  resources.namespaceSlugs.push(ALLOWED_NAMESPACE);
  const org = await seedOrg({
    ownerEmail: DEV_EMAIL,
    slug: ALLOWED_NAMESPACE,
    name: "Outcome Journey Org",
    memexSlug: ALLOWED_MEMEX,
    memexName: "Onboarding",
  });
  expect(`${org.namespaceSlug}/${org.memexSlug}`).toBe(`${ALLOWED_NAMESPACE}/${ALLOWED_MEMEX}`);
  await setMilestonesEnabled(org.memexId, true);
  const outcome = await seedMilestone({
    memexId: org.memexId,
    title: "People get set up",
    tag: { kind: "new", value: `outcome-${resources.uniq}` },
    acs: ["A person verifies their email", "A person connects an agent"],
  });
  expect(outcome.acs).toHaveLength(2);
  const [verified, connected] = outcome.acs;

  // ── A Memex OFF the allow-list, where the dev user is a member and an Outcome with the same
  //    handle exists. Seeded before the first page load, so the app's session already lists it.
  const offList = await seedOrg({
    ownerEmail: DEV_EMAIL,
    slug: resources.slug("outcome-off-692"),
    name: "Off-list Org",
    memexName: "Off list",
  });
  await setMilestonesEnabled(offList.memexId, true);
  const offOutcome = await seedMilestone({
    memexId: offList.memexId,
    title: "Not on the list",
    tag: { kind: "new", value: `off-${resources.uniq}` },
    acs: ["Something happens"],
  });

  // ── A teammate, a member of the allowed Memex, whose agent gives both behaviours a
  //    measure through MCP.
  const teammateEmail = resources.email("outcome-teammate");
  const teammate = await signedInPerson(request, teammateEmail);
  await addOrgMember({ orgId: org.orgId, email: teammateEmail });
  const eventKeys = { verified: `j139.verified.${resources.uniq}`, connected: `j139.connected.${resources.uniq}` };
  const agent = await connectAgent(request, teammate);
  await agent.measure(verified!.ref, { eventKey: eventKeys.verified, target: 10, windowDays: 30 });
  await agent.measure(connected!.ref, { eventKey: eventKeys.connected, target: 5, windowDays: 30 });

  // ── A sending key from the real REST route, then one event through the real endpoint.
  const keyRes = await request.post(
    `${API_URL}/api/${org.namespaceSlug}/${org.memexSlug}/outcome-sending-keys`,
    { headers: { Authorization: `Bearer ${teammate}` }, data: { name: "journey-139 sender" } },
  );
  expect(keyRes.status(), await keyRes.text()).toBe(201);
  const { key } = (await keyRes.json()) as { key: string };
  expect(key.length).toBeGreaterThan(10);

  const sent = await request.post(`${API_URL}/api/outcome-events`, {
    headers: { Authorization: `Bearer ${key}` },
    data: {
      event_id: `j139-${resources.uniq}`,
      event_key: eventKeys.verified,
      subject: "hashed-subject-0001",
      occurred_at: new Date(Date.now() - 60_000).toISOString(),
    },
  });
  expect(sent.status(), await sent.text()).toBeLessThan(300);

  // ── The member opens the hidden page. The drain counts the event asynchronously, so reload
  //    until the measured step shows it (bounded).
  const pageUrl = tenantPath(org.namespaceSlug, org.memexSlug, `/measured-outcomes/${outcome.handle}`);
  const verifiedStep = page.locator(`[data-testid="outcome-step"][data-handle="${verified!.handle}"]`);
  const connectedStep = page.locator(`[data-testid="outcome-step"][data-handle="${connected!.handle}"]`);

  await expect(async () => {
    await page.goto(pageUrl, { waitUntil: "commit" });
    await expect(page.getByTestId("outcome-page")).toBeVisible({ timeout: 15_000 });
    await expect(verifiedStep.getByTestId("outcome-step-count-value")).toHaveText("1", { timeout: 2_000 });
  }).toPass({ timeout: 45_000, intervals: [1_000, 2_000, 3_000] });

  // Two steps, in criterion order.
  const steps = page.getByTestId("outcome-step");
  await expect(steps).toHaveCount(2);
  await expect(steps.nth(0)).toHaveAttribute("data-handle", verified!.handle);
  await expect(steps.nth(1)).toHaveAttribute("data-handle", connected!.handle);

  // The measured step: its count, people and events, and target.
  await expect(verifiedStep.getByTestId("outcome-step-people-events")).toHaveText("1 person · 1 event");
  await expect(verifiedStep.getByTestId("outcome-step-target")).toHaveText("10");
  await expect(verifiedStep.getByTestId("outcome-step-no-events")).toHaveCount(0);

  // The step with no events says so instead of showing a zero.
  await expect(connectedStep.getByTestId("outcome-step-no-events")).toBeVisible();
  await expect(connectedStep.getByTestId("outcome-step-count-value")).toHaveCount(0);

  // The one line saying the counts are not one group followed step to step.
  await expect(page.getByTestId("outcome-caveat")).toBeVisible();
  await expect(page.getByTestId("outcome-no-measures")).toHaveCount(0);
  await expect(page.getByTestId("outcome-page-not-found")).toHaveCount(0);

  // ── Off the allow-list: not found.
  await page.goto(tenantPath(offList.namespaceSlug, offList.memexSlug, `/measured-outcomes/${offOutcome.handle}`), {
    waitUntil: "commit",
  });
  await expect(page.getByTestId("outcome-page-not-found")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("outcome-page")).toHaveCount(0);

  // ── A non-member of the allowed Memex, even when the Memex is public and featured (so the
  //    app lets a signed-in non-member read it, as spec-500's Explore does): not found. The
  //    page mounts and the server read refuses (canWriteMemex, ac-11).
  await setMemexVisibility({ memexId: org.memexId, visibility: "public" });
  await setFeaturedDemo({ memexId: org.memexId, isFeaturedDemo: true });
  await clearOrgMemberships(DEV_EMAIL);
  await page.goto(pageUrl, { waitUntil: "commit" });
  await expect(page.getByTestId("outcome-page-not-found")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("outcome-page")).toHaveCount(0);
  await expect(page.getByTestId("outcome-step")).toHaveCount(0);
});
