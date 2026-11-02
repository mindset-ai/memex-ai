#!/usr/bin/env node
// spec-616 t-2 (dec-1, ac-7): the CI PR → green baseline, as a median.
//
//   node scripts/ci/ci-baseline.mjs                 # markdown report on stdout
//   node scripts/ci/ci-baseline.mjs --json          # the same figures as JSON
//   node scripts/ci/ci-baseline.mjs --count 15 --since 2026-10-01T06:00:00Z
//
// Why this exists: every speed decision on spec-616 (the 12-minute goal of dec-1, the
// runner call of dec-2, the ui fallback of dec-4) is judged against a number, and a
// single run is not one — the same commit has taken anywhere from 11 to 22 minutes on
// develop. So the figure is the median over the most recent N `test` runs that were
// pushed to develop, went green, and did so on their FIRST attempt (a re-run's
// duration measures the rerun, not the pipeline). Runs the selection skipped inside
// its window are counted and printed: a baseline built on 10 green runs out of 25 is
// a different claim from one built on 10 out of 11.
//
// --since defaults to the night the repo went private (2026-10-01 06:00 UTC): before
// it the standard runner had 4 vCPU, after it 2, and a median spanning both measures
// two machines (spec-616 s-1).
//
// Read-only. Auth: GH_TOKEN / GITHUB_TOKEN, else `gh auth token`. The repo comes
// from --repo, GITHUB_REPOSITORY, or the `origin` remote.

import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DEFAULTS = {
  count: 10,
  since: "2026-10-01T06:00:00Z",
  workflow: "test.yml",
  branch: "develop",
};

// The server global-setup prints how many per-worker DB clones it made, which is the
// vitest worker count (packages/server/vitest.global-setup.ts).
const WORKER_LINE = /\[test-db\] provisioned (\d+) per-worker clones/;

// ── Pure helpers (unit-tested by packages/shared/src/ci-baseline.spec-616.test.ts) ──

export function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const seconds = (from, to) => (Date.parse(to) - Date.parse(from)) / 1000;

function skipReason(run) {
  if (run.run_attempt > 1) return "rerun";
  if (run.conclusion === "failure") return "failure";
  if (run.conclusion === "cancelled") return "cancelled";
  return "other";
}

/**
 * Pick the newest `count` green first-attempt develop pushes created at or after
 * `since`, and count the candidate runs skipped inside the window they span.
 * Wall-clock is created_at → updated_at: push to verdict, queueing included.
 */
export function selectBaselineRuns(runs, { count, since, branch = DEFAULTS.branch }) {
  const candidates = runs
    .filter(
      (r) =>
        r.event === "push" &&
        r.head_branch === branch &&
        r.status === "completed" &&
        Date.parse(r.created_at) >= Date.parse(since),
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const qualifies = (r) => r.conclusion === "success" && r.run_attempt === 1;
  const selected = candidates
    .filter(qualifies)
    .slice(0, count)
    .map((r) => ({ ...r, wallClockS: seconds(r.created_at, r.updated_at) }));
  const oldest = selected.at(-1);
  const skipped = { rerun: 0, failure: 0, cancelled: 0, other: 0 };
  if (oldest) {
    for (const r of candidates) {
      if (Date.parse(r.created_at) < Date.parse(oldest.created_at)) break;
      if (!qualifies(r)) skipped[skipReason(r)] += 1;
    }
  }
  return { selected, skipped, enough: selected.length >= count };
}

/**
 * perRun: [{ wallClockS, jobs: [{name, conclusion, started_at, completed_at}], workers?: {jobName: n} }]
 * Job duration is started_at → completed_at (runner time, no queueing).
 */
export function summariseJobs(perRun) {
  const byJob = {};
  for (const { jobs, workers = {} } of perRun) {
    for (const j of jobs) {
      if (j.conclusion !== "success") continue;
      const entry = (byJob[j.name] ??= { durations: [], workers: [] });
      entry.durations.push(seconds(j.started_at, j.completed_at));
      if (workers[j.name] != null && !entry.workers.includes(workers[j.name])) {
        entry.workers.push(workers[j.name]);
      }
    }
  }
  const jobs = Object.fromEntries(
    Object.entries(byJob).map(([name, e]) => [
      name,
      { medianS: median(e.durations), samples: e.durations.length, workers: e.workers },
    ]),
  );
  return { wallClockMedianS: median(perRun.map((r) => r.wallClockS)), jobs };
}

export function parseWorkerCount(log) {
  const match = WORKER_LINE.exec(log);
  return match ? Number(match[1]) : null;
}

// ── IO ─────────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const opts = { ...DEFAULTS, json: false, repo: process.env.GITHUB_REPOSITORY };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") opts.json = true;
    else if (arg === "--count") opts.count = Number(argv[++i]);
    else if (arg === "--since") opts.since = argv[++i];
    else if (arg === "--repo") opts.repo = argv[++i];
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!Number.isInteger(opts.count) || opts.count < 1) throw new Error("--count must be a positive integer");
  if (Number.isNaN(Date.parse(opts.since))) throw new Error(`--since is not a date: ${opts.since}`);
  return opts;
}

function originRepo() {
  const url = execFileSync("git", ["config", "--get", "remote.origin.url"], { encoding: "utf8" }).trim();
  const match = /github\.com[:/](.+?)(?:\.git)?$/.exec(url);
  if (!match) throw new Error(`cannot derive owner/repo from origin ${url}; pass --repo`);
  return match[1];
}

function token() {
  const fromEnv = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (fromEnv) return fromEnv;
  return execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
}

function client(repo, auth) {
  const base = `${process.env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${repo}`;
  return async (path, { text = false } = {}) => {
    const res = await fetch(`${base}${path}`, {
      headers: {
        Authorization: `Bearer ${auth}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!res.ok) throw new Error(`GitHub API ${res.status} for ${path}: ${await res.text()}`);
    return text ? res.text() : res.json();
  };
}

async function fetchRuns(api, opts) {
  const runs = [];
  const created = `>=${opts.since.slice(0, 10)}`;
  for (let page = 1; ; page++) {
    const qs = new URLSearchParams({ branch: opts.branch, event: "push", created, per_page: "100", page: String(page) });
    const body = await api(`/actions/workflows/${opts.workflow}/runs?${qs}`);
    runs.push(...body.workflow_runs);
    if (body.workflow_runs.length < 100) return runs;
  }
}

async function runDetail(api, run) {
  const { jobs } = await api(`/actions/runs/${run.id}/attempts/1/jobs?per_page=100`);
  const workers = {};
  for (const j of jobs.filter((x) => x.name.startsWith("server (") && x.conclusion === "success")) {
    const count = parseWorkerCount(await api(`/actions/jobs/${j.id}/logs`, { text: true }));
    if (count != null) workers[j.name] = count;
  }
  return { ...run, jobs, workers };
}

const minutes = (s) => (s == null ? "—" : `${(s / 60).toFixed(1)} min`);

function renderMarkdown(opts, selection, perRun, summary) {
  const { skipped } = selection;
  const lines = [
    `### CI PR → green baseline — \`${opts.workflow}\` on \`${opts.branch}\` pushes`,
    "",
    `Median of **${perRun.length}** green first-attempt runs since ${opts.since}: **${minutes(summary.wallClockMedianS)}** (push → verdict, queueing included).`,
    `Skipped inside that window: ${skipped.rerun} re-run, ${skipped.failure} failed, ${skipped.cancelled} cancelled, ${skipped.other} other.`,
  ];
  if (!selection.enough) {
    lines.push("", `⚠ Only ${perRun.length} runs qualify, fewer than the ${opts.count} asked for — not a baseline yet.`);
  }
  lines.push("", "| Job | Median | Runs | vitest workers |", "|---|---|---|---|");
  for (const [name, j] of Object.entries(summary.jobs).sort(([, a], [, b]) => b.medianS - a.medianS)) {
    lines.push(`| ${name} | ${minutes(j.medianS)} | ${j.samples} | ${j.workers.length ? j.workers.join(", ") : "—"} |`);
  }
  lines.push("", "vitest workers: only the server shards log a count today (`[test-db] provisioned N`); — means the job prints none.");
  lines.push("", `Runs: ${perRun.map((r) => `${r.id} (${minutes(r.wallClockS)})`).join(", ")}`);
  return lines.join("\n");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const api = client(opts.repo ?? originRepo(), token());
  const selection = selectBaselineRuns(await fetchRuns(api, opts), opts);
  const perRun = [];
  for (const run of selection.selected) perRun.push(await runDetail(api, run));
  const summary = summariseJobs(perRun);
  if (opts.json) {
    const runs = perRun.map((r) => ({ id: r.id, sha: r.head_sha, created_at: r.created_at, wallClockS: r.wallClockS }));
    process.stdout.write(`${JSON.stringify({ ...opts, ...summary, skipped: selection.skipped, enough: selection.enough, runs }, null, 2)}\n`);
  } else {
    process.stdout.write(`${renderMarkdown(opts, selection, perRun, summary)}\n`);
  }
  if (!selection.enough) process.exitCode = 1;
}

function invokedDirectly() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 2;
  });
}
