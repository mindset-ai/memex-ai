// spec-634 ac-14 — the docs API reports a seeded default Standard as `memexDefault`, so the
// Standards list and page can say "Memex default" instead of "unattributed". A Standard a
// person created is not claimed, even with a default's title.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { inArray } from "drizzle-orm";

// Dev-mode auth, so app.request() reaches session-gated routes as the dev admin.
vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "";
  return undefined;
});

import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, facets, memexes } from "../db/schema.js";
import { app } from "../app.js";
import { DEFAULT_STANDARDS } from "../db/default-standards.fixture.js";
import { seedDefaultFacetsForOwner } from "../services/default-facets.js";
import { seedMissingDefaultStandards } from "../services/default-standards.js";
import { createDocDraft } from "../services/documents.js";
import { ownerForMemex } from "../services/shared/memex-ownership.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { upsertUserByEmail } from "../services/users.js";

const AC = "mindset-prod/memex-building-itself/specs/spec-634/acs/ac-14";

let memexId: string;
let base: string;

beforeAll(async () => {
  const made = await makeTestMemexWithDevAdmin("s634-md");
  memexId = made.memexId;
  base = `/api/${made.slug}/main`;
  await seedDefaultFacetsForOwner((await ownerForMemex(memexId))!);
  await seedMissingDefaultStandards(memexId);
  const person = await upsertUserByEmail("dev@memex.ai");
  // A person's own Standard that happens to share a default's title.
  await createDocDraft(memexId, DEFAULT_STANDARDS[0].title, "", "standard", undefined, undefined, person.id);
  await createDocDraft(memexId, "Our own rule", "", "standard", undefined, undefined, person.id);
});

afterAll(async () => {
  await db.delete(documents).where(inArray(documents.memexId, [memexId])).catch(() => {});
  const owner = await ownerForMemex(memexId);
  if (owner) await db.delete(facets).where(inArray(facets.ownerId, [owner.ownerId])).catch(() => {});
  await db.delete(memexes).where(inArray(memexes.id, [memexId])).catch(() => {});
});

const get = (path: string) => app.request(`${base}${path}`, { headers: { Host: "memex.ai" } });

type Row = { id: string; title: string; memexDefault: boolean; creator: unknown };

describe("spec-634: memexDefault on the docs API", () => {
  it("marks the seeded defaults on the Standards list and nothing a person created", async () => {
    tagAc(AC);
    const res = await get("/docs?type=standard&include=driftCount,tags");
    expect(res.status).toBe(200);
    const rows = (await res.json()) as Row[];
    expect(rows).toHaveLength(DEFAULT_STANDARDS.length + 2);
    const defaults = rows.filter((r) => r.memexDefault);
    expect(defaults.map((r) => r.title).sort()).toEqual(DEFAULT_STANDARDS.map((s) => s.title).sort());
    expect(defaults.every((r) => r.creator === null)).toBe(true);
    expect(rows.filter((r) => !r.memexDefault).every((r) => r.creator !== null)).toBe(true);
  });

  it("marks a seeded default on the single-Standard read", async () => {
    tagAc(AC);
    const list = (await (await get("/docs?type=standard")).json()) as Row[];
    const seeded = list.find((r) => r.memexDefault)!;
    const own = list.find((r) => r.title === "Our own rule")!;
    expect(((await (await get(`/docs/${seeded.id}`)).json()) as Row).memexDefault).toBe(true);
    expect(((await (await get(`/docs/${own.id}`)).json()) as Row).memexDefault).toBe(false);
  });
});
