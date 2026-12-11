// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-6 — the release's four hand-written migrations, in order, and their reverts in
// the reverse order:
//   0224_spec693_setup_token_unused_expiry   (spec-693, ships in the same release)
//   0225_spec692_outcome_events
//   0226_spec692_outcome_events_retention
//   0228_spec692_outcome_forwarder_cursor     (there is no 0227: the number was planned for
//                                              t-4, which needed no migration)
//
// The runner (scripts/apply-hand-migrations.mjs) applies every pending `drizzle/*.sql` in
// filename order, and the e2e template (Makefile e2e-cold) applies them in glob order, so a
// gap in the numbering changes nothing. The worker database was built by that runner on a
// database that persists between runs (vitest.global-setup.ts), so these tests read what it
// did, but not in what order: a database migrated before 0224 was merged in records 0225
// first. The order on a FRESH database is the filename order, pinned by the first test.
//   - each of the four is recorded in `manual_migrations`, and what each creates exists (the
//     runner marks a migration applied WITHOUT running it on a missing table or column, so the
//     ledger alone proves nothing);
//   - in one transaction that always rolls back: revert 0228, then 0226, then 0225, then 0224,
//     each leaving its objects gone and the earlier migrations' objects still in place; then
//     apply 0224, 0225, 0226 and 0228 again, and everything is back.

import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "../../connection.js";

const DRIZZLE = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../drizzle");
const CHAIN = [
  "0224_spec693_setup_token_unused_expiry",
  "0225_spec692_outcome_events",
  "0226_spec692_outcome_events_retention",
  "0228_spec692_outcome_forwarder_cursor",
] as const;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Exec = Pick<Tx, "execute">;
class Rollback extends Error {}

/** A migration file's statements, split on drizzle's marker, as the runner splits them. */
function statements(relativePath: string): string[] {
  return readFileSync(resolve(DRIZZLE, relativePath), "utf8")
    .split("--> statement-breakpoint")
    .map((part) =>
      part
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter(Boolean);
}

async function run(tx: Exec, relativePath: string): Promise<void> {
  for (const statement of statements(relativePath)) await tx.execute(sql.raw(statement));
}

async function exists(tx: Exec, query: ReturnType<typeof sql>): Promise<boolean> {
  const rows = await tx.execute(query);
  return Boolean((rows[0] as { present: boolean } | undefined)?.present);
}

const column = (table: string, name: string) =>
  sql`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${name}) AS present`;
const table = (name: string) => sql`SELECT to_regclass(${name}) IS NOT NULL AS present`;
const fn = (name: string) => sql`SELECT EXISTS (SELECT 1 FROM pg_proc WHERE proname = ${name}) AS present`;
const schema = (name: string) => sql`SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = ${name}) AS present`;

/** One object each migration creates, read back. */
const MARKERS: Record<(typeof CHAIN)[number], Array<{ what: string; query: ReturnType<typeof sql> }>> = {
  "0224_spec693_setup_token_unused_expiry": [
    { what: "mcp_tokens.unused_expires_at", query: column("mcp_tokens", "unused_expires_at") },
  ],
  "0225_spec692_outcome_events": [
    { what: "outcome_events", query: table("public.outcome_events") },
    { what: "outcome_daily_counts", query: table("public.outcome_daily_counts") },
    { what: "milestone_acs.measure_event_key", query: column("milestone_acs", "measure_event_key") },
    { what: "memex_emission_keys.kind", query: column("memex_emission_keys", "kind") },
  ],
  "0226_spec692_outcome_events_retention": [
    { what: "outcome_events_prune()", query: fn("outcome_events_prune") },
    { what: "schema outcome_events_partitions", query: schema("outcome_events_partitions") },
  ],
  "0228_spec692_outcome_forwarder_cursor": [
    { what: "outcome_forwarder_cursors", query: table("public.outcome_forwarder_cursors") },
    { what: "usage_events_outcome_forward_idx", query: table("public.usage_events_outcome_forward_idx") },
  ],
};

async function present(tx: Exec, tag: (typeof CHAIN)[number]): Promise<Record<string, boolean>> {
  const out: Record<string, boolean> = {};
  for (const marker of MARKERS[tag]) out[marker.what] = await exists(tx, marker.query);
  return out;
}

const all = (value: boolean, tag: (typeof CHAIN)[number]) =>
  Object.fromEntries(MARKERS[tag].map((m) => [m.what, value]));

describe("spec-692: the release's migrations apply in order and revert in reverse", () => {
  it("the runner sees the four in filename order, with nothing between them", () => {
    const pending = readdirSync(DRIZZLE)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .map((f) => f.replace(/\.sql$/, ""));
    const at = pending.indexOf(CHAIN[0]);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(pending.slice(at, at + CHAIN.length)).toEqual([...CHAIN]);
    for (const tag of CHAIN) {
      expect(readdirSync(resolve(DRIZZLE, "reverts"))).toContain(`${tag}.revert.sql`);
    }
  });

  it("on the migrated worker database each is recorded, and what it creates exists", async () => {
    const rows = (await db.execute(sql`
      SELECT filename FROM manual_migrations
       WHERE filename IN (${sql.join(CHAIN.map((t) => sql`${t}`), sql`, `)})
       ORDER BY filename
    `)) as unknown as Array<{ filename: string }>;
    expect(rows.map((r) => r.filename)).toEqual([...CHAIN]);
    for (const tag of CHAIN) expect(await present(db, tag), tag).toEqual(all(true, tag));
  });

  it("reverts 0228 → 0226 → 0225 → 0224 each remove their own objects, and the four re-apply cleanly", async () => {
    await db
      .transaction(async (tx) => {
        const reverse = [...CHAIN].reverse();
        for (const [i, tag] of reverse.entries()) {
          await run(tx, `reverts/${tag}.revert.sql`);
          expect(await present(tx, tag), `after reverting ${tag}`).toEqual(all(false, tag));
          // The migrations before it are untouched.
          for (const earlier of reverse.slice(i + 1)) {
            expect(await present(tx, earlier), `${earlier} after reverting ${tag}`).toEqual(all(true, earlier));
          }
        }
        for (const tag of CHAIN) {
          await run(tx, `${tag}.sql`);
          expect(await present(tx, tag), `after re-applying ${tag}`).toEqual(all(true, tag));
        }
        throw new Rollback();
      })
      .catch((err: unknown) => {
        if (!(err instanceof Rollback)) throw err;
      });
    // The rollback left the worker database as it was.
    for (const tag of CHAIN) expect(await present(db, tag)).toEqual(all(true, tag));
  });
});
