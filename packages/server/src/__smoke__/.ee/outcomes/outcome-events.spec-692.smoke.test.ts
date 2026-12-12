// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 (std-17) — after a deploy, the Outcome events endpoint takes an event and
// keeps it, over real HTTP against the deployed host.
//
// It needs an Outcome events sending key for a smoke Memex where an active behaviour
// measures SMOKE_OUTCOME_EVENT_KEY. Without both it skips VISIBLY (skipped is not passed).
// The read-back is the endpoint's own: the second send of the same event_id answers
// `duplicate: true` only if the first was stored. (The counts read over HTTP arrives with
// the Outcome page, spec-692 t-4.) The keyless refusal runs on every deploy: it proves the
// route is mounted and checks the key before anything else.
//
// Imports only smoke-env and @memex/shared: a smoke file must load with no database.

import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { SMOKE_BASE_URL } from "../../smoke-env.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-692/acs/ac-${n}`;
const KEY = process.env.SMOKE_OUTCOME_EVENTS_KEY ?? "";
const EVENT_KEY = process.env.SMOKE_OUTCOME_EVENT_KEY ?? "";

const send = (body: unknown, key?: string) =>
  fetch(`${SMOKE_BASE_URL}/api/outcome-events`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(body),
  });

describe(`Outcome events smoke @ ${SMOKE_BASE_URL}`, () => {
  it("refuses a call with no key as unknown_key (the route is mounted)", async () => {
    tagAc(AC(15));
    const res = await send({});
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ reason: "unknown_key" });
  });

  it.skipIf(!KEY || !EVENT_KEY)("accepts one event and keeps it: the same id again is a duplicate", async () => {
    tagAc(AC(2));
    const event = {
      event_id: `smoke-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      event_key: EVENT_KEY,
      subject: "smoke-subject",
      occurred_at: new Date().toISOString(),
    };
    const first = await send(event, KEY);
    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ accepted: true, duplicate: false });
    const again = await send(event, KEY);
    expect(again.status).toBe(202);
    expect(await again.json()).toEqual({ accepted: true, duplicate: true });
  });
});
