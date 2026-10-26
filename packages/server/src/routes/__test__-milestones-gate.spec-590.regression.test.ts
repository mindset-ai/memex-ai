// spec-590 t-18 — the milestone seeding endpoints sit behind the same env gate as the
// rest of the e2e test surface: app.ts mounts routes/__test__.ts at /api/__test__ only
// when MEMEX_ANTHROPIC_FAKE === "1" (spec-172 ac-9). A production-mode boot must not
// expose any of them — a seed that switches Milestones on, or creates, starts and ranks
// milestones, would otherwise be an unauthenticated write path into any Memex.
//
// Same technique as __regression__/test-router-env-gate.regression.test.ts: app.ts
// reads the flag at module load, so each posture re-imports the app after
// vi.resetModules(). The posture with the gate open proves each path is a real route
// (it answers 400 to an empty body), so the 404s are the gate and not a typo.
//
// UNTAGGED on purpose: t-18 serves no AC; spec-172 ac-9 is already carried by the
// router-wide gate test.

import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";

const originalFake = process.env.MEMEX_ANTHROPIC_FAKE;

async function buildApp(value: string | undefined) {
  if (value === undefined) delete process.env.MEMEX_ANTHROPIC_FAKE;
  else process.env.MEMEX_ANTHROPIC_FAKE = value;
  vi.resetModules();
  const mod = await import("../app.js");
  return mod.app;
}

beforeEach(() => {
  vi.resetModules();
});

afterAll(() => {
  if (originalFake === undefined) delete process.env.MEMEX_ANTHROPIC_FAKE;
  else process.env.MEMEX_ANTHROPIC_FAKE = originalFake;
  vi.resetModules();
});

const WRITES = [
  "/set-milestones-enabled",
  "/seed-milestone",
  "/tag-specs-into-milestone",
  "/start-milestone",
  "/rank-milestones",
  "/reorder-milestone-specs",
];
const READS = ["/milestone", "/milestones"];

const postEmpty = (app: Awaited<ReturnType<typeof buildApp>>, path: string) =>
  app.request(`/api/__test__${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });

// Each case re-imports the whole app from a reset module registry; a cold import on a
// loaded machine takes longer than the default per-test budget.
describe("spec-590 t-18: the milestone seeding endpoints are env-gated", { timeout: 120_000 }, () => {
  it("are absent (404) on a production-mode boot, with MEMEX_ANTHROPIC_FAKE unset", async () => {
    const app = await buildApp(undefined);
    for (const path of WRITES) {
      expect((await postEmpty(app, path)).status, `POST ${path}`).toBe(404);
    }
    for (const path of READS) {
      expect((await app.request(`/api/__test__${path}`)).status, `GET ${path}`).toBe(404);
    }
  });

  it("are absent when the flag holds anything but '1'", async () => {
    const app = await buildApp("true");
    for (const path of WRITES) {
      expect((await postEmpty(app, path)).status, `POST ${path}`).toBe(404);
    }
    for (const path of READS) {
      expect((await app.request(`/api/__test__${path}`)).status, `GET ${path}`).toBe(404);
    }
  });

  it("are mounted with MEMEX_ANTHROPIC_FAKE=1, refusing an empty body with 400", async () => {
    const app = await buildApp("1");
    for (const path of WRITES) {
      expect((await postEmpty(app, path)).status, `POST ${path}`).toBe(400);
    }
    for (const path of READS) {
      expect((await app.request(`/api/__test__${path}`)).status, `GET ${path}`).toBe(400);
    }
  });
});
