// Run a command with a bounded number of attempts, each bounded in TIME
// (spec-394 issue-3 / ac-7).
//
//   node scripts/ci/retry-bounded.mjs --attempts 3 --attempt-timeout 120 \
//     [--backoff 15] [--label "playwright install-deps"] \
//     [--before-retry "sudo dpkg --configure -a"] [--kill-grace 10] -- <command> [args...]
//
// Why this exists: the e2e job's Playwright install steps used a shell loop that
// retried only on a non-zero exit. On 22–23 Oct 2026 the apt mirror trickled at
// ~30 KB/s; apt kept downloading and never exited, so the loop never reached a
// second attempt and four shards burned their whole 15-minute budget in setup.
// A per-attempt timeout turns "still running" into a failure the loop can retry.
//
// Exit codes: 0 when an attempt succeeds, 1 when every attempt failed or timed
// out, 2 on a usage error. Output uses GitHub's ::warning:: / ::error:: syntax.

import { spawn, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// How long we wait for a timed-out attempt's group to empty before moving on
// regardless. The SIGTERM → SIGKILL grace is --kill-grace (default 10s).
const REAP_LIMIT_MS = 30_000;
const POLL_MS = 250;
// A hung repair must not become the new hang.
const BEFORE_RETRY_TIMEOUT_MS = 120_000;
const IS_WINDOWS = process.platform === "win32";

function usage(message) {
  console.error(`retry-bounded: ${message}`);
  console.error(
    "usage: retry-bounded.mjs --attempts N --attempt-timeout SECONDS [--backoff SECONDS] " +
      "[--label TEXT] [--before-retry COMMAND] [--kill-grace SECONDS] -- <command> [args...]",
  );
  process.exit(2);
}

function parseArgs(argv) {
  const sep = argv.indexOf("--");
  const flags = sep === -1 ? argv : argv.slice(0, sep);
  const command = sep === -1 ? [] : argv.slice(sep + 1);
  const opts = { attempts: 3, attemptTimeoutS: undefined, backoffS: 15, label: undefined, beforeRetry: undefined, killGraceS: 10 };
  for (let i = 0; i < flags.length; i += 2) {
    const [name, value] = [flags[i], flags[i + 1]];
    if (value === undefined) usage(`${name} needs a value`);
    if (name === "--attempts") opts.attempts = Number(value);
    else if (name === "--attempt-timeout") opts.attemptTimeoutS = Number(value);
    else if (name === "--backoff") opts.backoffS = Number(value);
    else if (name === "--label") opts.label = value;
    else if (name === "--before-retry") opts.beforeRetry = value;
    else if (name === "--kill-grace") opts.killGraceS = Number(value);
    else usage(`unknown flag ${name}`);
  }
  if (command.length === 0) usage("no command after --");
  // Required, never defaulted: an unbounded attempt is the defect this script fixes.
  if (!(opts.attemptTimeoutS > 0)) usage("--attempt-timeout must be a positive number of seconds");
  if (!(Number.isInteger(opts.attempts) && opts.attempts > 0)) usage("--attempts must be a positive integer");
  if (!(opts.backoffS >= 0)) usage("--backoff must be zero or more seconds");
  if (!(opts.killGraceS >= 0)) usage("--kill-grace must be zero or more seconds");
  return { ...opts, command, label: opts.label ?? command.join(" ") };
}

// Signal the attempt's whole process group, so pnpm → playwright → sudo apt-get
// all go (sudo relays the signal to its root child). Windows has no groups.
function killAttempt(child, signal) {
  try {
    if (IS_WINDOWS) child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {
    // Already gone between the timer firing and the kill — nothing to stop.
  }
}

// Is anything in the attempt's process group still running? EPERM means a member
// exists that we may not signal (root apt-get under sudo) — still alive.
function groupAlive(child) {
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// After a timeout, the direct child (pnpm) dies at once, but sudo and the root
// apt-get/dpkg below it can live on holding the dpkg lock. Starting the next
// attempt then wastes it on "Could not get lock". So wait for the whole group to
// empty: SIGTERM, SIGKILL at the grace mark, then give up waiting at the limit.
async function reapGroup(child, killGraceMs) {
  killAttempt(child, "SIGTERM");
  if (IS_WINDOWS) return;
  const started = Date.now();
  let killed = false;
  while (groupAlive(child) && Date.now() - started < REAP_LIMIT_MS) {
    if (!killed && Date.now() - started >= killGraceMs) {
      killAttempt(child, "SIGKILL");
      killed = true;
    }
    await sleep(POLL_MS);
  }
  if (groupAlive(child)) console.log(`::warning::attempt's process group still alive after ${REAP_LIMIT_MS / 1000}s`);
}

/** One attempt: resolves to { code } on exit, or { timedOut: true } past the deadline. */
function runAttempt(command, timeoutMs, killGraceMs) {
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), { stdio: "inherit", detached: !IS_WINDOWS });
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      reapGroup(child, killGraceMs).then(() => resolve({ timedOut: true }));
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(deadline);
      console.error(`retry-bounded: could not start ${command[0]}: ${err.message}`);
      resolve({ code: 127 });
    });
    child.on("exit", (code, signal) => {
      // A timed-out attempt resolves once its whole group is gone, not here.
      if (timedOut) return;
      clearTimeout(deadline);
      resolve({ code: code ?? (signal ? 128 : 1) });
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  for (let attempt = 1; attempt <= opts.attempts; attempt++) {
    const result = await runAttempt(opts.command, opts.attemptTimeoutS * 1000, opts.killGraceS * 1000);
    if (result.code === 0) process.exit(0);
    const what = result.timedOut
      ? `timed out after ${opts.attemptTimeoutS}s`
      : `exited ${result.code}`;
    console.log(`::warning::${opts.label} ${what} (attempt ${attempt}/${opts.attempts})`);
    if (attempt === opts.attempts) break;
    if (opts.beforeRetry) {
      // Best effort: a repair that itself fails must not stop the next attempt.
      const repair = spawnSync(opts.beforeRetry, { shell: true, stdio: "inherit", timeout: BEFORE_RETRY_TIMEOUT_MS });
      if (repair.status !== 0) {
        const why = repair.error ? repair.error.message : `exited ${repair.status}`;
        console.log(`::warning::before-retry ${why}: ${opts.beforeRetry}`);
      }
    }
    await sleep(attempt * opts.backoffS * 1000);
  }
  console.log(`::error::${opts.label} failed after ${opts.attempts} attempts`);
  process.exit(1);
}

// Run only when invoked directly, never when imported (see affected-tests.mjs:
// Node realpaths import.meta.url but leaves argv[1] as typed).
const invokedDirectly = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();
if (invokedDirectly) await main();
