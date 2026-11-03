// The per-file tier of `make affected` (spec-616 dec-5, ac-14).
//
// `affected-tests.mjs` maps a diff to WHOLE suites by directory. Inside @memex/server
// and @memex/ui this narrows each suite to the test FILES whose static import graph
// reaches a changed file. The graph is vitest's own (`vitest related`): each test file
// and its imports are transformed, never executed, and `node_modules` is not walked
// (vitest 4.1.8, `filterTestsBySource` / `getTestDependencies` in
// `dist/chunks/cli-api.*.js`). Nothing is seeded, cached or downloaded, so the tier
// works on a fresh worktree's first commit. mindset-four's runtime-record tier needs
// a full run first, which is its spec-832.
//
// ── Every rule below WIDENS; none narrows ────────────────────────────────────────
// A static graph is blind in four places, and each has a net:
//   1. a test that reads files (`node:fs`) sees code it never imports, so every
//      test whose own imports include fs always runs;
//   2. a changed non-module path (.sql, .json, .css), a vitest config, or a module
//      reached from a `setupFiles` / `globalSetup` entry is in no test's graph, so
//      it runs the owning package whole;
//   3. `make check` is always appended, a server edit keeps every regression guard,
//      and a ui edit adds the regression guards that read ui sources;
//   4. a changed module that no test reaches runs its package whole. vitest itself
//      would answer `[]` there, and an empty answer reads as "nothing to run".
// Plus one the user chose (dec-5 amendment): NEVER SLOWER THAN TODAY. The hubs
// (`app.ts`, `mcp/tools.ts`) reach most of `src/`, so for a services/routes/mcp edit
// the per-file set can hold MORE files than today's directory command. Per package,
// the per-file set is used only when it is smaller.
//
// Advisory, like the rest of `make affected`: CI runs the full matrix on every PR.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";

const MODULE_FILE = /\.[cm]?[jt]sx?$/;
const VITEST_FILE = /(^|\/)vitest\.[^/]*$/;
const FS_MODULES = new Set(["fs", "node:fs", "fs/promises", "node:fs/promises"]);

const SERVER_TEST = (prefix) => (f) => f.startsWith(`packages/server/${prefix}`);

/**
 * The packages this tier narrows, and how each of today's commands maps to test
 * files, so today's cost can be priced in files. A command with no entry here
 * cannot be priced, and then today's commands stand.
 */
export const NARROWABLE = [
  {
    pkg: "@memex/server",
    dir: "packages/server",
    whole: "make test-server",
    suites: {
      "make test-server": () => true,
      "make test-integration": (f) => f.includes("integration.test"),
      "make test-api": (f) => f.includes("api.test"),
      "make test-security": SERVER_TEST("src/__security__/"),
      "make test-regression": SERVER_TEST("src/__regression__/"),
      "make test-perf": SERVER_TEST("src/__perf__/"),
      "pnpm --filter @memex/server exec vitest run src/mcp": SERVER_TEST("src/mcp/"),
    },
  },
  {
    pkg: "@memex/ui",
    dir: "packages/ui",
    whole: "make test-ui",
    suites: { "make test-ui": () => true },
  },
];

// ── Pure selection (unit-tested by packages/shared/src/affected-files.spec-616.test.ts) ──

/** A runnable command for test files given repo-relative. */
export function vitestCommand(pkg, files) {
  const local = files.map((f) => relative(pkg.dir, f));
  return `pnpm --filter ${pkg.pkg} exec vitest run ${local.join(" ")}`;
}

/**
 * Narrow one package.
 * changed: repo-relative paths inside pkg.dir. graph: { tests: [{file, deps, readsFs}],
 * setupReach } with repo-relative paths. today: the plan's commands for this package.
 * Returns { mode: 'per-file' | 'today' | 'whole', reason, files?, commands }.
 */
export function narrowPackage(pkg, changed, graph, today) {
  const whole = (reason) => ({ mode: "whole", reason, commands: [pkg.whole] });
  const keep = (reason) => ({ mode: "today", reason, commands: today });

  const setupReach = new Set(graph.setupReach);
  for (const f of changed) {
    if (!MODULE_FILE.test(f)) return whole(`${f} is not a JS/TS module, so no import graph holds it`);
    if (VITEST_FILE.test(f)) return whole(`${f} configures the test run itself`);
    if (setupReach.has(f)) return whole(`${f} is reached from a setupFiles/globalSetup entry, which every test runs`);
  }

  const testFiles = new Set(graph.tests.map((t) => t.file));
  const selected = new Set();
  for (const f of changed) {
    const hits = graph.tests.filter((t) => t.file === f || t.deps.includes(f));
    if (hits.length === 0 && !testFiles.has(f)) return whole(`no test file reaches ${f}`);
    for (const t of hits) selected.add(t.file);
  }
  for (const t of graph.tests) if (t.readsFs) selected.add(t.file);
  // Net 3: a server edit always keeps every regression guard, whether today's plan
  // names `make test-regression` or holds the guards inside `make test-server`.
  const guards = pkg.suites["make test-regression"];
  if (guards) for (const t of graph.tests) if (guards(t.file)) selected.add(t.file);

  const pricers = today.map((c) => pkg.suites[c]);
  if (pricers.some((p) => !p)) return keep("a command of today's plan cannot be priced in files");
  const todayCount = graph.tests.filter((t) => pricers.some((p) => p(t.file))).length;
  if (selected.size >= todayCount) {
    return keep(`the per-file set (${selected.size} files) is not smaller than today's (${todayCount})`);
  }
  const files = [...selected].sort();
  return {
    mode: "per-file",
    reason: `${files.length} of ${graph.tests.length} test files (today: ${todayCount})`,
    files,
    commands: [vitestCommand(pkg, files)],
  };
}

/**
 * Refine a `planFor` plan. opts: { graphs: {pkgName: graph}, uiGuards: [repo-relative
 * regression files that read ui sources], whole?: boolean }. A full plan, or --whole,
 * comes back untouched.
 */
export function refinePlan(plan, files, { graphs, uiGuards, whole = false }) {
  if (plan.full || whole) return plan;
  const owned = new Set(NARROWABLE.flatMap((p) => Object.keys(p.suites)));
  const commands = plan.commands.filter((c) => !owned.has(c));
  const packages = [];
  for (const pkg of NARROWABLE) {
    const changed = files.filter((f) => f.startsWith(`${pkg.dir}/`));
    const today = plan.commands.filter((c) => c in pkg.suites);
    if (changed.length === 0 || today.length === 0) {
      commands.push(...today);
      continue;
    }
    const graph = graphs[pkg.pkg];
    const out = graph
      ? narrowPackage(pkg, changed, graph, today)
      : { mode: "today", reason: "its import graph could not be built", commands: today };
    packages.push({ pkg: pkg.pkg, ...out });
    commands.push(...out.commands);
  }
  const uiChanged = files.some((f) => f.startsWith("packages/ui/"));
  if (uiChanged && uiGuards.length > 0 && !commands.includes("make test-regression")) {
    const server = NARROWABLE.find((p) => p.pkg === "@memex/server");
    commands.push(vitestCommand(server, uiGuards));
  }
  return { ...plan, commands: [...new Set(["make check", ...commands])], packages };
}

// ── IO ───────────────────────────────────────────────────────────────────────────

const toArray = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

/** Build a package's static test graph with vitest's own walker. Nothing executes. */
export async function buildGraph(repoRoot, pkg) {
  const root = join(repoRoot, pkg.dir);
  const { createVitest } = await import(createRequire(join(root, "package.json")).resolve("vitest/node"));
  const vitest = await createVitest("test", { root, watch: false, run: true, reporters: [] }, {}, {});
  const rel = (p) => relative(repoRoot, p);
  try {
    const specs = await vitest.specifications.globTestSpecifications();
    const tests = [];
    for (const spec of specs) {
      const deps = await vitest.specifications.getTestDependencies(spec);
      const env = spec.project.vite.environments.ssr;
      const transformed = env.moduleGraph.getModuleById(spec.moduleId)?.transformResult;
      const raw = [...(transformed?.deps ?? []), ...(transformed?.dynamicDeps ?? [])];
      tests.push({ file: rel(spec.moduleId), deps: [...deps].map(rel), readsFs: raw.some((d) => FS_MODULES.has(d)) });
    }
    const setupReach = new Set();
    for (const project of vitest.projects) {
      const entries = [...toArray(project.config.setupFiles), ...toArray(project.config.globalSetup)];
      for (const entry of entries.filter((e) => existsSync(e) && !e.includes("node_modules"))) {
        setupReach.add(rel(entry));
        const deps = await vitest.specifications.getTestDependencies(project.createSpecification(entry));
        for (const d of deps) setupReach.add(rel(d));
      }
    }
    return { tests, setupReach: [...setupReach] };
  } finally {
    await vitest.close();
  }
}

/**
 * Does a guard's source name a ui path? Guards spell it three ways: a literal
 * `packages/ui/...`, a relative `../ui/`, or a quoted `"ui"` segment passed to join().
 * A miss here drops a guard a ui edit can break, so the match errs wide.
 */
export function readsUi(source) {
  return /packages\/ui\b|\.\.\/ui\/|["']ui["']/.test(source);
}

/** Server regression guards whose source names a ui path: the ones a ui edit can break. */
export function findUiGuards(repoRoot) {
  const dir = join(repoRoot, "packages/server/src/__regression__");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".test.ts"))
    .filter((f) => readsUi(readFileSync(join(dir, f), "utf8")))
    .map((f) => `packages/server/src/__regression__/${f}`)
    .sort();
}
