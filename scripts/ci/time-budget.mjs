// Say on the PR when a CI job ran past its time budget (spec-616 t-11, ac-5).
//
//   node scripts/ci/time-budget.mjs --label="ui" --budget=1000 --since=<epoch seconds>
//
// The job records `--since` in its first step; this runs last, under `if: always()`.
// A breach is a ::warning:: annotation (shown in the PR's checks) plus a line in the job
// summary. It never fails the job: runner variance alone moves a job ±25 %, so a red
// check on every slow runner would be noise that teaches people to ignore it.
//
// Exit codes: 0 always after a valid call, 2 on a usage error.

import { appendFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The annotation line for a job that took `elapsedS` against `budgetS`. */
export function budgetVerdict({ label, budgetS, elapsedS }) {
  if (elapsedS > budgetS) {
    const pct = Math.round(((elapsedS - budgetS) / budgetS) * 100);
    return {
      over: true,
      line: `::warning title=${label} over its time budget::${elapsedS} s against a budget of ${budgetS} s (+${pct} %). If this PR made it slower, that is the cause; if not, rerun before reading anything into it.`,
    };
  }
  return { over: false, line: `::notice title=${label} within its time budget::${elapsedS} s of ${budgetS} s` };
}

function parse(argv) {
  const args = Object.fromEntries(
    argv.map((a) => /^--([a-z]+)=(.*)$/.exec(a)).filter(Boolean).map((m) => [m[1], m[2]]),
  );
  const budgetS = Number(args.budget);
  const since = Number(args.since);
  if (!args.label) return { error: "--label is required" };
  if (!Number.isFinite(budgetS) || budgetS <= 0) return { error: `--budget must be a positive number of seconds, got ${JSON.stringify(args.budget)}` };
  if (!Number.isFinite(since) || since <= 0) return { error: `--since must be epoch seconds, got ${JSON.stringify(args.since)}` };
  return { label: args.label, budgetS, since };
}

function main() {
  const parsed = parse(process.argv.slice(2));
  if (parsed.error) {
    process.stderr.write(`time-budget: ${parsed.error}\n`);
    process.exit(2);
  }
  const elapsedS = Math.round(Date.now() / 1000 - parsed.since);
  const verdict = budgetVerdict({ label: parsed.label, budgetS: parsed.budgetS, elapsedS });
  process.stdout.write(`${verdict.line}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const mark = verdict.over ? "⚠️ over" : "✅ within";
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${mark} time budget: **${parsed.label}** ${elapsedS} s of ${parsed.budgetS} s\n`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
