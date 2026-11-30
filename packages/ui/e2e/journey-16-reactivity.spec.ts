// Wave 1 reactivity journeys (doc-16 t-15). Each test exercises the path
// described in the Spec's §6 testing plan:
//   - doc-narrative-reactive: section edit propagates Tab A → Tab B.
//   - decision-reactive-via-mcp: decision resolution via API surface reaches
//     the open Spec's decision panel in a connected tab.
//   - task-reactive-via-agent: new task created via API surface reaches the
//     open Spec's task panel in a connected tab.
//   - reconnect-refetch: SSE stream is aborted; reconnect triggers a refetch
//     even before the new connection receives any event.
//
// Re-based off the raw-SQL reactivity fixture (dec-2): the tenant + docs are now
// seeded through the test-only HTTP surface (real services → bus emissions
// [per std-8]), and navigation is path-based [per std-2]. The test bodies keep
// their `resources.seedTenant/seedSpec/seedStandard` + `tenantPath(tenant, …)` /
// `tenantApiUrl(tenant, …)` call shape via the thin local adapters below, which
// wrap helpers/retained.ts — so the journey re-bases without rewriting every
// call site. The per-test fixture (helpers/index.js) resets the dev-user
// baseline; seeded namespaces are tracked via `resources.slug(...)` for cleanup.

import { test as base, expect, markEmailVerified, bareUrl, DEV_EMAIL } from "./helpers/index.js";
import {
  seedOrgTenant,
  seedSpec as seedSpecHttp,
  seedStandard as seedStandardHttp,
  tenantApiUrl as tenantApiUrlBase,
  type SeededOrgTenant,
} from "./helpers/retained.js";

interface ReactivityTenant extends SeededOrgTenant {
  namespaceSlug: string;
  memexSlug: string;
}

interface SeededDoc {
  docId: string;
  handle: string;
  sectionId: string;
}

interface ReactivityResources {
  slug: (prefix: string) => string;
  seedTenant: (prefix: string) => Promise<ReactivityTenant>;
  seedSpec: (memexId: string, title: string, purpose?: string) => Promise<SeededDoc>;
  seedStandard: (memexId: string, title: string, body?: string) => Promise<SeededDoc>;
}

// Extend the foundation `test` fixture with the reactivity-shaped `resources`
// surface the test bodies expect. The underlying foundation fixture (renamed
// `baseResources` here) still owns dev-user baseline reset + namespace cleanup.
const test = base.extend<{ react: ReactivityResources }>({
  react: async ({ resources }, use) => {
    const react: ReactivityResources = {
      slug: (prefix) => resources.slug(prefix),
      seedTenant: async (prefix) => {
        const slug = resources.slug(prefix);
        const t = await seedOrgTenant({ slug });
        return { ...t, namespaceSlug: t.namespaceSlug, memexSlug: t.memexSlug };
      },
      seedSpec: (memexId, title, purpose = "Spec purpose.") =>
        seedSpecHttp({ memexId, title, purpose }),
      seedStandard: (memexId, title, body = "A rule.") =>
        seedStandardHttp({ memexId, title, body }),
    };
    await use(react);
  },
});

function tenantPath(tenant: ReactivityTenant, suffix: string = ""): string {
  // Route through the shared bareUrl so the port-override chain lives in ONE place.
  const clean = suffix.replace(/^\//, "");
  return bareUrl(`/${tenant.namespaceSlug}/${tenant.memexSlug}${clean ? "/" + clean : ""}`);
}

function tenantApiUrl(tenant: ReactivityTenant, suffix: string): string {
  return tenantApiUrlBase(tenant.namespaceSlug, tenant.memexSlug, suffix);
}

export { expect };

test.describe("doc-16 Wave 1 reactivity journeys", () => {
  test("doc-narrative-reactive: section edit in Tab A propagates to Tab B", async ({
    browser,
    react,
  }) => {
    const tenant = await react.seedTenant("react-narr");
    const spec = await react.seedSpec(
      tenant.memexId,
      "Reactive narrative",
      "Initial overview content.",
    );

    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const tabA = await ctxA.newPage();
    const tabB = await ctxB.newPage();

    await tabA.goto(tenantPath(tenant, `docs/${spec.docId}`));
    await tabB.goto(tenantPath(tenant, `docs/${spec.docId}`));

    await expect(tabA.getByText("Initial overview content.").first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(tabB.getByText("Initial overview content.").first()).toBeVisible({
      timeout: 15_000,
    });

    // Edit via API from tab A's request context — covers the canonical
    // mutate() → bus → SSE → useDocChangeStream → refetch path without
    // depending on the section editor's exact DOM affordances.
    const updateResp = await tabA.request.post(
      tenantApiUrl(tenant, `docs/sections/${spec.sectionId}`),
      {
        data: { content: "REACTIVE narrative updated content." },
        headers: { "Content-Type": "application/json" },
      },
    );
    expect(updateResp.ok()).toBeTruthy();

    // Tab B should pick up the change via SSE → useDocChangeStream → refetch.
    // 200ms debounce + network round-trip — generous timeout protects against CI flake.
    await expect(tabB.getByText("REACTIVE narrative updated content.").first()).toBeVisible({
      timeout: 15_000,
    });

    await ctxA.close();
    await ctxB.close();
  });

  test("decision-reactive-via-mcp: resolving a decision via API updates the open Spec's decisions panel", async ({
    browser,
    react,
  }) => {
    const tenant = await react.seedTenant("react-dec");
    const spec = await react.seedSpec(
      tenant.memexId,
      "Reactive decisions",
      "Spec with decisions.",
    );

    // Seed one open decision via the REST surface so the response carries the
    // server-generated decision UUID. The decision's `created` event is for the
    // setup phase; the actual assertion is on the `updated` event from resolve.
    const ctxSeed = await browser.newContext();
    const seedPage = await ctxSeed.newPage();
    const createResp = await seedPage.request.post(
      tenantApiUrl(tenant, `decisions/doc/${spec.docId}`),
      {
        data: { title: "Which DB?", context: "Latency-sensitive workload." },
        headers: { "Content-Type": "application/json" },
      },
    );
    expect(createResp.ok()).toBeTruthy();
    const decision = await createResp.json();
    await ctxSeed.close();

    const ctx = await browser.newContext();
    const tab = await ctx.newPage();
    await tab.goto(tenantPath(tenant, `docs/${spec.docId}`));
    // The Spec page reads as one document: the decision is a card under Decisions.
    const card = tab.getByTestId("spec-page").locator(`#dec-${decision.seq}`);
    await expect(card).toContainText("Which DB?", { timeout: 15_000 });
    await expect(card).toContainText("Needs a decision");

    // Resolve the decision via the REST surface (the MCP `resolve_decision`
    // tool calls the same service function — the bus emission is identical).
    const resolveResp = await tab.request.post(
      tenantApiUrl(tenant, `decisions/${decision.id}/resolve`),
      {
        data: { resolution: "Postgres it is." },
        headers: { "Content-Type": "application/json" },
      },
    );
    expect(resolveResp.ok()).toBeTruthy();

    // The open card reflects the resolved state via SSE refetch: decided, with the
    // resolution as its reason.
    await expect(card).toContainText("Decided", { timeout: 15_000 });
    await expect(card).toContainText("Postgres it is.", { timeout: 15_000 });

    await ctx.close();
  });

  test("task-reactive-via-agent: a new task created via API appears in the open Spec's task panel", async ({
    browser,
    react,
  }) => {
    const tenant = await react.seedTenant("react-task");
    const spec = await react.seedSpec(
      tenant.memexId,
      "Reactive tasks",
      "Spec with tasks.",
    );

    const ctx = await browser.newContext();
    const tab = await ctx.newPage();
    await tab.goto(tenantPath(tenant, `docs/${spec.docId}`));
    // Wait for the page to mount; tasks are listed in the page's Tasks section.
    await expect(tab.getByText("Reactive tasks").first()).toBeVisible({ timeout: 15_000 });
    const tasks = tab.getByTestId("spec-page").locator("#tasks");
    await expect(tasks).toBeVisible();

    // Create a task via the REST surface (the agent's `create_task` tool calls
    // the same `services/tasks.ts::createTask` function — the bus emission is identical).
    const taskTitle = `REACTIVE-TASK-${Date.now()}`;
    const createResp = await tab.request.post(
      tenantApiUrl(tenant, `tasks/doc/${spec.docId}`),
      {
        data: { title: taskTitle, description: "Created externally; tab should see it." },
        headers: { "Content-Type": "application/json" },
      },
    );
    expect(createResp.ok()).toBeTruthy();

    // Task should appear in the Tasks section without a manual refresh.
    await expect(tasks.getByText(taskTitle).first()).toBeVisible({ timeout: 15_000 });

    await ctx.close();
  });

  test("reconnect-refetch: SSE stream re-establishment triggers a refetch even with no event on the new connection", async ({
    browser,
    react,
  }) => {
    const tenant = await react.seedTenant("react-recon");
    const spec = await react.seedSpec(
      tenant.memexId,
      "Reactive reconnect",
      "Initial reconnect-test content.",
    );

    const ctx = await browser.newContext();
    const tab = await ctx.newPage();

    // 1. Allow the FIRST SSE connect to succeed so the hook flips
    //    `hasConnectedBefore` to true. Per dec-4 the refetch only fires on
    //    *re-establishment*, not first connect — so we need a clean first.
    await tab.goto(tenantPath(tenant, `docs/${spec.docId}`));
    await expect(tab.getByText("Initial reconnect-test content.").first()).toBeVisible({
      timeout: 15_000,
    });

    // Give the SSE its `ready` handshake + a small grace window so the
    // listener is fully wired before we drop network.
    await tab.waitForTimeout(500);

    // 2. Drop network. context.setOffline kills the open stream (reader.read
    //    rejects), so the hook exits the while loop and enters retry mode.
    await ctx.setOffline(true);

    // 3. Mutate while the tab can't observe events. The API request goes
    //    through Playwright's APIRequestContext, which bypasses the browser's
    //    offline mode — so the write actually lands.
    const updateResp = await tab.request.post(
      tenantApiUrl(tenant, `docs/sections/${spec.sectionId}`),
      {
        data: { content: "RECONNECT updated while disconnected." },
        headers: { "Content-Type": "application/json" },
      },
    );
    expect(updateResp.ok()).toBeTruthy();

    // Confirm the tab still shows the stale content (network down, no event
    // delivered to this client).
    await tab.waitForTimeout(500);
    await expect(tab.getByText("Initial reconnect-test content.").first()).toBeVisible();

    // 4. Restore network. The hook's exponential-backoff retry will succeed
    //    on the next attempt and — because hasConnectedBefore is true — the
    //    dec-4 reconnect-refetch rule fires a refetch the moment the new
    //    stream re-establishes, even before any event arrives on it.
    await ctx.setOffline(false);

    await expect(tab.getByText("RECONNECT updated while disconnected.").first()).toBeVisible({
      timeout: 30_000,
    });

    await ctx.close();
  });

  // Wave 2 — standards drift surfaces. The DriftInbox subscribes to the
  // per-Memex SSE stream; a `drift`-typed comment created in another tab (or
  // via MCP / agent) should bump the inbox in real time. The Wave 2 commit
  // also added a dedicated `standard_drift.created` emit so the StandardList
  // aggregate count can react without parsing comment payloads.
  test("drift-count-reactive: flagging drift on a standard section bumps the open Drift Inbox", async ({
    browser,
    react,
  }) => {
    const tenant = await react.seedTenant("react-drift");
    const standard = await react.seedStandard(
      tenant.memexId,
      "Reactive standard",
      "A rule.",
    );

    const ctx = await browser.newContext();
    const tab = await ctx.newPage();
    // spec-648: the Drift Inbox is the Inbox's Drift tab. Everyone, because the drift
    // flagged below is assigned to nobody (the default shows the viewer's own items).
    // The page's per-Memex stream must be subscribed before the drift is flagged: the
    // first connect does not refetch (doc-16 dec-4), so an event that lands between the
    // initial fetch and the subscription is never seen. The server subscribes before it
    // answers, so the response arriving is the signal.
    const streamOpen = tab.waitForResponse((res) => /\/docs\/events\?include=mutations/.test(res.url()));
    await tab.goto(tenantPath(tenant, "inbox?tab=drift&scope=everyone"));
    await streamOpen;

    // Fresh inbox — no drift items yet.
    await expect(tab.getByRole("heading", { name: "Inbox" }).first()).toBeVisible({
      timeout: 15_000,
    });

    // Flag drift on the standard's section via the comment REST surface
    // (type='drift'). addComment fires comment.created on the bus; the
    // DriftInbox refetches on every per-Memex event and re-counts open
    // drift+plan_revision rows.
    const driftBody = `drift-observation-${Date.now()}`;
    const flagResp = await tab.request.post(
      tenantApiUrl(tenant, `comments/section/${standard.sectionId}`),
      {
        data: {
          authorName: "E2E Reactivity",
          content: driftBody,
          type: "drift",
          source: "agent",
        },
        headers: { "Content-Type": "application/json" },
      },
    );
    expect(flagResp.ok()).toBeTruthy();

    // The drift observation should appear in the inbox without a manual refresh.
    await expect(tab.getByText(driftBody).first()).toBeVisible({ timeout: 15_000 });

    await ctx.close();
  });

  // Wave 3 — MemexSwitcher reactivity. When the signed-in user creates a new
  // org WITH a memex from another channel, the AuthContext receives the
  // user-scoped memex.created event on /api/me/events (filtered by userId),
  // refetches /api/auth/me, and the open switcher dropdown reflects the new
  // org without a page reload.
  //
  // Resolved (spec-172 issue-3): the original test created a BARE org and
  // expected it in the dropdown — but /api/me/events delivery was never the
  // gap. Per doc-19 dec-1 org creation makes no Memex, and the session's
  // membership list (services/users.ts#listMemberships) inner-joins memexes,
  // so a memex-less org contributes no membership row BY DESIGN: the switcher
  // lists places you can go (memexes), and an empty org appears in Manage
  // Orgs, not the switcher — reload or no reload. The reactive behaviour the
  // product actually has is asserted here: org + memex created via the real
  // REST surface → memex.created (userId-scoped) → session refetch → the new
  // org surfaces in the still-open dropdown.
  test("memex-switcher-reactive: a new org+memex surfaces in the open MemexSwitcher dropdown", async ({
    browser,
    react,
  }) => {
    const tenant = await react.seedTenant("react-mxsw");

    const ctx = await browser.newContext();
    const tab = await ctx.newPage();
    await tab.goto(tenantPath(tenant, "specs"));

    // Wait for the switcher trigger to appear (it sits in the header and
    // shows the current tenant's name).
    await expect(tab.getByTitle("Switch Memex").first()).toBeVisible({ timeout: 15_000 });
    await tab.getByTitle("Switch Memex").first().click();

    // Initial state: one org membership in the dropdown (the seeded tenant).
    await expect(tab.getByText("Your orgs").first()).toBeVisible();

    // Create a new org via the REST surface. /api/orgs (createOrgForUser)
    // rejects an unverified owner; the dev-user bypass mints dev@memex.ai
    // without emailVerifiedAt. Verify it through the test surface before the
    // create (Postmark never contacted).
    await markEmailVerified(DEV_EMAIL);
    const newOrgSlug = `react-mxsw-new-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 6)}`.toLowerCase();
    const apiBase =
      process.env.E2E_API_URL ??
      `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`;
    const createResp = await tab.request.post(`${apiBase}/api/orgs`, {
      data: { slug: newOrgSlug, name: `New Org ${newOrgSlug}` },
      headers: { "Content-Type": "application/json" },
    });
    expect(createResp.ok()).toBeTruthy();
    const { org } = (await createResp.json()) as { org: { namespaceId: string } };

    // A bare org renders in Manage Orgs, not the switcher (no memex → no
    // membership row). Create a memex inside it via the real REST surface —
    // createMemex emits memex.created with userId set [per std-8], which is
    // the event that wakes the user stream.
    const memexResp = await tab.request.post(
      `${apiBase}/api/namespaces/${org.namespaceId}/memexes`,
      {
        data: { slug: "main" },
        headers: { "Content-Type": "application/json" },
      }
    );
    expect(memexResp.ok()).toBeTruthy();

    // The new org's name should appear in the dropdown without a manual
    // reload. AuthContext refetched the session via the user-events SSE; the
    // switcher reads `session.memberships` and re-renders.
    await expect(tab.getByText(`New Org ${newOrgSlug}`).first()).toBeVisible({
      timeout: 15_000,
    });

    await ctx.close();
  });

  // Wave 3 — Share modal reactivity. When a share token is revoked from
  // another channel, the open ShareModal subscribes to the per-doc SSE
  // stream and refetches its token list, so the revoked link disappears
  // without a manual reload.
  test("share-token-reactive: revoking a share token elsewhere removes it from the open ShareModal", async ({
    browser,
    react,
  }) => {
    const tenant = await react.seedTenant("react-share");
    const spec = await react.seedSpec(
      tenant.memexId,
      "Reactive share",
      "Spec for share reactivity.",
    );

    const ctx = await browser.newContext();
    const tab = await ctx.newPage();
    // The ShareModal (guest share links) opens from the Spec's card menu on the Specs
    // board; the Spec page's own Share button only copies the page link.
    await tab.addInitScript(() => window.localStorage.setItem("memex:specs:view", "board"));
    await tab.goto(tenantPath(tenant, "specs"));
    const card = tab.getByTestId("spec-card").filter({ hasText: "Reactive share" });
    await expect(card).toBeVisible({ timeout: 15_000 });

    // Create a share token via REST so the modal has something to show.
    const createResp = await tab.request.post(
      tenantApiUrl(tenant, `docs/${spec.docId}/share`),
      { data: {}, headers: { "Content-Type": "application/json" } },
    );
    expect(createResp.ok()).toBeTruthy();
    const share = (await createResp.json()) as { id: string; token: string };

    await card.getByRole("button", { name: "Actions for Reactive share" }).click();
    await tab.getByRole("menuitem", { name: "Share", exact: true }).click();
    await expect(tab.getByRole("heading", { name: "Share this document" })).toBeVisible({
      timeout: 5_000,
    });

    // The just-created token should appear in the list. Match the share URL
    // suffix since the modal renders the full bareDomainUrl.
    await expect(tab.getByText(new RegExp(`/share/${share.token}`)).first()).toBeVisible({
      timeout: 15_000,
    });

    // Give the modal's useDocChangeStream a moment to establish the SSE
    // connection so the upcoming revoke's bus event isn't lost.
    await tab.waitForTimeout(400);

    // Revoke the token from a separate channel — the open modal should
    // refetch via useDocChangeStream when share_token.updated fires.
    const revokeResp = await tab.request.delete(
      tenantApiUrl(tenant, `docs/shares/${share.id}`),
    );
    expect(revokeResp.ok()).toBeTruthy();

    // Modal renders "No active share links" once the revoked token drops off.
    await expect(
      tab.getByText("No active share links. Click \"New share link\" to create one."),
    ).toBeVisible({ timeout: 15_000 });

    await ctx.close();
  });
});
