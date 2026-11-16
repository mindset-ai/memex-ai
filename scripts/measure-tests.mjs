#!/usr/bin/env node
// The local test loop, measured the same way every time (spec-616 t-1, dec-1, ac-17).
//
//   make measure-tests ARGS="…"     or     node scripts/measure-tests.mjs
//     [--runs=3] [--lanes=suites,affected,single] [--force] [--dry-run]
//
// spec-616's local targets (ac-3: every lane measurably faster than the Step-0 baseline)
// are only worth something if the numbers can be re-taken. A reading taken while other
// sessions run vitest is not a baseline: mindset-four measured the same lanes 4-8x slower
// at load 33 than idle (its spec-821, which this script is modelled on). So it REFUSES a
// busy machine. `--force` measures anyway and stamps the reasons into every artefact.
//
// Busy means either:
//   - the 1-minute load per CPU is at or over MEASURE_MAX_LOAD_PER_CPU; or
//   - a vitest worker or a tsc compiler is running anywhere. The load average misses
//     those for their first minute. An editor's tsserver is not a compiler run.
// While each lane runs, vitest workers from OTHER worktrees are re-sampled, and a row
// that saw one is flagged in the summary rather than silently trusted.
//
// It holds no lane list of its own:
//   - suites come from the package-test-coverage declaration (one `localSuite` each);
//   - the `make affected` lanes run whatever `affected-tests.mjs` plans for each sample
//     diff below, both the planning (the per-file graph build) and its commands.
// The samples are data, not a list of suites: a leaf service, the MCP hub, a ui-only file
// and a shared module, the typical diffs ac-3 names.
//
// What each number is:
//   wall   elapsed seconds; medians use successful runs only, and the cell says `n/N ok`.
//   rssMB  peak RSS of the biggest single process (GNU time %M), not a sum.
// Each suite runs alone, so it prices `make affected`'s output per package, not `make
// test`'s wall clock.
//
// Node builtins only. Output: `.measurements/<timestamp>/` (git-ignored):
//   - a markdown summary of the medians;
//   - every run as JSON, rewritten after each run so an interrupted run keeps what it took;
//   - one log per run.

import { execFileSync, execSync, spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { COVERAGE } from "./ci/package-test-coverage.mjs";

const SELF = "scripts/measure-tests.mjs";
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Where results land, relative to the repo root. `.gitignore` lists it. */
export const DEFAULT_OUT_DIR = ".measurements";
/** An idle 8-core box reads well under 0.1 per CPU; 0.25 leaves room for a desktop. */
export const MEASURE_MAX_LOAD_PER_CPU = 0.25;
export const LANE_KINDS = ["suites", "affected", "single"];

/** The typical diffs `make affected` is priced on (ac-3). Each must exist; the guard checks. */
export const SAMPLE_DIFFS = [
  { name: "leaf service", file: "packages/server/src/services/milestones/pending-reasons.ts" },
  { name: "MCP hub", file: "packages/server/src/mcp/tools.ts" },
  { name: "ui only", file: "packages/ui/src/components/insights/theme.ts" },
  { name: "shared module", file: "packages/shared/src/spec-readiness.ts" },
];
/** One server test file run alone: the inner loop's floor (DB provisioning included). */
export const SINGLE_FILE = { name: "single server file", file: "packages/server/src/services/embedding-provider.spec-616.test.ts" };

const FLAGS = { runs: "value", lanes: "value", force: "bare", "dry-run": "bare" };
const WORKER_ENTRY = /\/vitest\/dist\/workers\/[A-Za-z0-9_.-]+\.js(?:\s|$)/;
const WORKER_TREE = /(\S+?)\/node_modules\/\.pnpm\/vitest@/;
const COMPILER = /\/(typescript|typescript-native)\/bin\/tsc(?:\s|$)/;

/** The spec-208 dec-2 message shape: the broken invariant, a copy-pasteable fix, our path. */
export const failure = (invariant, fix) => `measure-tests: ${invariant}\n  fix: ${fix}\n  (${SELF})`;

// ── Pure helpers (pinned by packages/shared/src/measure-tests.spec-616.test.ts) ──────────

/** Every lane, in run order. Suites are the coverage declaration's, verbatim. */
export function planLanes() {
  return [
    ...COVERAGE.map((c) => ({ kind: "suite", name: c.pkg, cmd: c.localSuite })),
    ...SAMPLE_DIFFS.map((d) => ({ kind: "affected", name: `affected: ${d.name}`, file: d.file })),
    { kind: "single", name: SINGLE_FILE.name, file: SINGLE_FILE.file },
  ];
}

const isNode = (args) => /(^|\/)node$/.test(args.split(/\s+/)[0] ?? "");
const treeOf = (args) => {
  const m = WORKER_TREE.exec(args) ?? /(\S+?)\/node_modules\//.exec(args);
  return m ? basename(m[1].replace(/\/packages\/[^/]+$/, "")) : "unknown tree";
};

/** vitest workers and tsc compilers in `ps -eo args=` output, as `{ tree: count }`. */
export function busyProcesses(psOutput) {
  const byTree = {};
  for (const raw of psOutput.split("\n")) {
    const args = raw.trim();
    if (!isNode(args) || !(WORKER_ENTRY.test(args) || COMPILER.test(args))) continue;
    byTree[treeOf(args)] = (byTree[treeOf(args)] ?? 0) + 1;
  }
  return byTree;
}

/**
 * Refuse a busy machine unless forced; a forced run carries its reasons.
 * `psOutput` null (ps unreadable) degrades to the load signal alone.
 */
export function preflight({ load, cpus, psOutput, force }) {
  const reasons = [];
  const perCpu = cpus > 0 ? load / cpus : 0;
  if (perCpu >= MEASURE_MAX_LOAD_PER_CPU)
    reasons.push(`load ${load.toFixed(1)} on ${cpus} CPUs (${perCpu.toFixed(2)} per CPU; idle is under ${MEASURE_MAX_LOAD_PER_CPU})`);
  if (psOutput !== null) {
    const busy = Object.entries(busyProcesses(psOutput));
    if (busy.length) reasons.push(`vitest workers or tsc running: ${busy.map(([t, n]) => `${n}x ${t}`).join(", ")}`);
  }
  if (!reasons.length) return { ok: true, forced: null };
  if (force) return { ok: true, forced: reasons };
  return {
    ok: false,
    forced: null,
    message: failure(
      `the machine is not idle, so every number would be skewed:\n    ${reasons.join("\n    ")}`,
      "stop them, let the 1-minute load settle, and re-run; or measure anyway with --force (results are then stamped FORCED)",
    ),
  };
}

/** Flags, refusing what it does not know: a silently ignored typo would measure the wrong thing. */
export function parseArgs(argv) {
  const args = {};
  for (const a of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    const kind = m && FLAGS[m[1]];
    if (!kind) return { error: failure(`unknown argument "${a}"`, `use only --${Object.keys(FLAGS).join(", --")}`) };
    if (kind === "bare" && m[2] !== undefined) return { error: failure(`--${m[1]} takes no value`, `pass --${m[1]} alone`) };
    if (kind === "value" && !m[2]) return { error: failure(`--${m[1]} needs a value`, `pass --${m[1]}=<value>`) };
    args[m[1]] = kind === "bare" ? true : m[2];
  }
  return { args };
}

export function median(xs) {
  const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return +(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2).toFixed(1);
}

const okMedian = (rows, key) => median(rows.filter((r) => r.code === 0).map((r) => r[key]));
const verdict = (rows) => {
  const ok = rows.filter((r) => r.code === 0).length;
  return `${ok ? "" : "FAILED "}${ok}/${rows.length} ok${rows.some((r) => r.contended) ? " ⚠ contended" : ""}`;
};
const row = (cells) => `| ${cells.join(" | ")} |`;

export function renderSummary({ machine: m, runs, lanes }) {
  const out = [`# Local test loop — ${m.sha}, ${m.when}`, ""];
  out.push(`${m.cpus ?? "?"} CPUs (${m.cpuModel ?? "?"}), ${m.memAvailableGB ?? "?"}/${m.memTotalGB ?? "?"} GB free at start, load ${(m.loadAtStart ?? []).join(" ")}, Node ${m.node ?? "?"}, runs=${runs}${m.dirty ? ", dirty tree" : ""}`);
  if (m.forced) out.push("", "**FORCED ON A BUSY MACHINE: no number below is an idle baseline.**", ...m.forced.map((r) => `- ${r}`));
  out.push("", "Medians over successful runs only. ⚠ contended: another worktree's vitest ran during that row.", "");
  out.push(row(["lane", "wall s", "min", "max", "rss MB", "runs", "detail"]), row(Array(7).fill("---")));
  for (const [name, rows] of Object.entries(lanes)) {
    const walls = rows.filter((r) => r.code === 0).map((r) => r.wall);
    const detail = rows.at(-1)?.detail ?? "";
    out.push(row([name, okMedian(rows, "wall") ?? "—", walls.length ? Math.min(...walls) : "—", walls.length ? Math.max(...walls) : "—", okMedian(rows, "rssMB") ?? "—", verdict(rows), detail]));
  }
  return `${out.join("\n")}\n`;
}

// ── The run ──────────────────────────────────────────────────────────────────────────────

const sh = (cmd) => execSync(cmd, { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const readPs = () => {
  try {
    return execFileSync("ps", ["-eo", "args="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
};
const memAvailGB = () => +(Number(/MemAvailable:\s+(\d+)/.exec(readFileSync("/proc/meminfo", "utf8"))[1]) / 2 ** 20).toFixed(1);
const die = (message) => {
  console.error(message);
  process.exit(1);
};
/** vitest workers and compilers in OTHER worktrees: our own are the thing being measured. */
const foreign = () => {
  const ps = readPs();
  if (ps === null) return 0;
  const own = basename(REPO_ROOT);
  return Object.entries(busyProcesses(ps)).reduce((n, [tree, k]) => (tree === own ? n : n + k), 0);
};

/** Run one shell command under GNU time; resolve `{ code, wall, rssMB, contended, log }`. */
function timed(outDir, label, cmd) {
  const log = join(outDir, "logs", `${label.replace(/[^\w.-]+/g, "_")}.log`);
  console.log(`▶ ${label}`);
  return new Promise((done) => {
    const fd = openSync(log, "w");
    let seen = foreign();
    const t0 = performance.now();
    const child = spawn("/usr/bin/time", ["-f", "%M", "-o", `${log}.time`, "bash", "-c", cmd], {
      cwd: REPO_ROOT,
      // Never emit AC results from a measuring run (the `false` spelling is the one honoured).
      env: { ...process.env, MEMEX_EMIT: "false" },
      stdio: ["ignore", fd, fd],
    });
    const iv = setInterval(() => (seen = Math.max(seen, foreign())), 5000);
    child.on("close", (code) => {
      clearInterval(iv);
      closeSync(fd);
      const rssKB = Number(readFileSync(`${log}.time`, "utf8").trim().split("\n").pop());
      const r = { code, wall: +((performance.now() - t0) / 1000).toFixed(1), rssMB: rssKB ? Math.round(rssKB / 1024) : null, contended: Math.max(seen, foreign()) > 0, log };
      console.log(`  ${code === 0 ? "ok" : `EXIT ${code}`}  ${r.wall}s  rss ${r.rssMB} MB${r.contended ? "  ⚠ contended" : ""}`);
      done(r);
    });
  });
}

/**
 * Every command runs even when one fails, and the exit is the last non-zero one. A `&&`
 * chain stopped at the first red suite, so a lane timed one command of three and its
 * wall read as a speed-up.
 */
export const runAll = (commands) => ["rc=0", ...commands.map((c) => `( ${c} ) || rc=$?`), "exit $rc"].join("; ");

/** `make affected` on one sample diff: plan it (the graph build is part of the loop), then run it. */
async function affectedLane(outDir, lane, r) {
  const plan = await timed(outDir, `${lane.name}.plan.r${r}`, `node scripts/ci/affected-tests.mjs --json --files ${lane.file}`);
  if (plan.code !== 0) return { ...plan, detail: "planning failed" };
  // The log holds stdout and stderr: the plan is the JSON object between them.
  const text = readFileSync(plan.log, "utf8");
  const { commands } = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  const exec = await timed(outDir, `${lane.name}.run.r${r}`, runAll(commands));
  return {
    code: exec.code,
    wall: +(plan.wall + exec.wall).toFixed(1),
    rssMB: Math.max(plan.rssMB ?? 0, exec.rssMB ?? 0),
    contended: plan.contended || exec.contended,
    detail: `plan ${plan.wall}s + run ${exec.wall}s: ${commands.length} command(s)`,
    log: exec.log,
  };
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) die(parsed.error);
  const { args } = parsed;
  const kinds = args.lanes ? String(args.lanes).split(",") : LANE_KINDS;
  for (const k of kinds) if (!LANE_KINDS.includes(k)) die(failure(`unknown lane "${k}"`, `pass --lanes= with any of: ${LANE_KINDS.join(",")}`));
  const runs = Number(args.runs ?? 3);
  if (!Number.isInteger(runs) || runs < 1) die(failure(`--runs must be a positive integer, got "${args.runs}"`, "pass --runs=3"));

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = resolve(REPO_ROOT, DEFAULT_OUT_DIR, stamp);
  if (spawnSync("git", ["check-ignore", "-q", join(outDir, "summary.md")], { cwd: REPO_ROOT }).status !== 0)
    die(failure(`${DEFAULT_OUT_DIR}/ is not git-ignored, so results would dirty the tree`, `add ${DEFAULT_OUT_DIR}/ to .gitignore`));

  const kindOf = { suite: "suites", affected: "affected", single: "single" };
  const lanes = planLanes().filter((l) => kinds.includes(kindOf[l.kind]));
  const gate = preflight({ load: os.loadavg()[0], cpus: os.cpus().length, psOutput: readPs(), force: Boolean(args.force) });
  const machine = {
    when: new Date().toISOString(),
    sha: sh("git rev-parse --short HEAD"),
    dirty: sh("git status --porcelain") !== "",
    node: process.version,
    cpus: os.cpus().length,
    cpuModel: os.cpus()[0]?.model,
    memTotalGB: +(os.totalmem() / 2 ** 30).toFixed(1),
    memAvailableGB: memAvailGB(),
    loadAtStart: os.loadavg().map((x) => +x.toFixed(2)),
    forced: gate.forced,
  };
  console.log(`plan: ${lanes.length} lanes x ${runs} runs -> ${outDir}`);
  for (const l of lanes) console.log(`  ${l.kind.padEnd(8)} ${l.name}: ${l.cmd ?? l.file}`);
  console.log(`machine: ${machine.cpus} CPUs, load ${machine.loadAtStart.join(" ")}, ${machine.sha}${machine.dirty ? " (dirty)" : ""}${gate.forced ? " — FORCED" : ""}`);
  if (!gate.ok) die(gate.message);
  if (args["dry-run"]) return;

  const wantNode = `v${readFileSync(join(REPO_ROOT, ".nvmrc"), "utf8").trim()}`;
  if (process.version !== wantNode) die(failure(`Node ${process.version} is running, the repo pins ${wantNode}`, "nvm use, then re-run"));
  if (!existsSync("/usr/bin/time")) die(failure("/usr/bin/time is missing, so peak memory cannot be read", "sudo apt install time"));
  mkdirSync(join(outDir, "logs"), { recursive: true });

  const results = { machine, runs, lanes: {} };
  const save = () => {
    writeFileSync(join(outDir, "results.json"), JSON.stringify(results, null, 2));
    writeFileSync(join(outDir, "summary.md"), renderSummary(results));
  };
  // Run-major order: one pass over every lane, then the next, so a slow drift in the
  // machine's state spreads over all lanes instead of skewing one.
  for (let r = 1; r <= runs; r++) {
    for (const lane of lanes) {
      const res =
        lane.kind === "affected"
          ? await affectedLane(outDir, lane, r)
          : lane.kind === "single"
            ? await timed(outDir, `${lane.name}.r${r}`, `cd ${dirname(lane.file).split("/src/")[0]} && pnpm exec vitest run ${lane.file.split("/").slice(2).join("/")}`)
            : await timed(outDir, `${lane.name}.r${r}`, lane.cmd);
      (results.lanes[lane.name] ??= []).push(res);
      save();
    }
  }
  console.log(`\n${renderSummary(results)}\nwritten to ${outDir}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
