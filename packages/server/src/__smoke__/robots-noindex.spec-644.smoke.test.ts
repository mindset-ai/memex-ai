// spec-644 (ac-4, ac-1, ac-2, ac-3) — post-deploy smoke: after every deploy, int
// carries the noindex signal on both backends and prod carries none.
//
//   SMOKE_ENV=int  → GET / has <meta name="robots" content="noindex, nofollow">;
//                    /api/health has X-Robots-Tag: noindex, nofollow.
//   SMOKE_ENV=prod → neither, anywhere (the inverse bug would deindex the product).
//   SMOKE_ENV unset → skipped (unknown target; nothing to assert either way).

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { SMOKE_BASE_URL, SMOKE_ENV } from "./smoke-env.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-644/acs/ac-${n}`;
const ROBOTS_META = /<meta\s+name="robots"\s+content="noindex, nofollow"/i;

describe.skipIf(SMOKE_ENV !== "int")(`robots noindex present @ ${SMOKE_BASE_URL} (int)`, () => {
  it("GET / → SPA index.html carries the noindex robots meta", async () => {
    tagAc(AC(4));
    tagAc(AC(1));
    const res = await fetch(`${SMOKE_BASE_URL}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(ROBOTS_META);
  });

  it("GET /api/health → X-Robots-Tag: noindex, nofollow", async () => {
    tagAc(AC(4));
    tagAc(AC(2));
    const res = await fetch(`${SMOKE_BASE_URL}/api/health`);
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });
});

describe.skipIf(SMOKE_ENV !== "prod")(`robots noindex absent @ ${SMOKE_BASE_URL} (prod)`, () => {
  it("GET / → SPA index.html has no robots meta", async () => {
    tagAc(AC(4));
    tagAc(AC(3));
    const res = await fetch(`${SMOKE_BASE_URL}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toMatch(/name="robots"/i);
  });

  it("GET /api/health → no X-Robots-Tag", async () => {
    tagAc(AC(4));
    tagAc(AC(3));
    const res = await fetch(`${SMOKE_BASE_URL}/api/health`);
    expect(res.headers.get("x-robots-tag")).toBeNull();
  });
});
