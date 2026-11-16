// spec-583 t-1 — the schema an in-place AC revision needs (dec-5 points 2, 7, 8).
//
// Two additions, nothing else:
//   • `acs.statement_changed_at` — stamped when a supersession is accepted IN PLACE.
//     Nullable, no default, NO BACKFILL: every criterion that exists today has never
//     been revised, so NULL is the true value, not a placeholder.
//   • the `ac_statement_revised` lifecycle-event kind — the permanent record of a
//     revision, which no longer shows up as a status change.
//
// ac-15 is the claim that matters here: shipping this migration changes NOTHING a
// reader sees for an existing criterion. The schema introspection proves the column
// arrived without a default (a default would silently "revise" every row); the state
// fixtures prove the four states a criterion can hold today still read as before.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { acs, memexes, namespaces, specLifecycleEvents } from "../db/schema.js";
import { createAc, listAcsForBriefWithVerification, setAcAcceptance } from "./acs.js";
import { createDocDraft } from "./documents.js";
import { recordLifecycleEvent } from "./lifecycle-journal.js";
import { makeTestMemex, seedTestEvent } from "./test-helpers.js";

const AC_15 = "mindset-prod/memex-building-itself/specs/spec-583/acs/ac-15";

let memexId: string;
let briefId: string;
let refPrefix: string;

beforeAll(async () => {
  memexId = await makeTestMemex("rev583");
  const doc = await createDocDraft(memexId, "revision schema", "spec-583 t-1 fixture", "spec");
  briefId = doc.id;
  const [row] = (await db.execute(sql`
    SELECT ns.slug AS ns, mx.slug AS mx
    FROM memexes mx JOIN namespaces ns ON ns.id = mx.namespace_id
    WHERE mx.id = ${memexId}
  `)) as unknown as Array<{ ns: string; mx: string }>;
  refPrefix = `${row!.ns}/${row!.mx}/specs/${doc.handle}/acs/ac-`;
});

afterAll(async () => {
  await db.delete(specLifecycleEvents).where(eq(specLifecycleEvents.memexId, memexId));
  const [row] = await db
    .select({ namespaceId: memexes.namespaceId })
    .from(memexes)
    .where(eq(memexes.id, memexId))
    .limit(1);
  if (row) await db.delete(namespaces).where(eq(namespaces.id, row.namespaceId));
});

describe("spec-583 t-1 — acs.statement_changed_at", () => {
  it("exists as a nullable column with no default, and a new criterion starts NULL", async () => {
    tagAc(AC_15);

    // Introspect the migrated table, not the Drizzle model: the claim is about what
    // shipped, and a model can drift from it.
    const cols = (await db.execute(sql`
      SELECT is_nullable, column_default, data_type
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'acs'
        AND column_name = 'statement_changed_at'
    `)) as unknown as Array<{ is_nullable: string; column_default: string | null; data_type: string }>;

    expect(cols).toHaveLength(1);
    expect(cols[0]!.is_nullable).toBe("YES");
    // A default would stamp every row as "revised" the moment it is read.
    expect(cols[0]!.column_default).toBeNull();
    expect(cols[0]!.data_type).toBe("timestamp with time zone");

    const ac = await createAc({ memexId, briefId, kind: "implementation", statement: "fresh" });
    const [stored] = await db.select().from(acs).where(eq(acs.id, ac.id));
    expect(stored!.statementChangedAt).toBeNull();
  });

  it("leaves every state a never-revised criterion can hold reading exactly as before", async () => {
    tagAc(AC_15);

    const untested = await createAc({ memexId, briefId, kind: "implementation", statement: "u" });
    const passing = await createAc({ memexId, briefId, kind: "implementation", statement: "p" });
    const failing = await createAc({ memexId, briefId, kind: "implementation", statement: "f" });
    const accepted = await createAc({ memexId, briefId, kind: "implementation", statement: "a" });

    await seedTestEvent({ subjectRef: `${refPrefix}${passing.seq}`, status: "pass", testIdentifier: "t › p" });
    await seedTestEvent({ subjectRef: `${refPrefix}${failing.seq}`, status: "fail", testIdentifier: "t › f" });
    await setAcAcceptance(memexId, accepted.id, "fixture reviewer");

    const rows = await listAcsForBriefWithVerification(memexId, briefId);
    const stateOf = (id: string) => rows.find((r) => r.ac.id === id)?.verificationState;

    expect(stateOf(untested.id)).toBe("untested");
    expect(stateOf(passing.id)).toBe("verified");
    expect(stateOf(failing.id)).toBe("failing");
    expect(stateOf(accepted.id)).toBe("accepted");
  });
});

describe("spec-583 t-1 — the ac_statement_revised journal kind", () => {
  it("is accepted by the journal's CHECK, while an unknown kind is still refused", async () => {
    const ac = await createAc({ memexId, briefId, kind: "implementation", statement: "j" });

    const row = await recordLifecycleEvent({
      memexId,
      briefId,
      acId: ac.id,
      kind: "ac_statement_revised",
      reason: "Revised in place under dec-1 by accepting proposal c-1.",
      channel: "server",
    });
    expect(row.kind).toBe("ac_statement_revised");

    // Positive control on the constraint itself: if the CHECK had been dropped
    // rather than widened, the insert above would pass for the wrong reason.
    // Drizzle wraps the driver error ("Failed query: …"); the constraint name lives
    // on its cause, so read it there rather than matching the wrapper's message.
    const refusal = await db
      .execute(sql`
        INSERT INTO spec_lifecycle_events (memex_id, kind, reason, channel)
        VALUES (${memexId}, 'not_a_kind', 'x', 'server')
      `)
      .then(() => null, (err: unknown) => err as { cause?: { constraint_name?: string } });
    expect(refusal?.cause?.constraint_name).toBe("spec_lifecycle_events_kind_valid");
  });
});
