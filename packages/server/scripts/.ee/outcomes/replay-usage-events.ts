// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-3 (dec-7) — the one-off replay: send Memex's own onboarding steps recorded
// since 2026-11-18 to its Outcome events address, so the measured page opens with the
// baseline period on it.
//
// Usage (same environment as the server, including the three Outcome values):
//   pnpm --filter @memex/server exec tsx scripts/.ee/outcomes/replay-usage-events.ts
//   ... --since 2026-11-18T00:00:00Z   (the default)
//   ... --pause-ms 25000               (wait between batches; the default keeps the
//                                       batches under the endpoint's per-minute limit)
//
// It goes through the same sink as the live forwarder (services/.ee/outcomes/
// forwarder-sink.ts): the same filter, hash and four fields. It sends rows from --since up
// to and including the live cursor's position and never moves that cursor; the live loop
// sends everything after it. The endpoint counts an event id once, so running this twice,
// or again after a stop part-way, changes no count.
//
// RUN IT AFTER the Outcome's measures are set: until an event key is some behaviour's
// measure, the endpoint refuses its events as unknown_event_key. Re-running it afterwards
// re-sends the refused ones, because it always starts from --since.
//
// With no Outcome events URL, sending key or hash key configured it sends nothing and
// exits non-zero, saying which is missing.

import { closeDb } from "../../../src/db/connection.js";
import {
  OutcomeEventsSink,
  readOutcomeSinkConfig,
  replayOutcomeEvents,
} from "../../../src/services/.ee/outcomes/forwarder-sink.js";

const DEFAULT_SINCE = "2026-11-18T00:00:00Z";
const DEFAULT_PAUSE_MS = 25_000;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function say(...args: unknown[]): void {
  // eslint-disable-next-line no-console
  console.log("[replay-usage-events]", ...args);
}

async function main(): Promise<number> {
  const config = readOutcomeSinkConfig();
  if (!config) {
    const missing = ["OUTCOME_EVENTS_URL", "OUTCOME_EVENTS_SENDING_KEY", "OUTCOME_EVENTS_SUBJECT_HASH_KEY"].filter(
      (k) => !process.env[k]?.trim(),
    );
    say(`the Outcome destination is not configured (missing: ${missing.join(", ") || "a valid URL"}); nothing sent.`);
    return 1;
  }
  const since = arg("since") ?? DEFAULT_SINCE;
  if (Number.isNaN(Date.parse(since))) {
    say(`--since ${since} is not a date`);
    return 1;
  }
  const pauseMs = Number(arg("pause-ms") ?? DEFAULT_PAUSE_MS);

  say(`replaying from ${since} to ${config.baseUrl}`);
  const result = await replayOutcomeEvents(new OutcomeEventsSink(config), {
    since,
    pauseMs,
    onBatch: (b) => say(`batch: ${b.rows} rows read, ${b.posted} sent, ${b.accepted} accepted, ${b.duplicates} already counted, ${b.refused} refused`),
  });
  say(
    `done: ${result.batches} batches, ${result.rows} rows read, ${result.posted} sent, ${result.accepted} accepted, ` +
      `${result.duplicates} already counted, ${result.refused} refused; up to the live cursor at ${result.upTo.createdAt}`,
  );
  return 0;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    // eslint-disable-next-line no-console
    console.error("[replay-usage-events] stopped (safe to run again):", err);
    await closeDb().catch(() => undefined);
    process.exit(1);
  });
