// Where an e2e shard's time went, per journey file (spec-616 t-18).
//
//   node scripts/ci/e2e-durations.mjs --report=<Playwright json report> --label="e2e shard 1"
//
// Playwright splits journey FILES across shards in name order, so the shards hold the
// same number of tests but not the same time: on 2026-11-04 shard 1 (journey-100 to
// journey-119) ran 11.3 min against 5.1 for shard 3. CI's `github` reporter logs no
// per-test duration, so this reads the json report Playwright writes in CI and appends
// a slowest-first table to the job summary. The report itself is uploaded as an
// artifact, which is what a duration-balanced split reads across runs.
//
// A file's time is the sum of every attempt of every test in it: a retry costs the
// shard its full time. Webserver boot and hooks outside tests are not counted.
//
// Never fails the job: a shard that died before writing its report says so and exits 0.

import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

function collect(suite, into) {
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      into.tests += 1;
      for (const r of test.results ?? []) {
        into.attempts += 1;
        into.ms += r.duration ?? 0;
      }
    }
  }
  for (const child of suite.suites ?? []) collect(child, into);
}

/** Per journey file: tests, attempts and summed milliseconds, slowest first. */
export function fileDurations(report) {
  return (report.suites ?? [])
    .map((suite) => {
      const row = { file: suite.file ?? suite.title, tests: 0, attempts: 0, ms: 0 };
      collect(suite, row);
      return row;
    })
    .sort((a, b) => b.ms - a.ms);
}

/** A markdown table of `rows`, headed by the shard total. */
export function durationsMarkdown(rows, label) {
  const totalS = Math.round(rows.reduce((s, r) => s + r.ms, 0) / 1000);
  const tests = rows.reduce((s, r) => s + r.tests, 0);
  const lines = [
    `#### ${label}: ${totalS} s across ${rows.length} journey files (${tests} tests)`,
    "",
    "| Journey file | Tests | Attempts | Seconds |",
    "|---|---|---|---|",
    ...rows.map((r) => `| \`${r.file}\` | ${r.tests} | ${r.attempts} | ${(r.ms / 1000).toFixed(1)} |`),
    "",
  ];
  return lines.join("\n");
}

function main() {
  const args = Object.fromEntries(
    process.argv
      .slice(2)
      .map((a) => /^--([a-z]+)=(.*)$/.exec(a))
      .filter(Boolean)
      .map((m) => [m[1], m[2]]),
  );
  const label = args.label || "e2e";
  if (!args.report || !existsSync(args.report)) {
    process.stdout.write(`${label}: no Playwright report at ${args.report ?? "(no --report)"}, nothing to summarise.\n`);
    return;
  }
  const md = durationsMarkdown(fileDurations(JSON.parse(readFileSync(args.report, "utf8"))), label);
  process.stdout.write(md);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
