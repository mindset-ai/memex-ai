// spec-591 t-9 — the sign-off and Done seeding endpoints sit behind the same env gate as
// the rest of the e2e test surface: app.ts mounts routes/__test__.ts at /api/__test__
// only when MEMEX_ANTHROPIC_FAKE === "1" (spec-172 ac-9). A production-mode boot must not
// expose any of them: a seed that signs off, accepts ACs on a person's behalf and marks a
// milestone Done would otherwise be an unauthenticated write path into any Memex.
//
// Same technique as __test__-milestones-gate.spec-590.regression.test.ts: app.ts reads
// the flag at module load, so each posture re-imports the app after vi.resetModules().
// The posture with the gate open proves each path is a real route (it answers 400 to an
// empty body or query), so the 404s are the gate and not a typo.
//
// UNTAGGED on purpose: t-9 serves no AC; spec-172 ac-9 is already carried by the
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

const WRITES = ["/seed-milestone-signoff-scenario", "/seed-milestone-ready-for-done", "/seed-done-milestone"];
const READS = ["/milestone-mark-done-check"];

type App = Awaited<ReturnType<typeof buildApp>>;

const postEmpty = (app: App, path: string) =>
  app.request(`/api/__test__${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });

async function statuses(app: App): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const path of WRITES) out[`POST ${path}`] = (await postEmpty(app, path)).status;
  for (const path of READS) out[`GET ${path}`] = (await app.request(`/api/__test__${path}`)).status;
  return out;
}

const every = (status: number) =>
  Object.fromEntries([...WRITES.map((p) => `POST ${p}`), ...READS.map((p) => `GET ${p}`)].map((k) => [k, status]));

// Each case re-imports the whole app from a reset module registry; a cold import on a
// loaded machine takes longer than the default per-test budget.
describe("spec-591 t-9: the sign-off and Done seeding endpoints are env-gated", { timeout: 120_000 }, () => {
  it("are absent (404) on a production-mode boot, with MEMEX_ANTHROPIC_FAKE unset", async () => {
    expect(await statuses(await buildApp(undefined))).toEqual(every(404));
  });

  it("are absent when the flag holds anything but '1'", async () => {
    expect(await statuses(await buildApp("true"))).toEqual(every(404));
  });

  it("are mounted with MEMEX_ANTHROPIC_FAKE=1, refusing an empty body or query with 400", async () => {
    expect(await statuses(await buildApp("1"))).toEqual(every(400));
  });
});
