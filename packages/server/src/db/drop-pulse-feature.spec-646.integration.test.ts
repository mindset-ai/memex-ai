import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "./connection.js";
import { memexes } from "./schema.js";
import { makeTestMemex } from "../services/test-helpers.js";

// spec-646 ac-6 — migration 0214 strips the retired 'pulse' slug from every stored
// feature state. Its own UPDATE statement (found by content, the way the spec-455
// migration test runs its real SQL) runs inside a transaction that is always rolled back,
// so the statement proven here is the one that ships and the worker DB is left as it was.

const AC6 = "mindset-prod/memex-building-itself/specs/spec-646/acs/ac-6";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATION = resolve(__dirname, "../../drizzle/0214_spec646_drop_pulse_feature.sql");

function updateStatement(): string {
  const statements = readFileSync(MIGRATION, "utf8")
    .replace(/\r\n/g, "\n")
    .split("--> statement-breakpoint")
    .map((s) =>
      s
        .split("\n")
        .filter((l) => !l.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((s) => /^UPDATE "memexes"/.test(s));
  expect(statements).toHaveLength(1);
  return statements[0];
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
class Rollback extends Error {}

async function inRolledBackTx(body: (tx: Tx) => Promise<void>): Promise<void> {
  await db
    .transaction(async (tx) => {
      await body(tx);
      throw new Rollback();
    })
    .catch((err) => {
      if (!(err instanceof Rollback)) throw err;
    });
}

const AT = "2026-11-27T00:00:00.000Z";

describe("migration 0214 — drop the pulse feature slug (spec-646 ac-6)", () => {
  it("removes features.pulse and off.pulse, keeps every other key, and leaves NULL alone", async () => {
    tagAc(AC6);
    const withPulse = await makeTestMemex("s646-pulse-on");
    const offPulse = await makeTestMemex("s646-pulse-off");
    const untouched = await makeTestMemex("s646-null");

    await inRolledBackTx(async (tx) => {
      await tx
        .update(memexes)
        .set({
          featureState: {
            features: { pulse: { via: "unlocked", at: AT }, insights: { via: "unlocked", at: AT } },
            firstVerifiedAcAt: AT,
          } as never,
        })
        .where(eq(memexes.id, withPulse));
      await tx
        .update(memexes)
        .set({
          featureState: { features: { trails: { via: "manual", at: AT } }, off: { pulse: { at: AT } } } as never,
        })
        .where(eq(memexes.id, offPulse));
      await tx.update(memexes).set({ featureState: null }).where(eq(memexes.id, untouched));

      await tx.execute(sql.raw(updateStatement()));
      // Idempotent: a second run changes nothing.
      await tx.execute(sql.raw(updateStatement()));

      const read = async (id: string) =>
        (await tx.select({ s: memexes.featureState }).from(memexes).where(eq(memexes.id, id)))[0].s;
      expect(await read(withPulse)).toEqual({
        features: { insights: { via: "unlocked", at: AT } },
        firstVerifiedAcAt: AT,
      });
      expect(await read(offPulse)).toEqual({ features: { trails: { via: "manual", at: AT } }, off: {} });
      expect(await read(untouched)).toBeNull();
    });
  });
});
