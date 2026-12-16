#!/usr/bin/env node
// spec-622 t-5 (dec-1, dec-2 (a)): entrypoint of the memex-partition-maintenance Cloud
// Run job. Cloud Scheduler starts it once a day at 01:00 UTC; it runs
// packages/server/scripts/maintain-test-events-partitions.mjs as the maintenance
// identity and exits with that script's code.
//
// CONNECTION — as the maintenance identity, never the migration user [per std-36]:
//   (a) Cloud SQL IAM database auth, when DB_IAM_USER and CLOUDSQL_CONNECTION_NAME are
//       set: an OAuth access token from the metadata server is the password, and the DB
//       user is the job SA's email without `.gserviceaccount.com`. No password exists.
//   (b) otherwise DATABASE_URL, injected from the job's OWN Secret Manager secret.
//   A URL whose user is `postgres` (the migration user, memex-prod-db-password) is
//   refused outright.
//
// SOCKET. Cloud Run mounts the Cloud SQL connector as a unix socket directory at
// /cloudsql/<conn> (`--set-cloudsql-instances`). The maintenance script honours
// CLOUD_SQL_SOCKET (spec-622 t-1): with it set, DATABASE_URL supplies only the user,
// password, port and database, and an empty-host URL (`postgres://user:pass@/memex`) is
// accepted. So this entrypoint derives CLOUD_SQL_SOCKET=/cloudsql/<conn> from
// CLOUDSQL_CONNECTION_NAME and hands the script an empty-host URL; nothing is relayed.
// Without a connection name (a local run), a fallback URL is passed as-is over TCP and
// any inherited CLOUD_SQL_SOCKET is removed, so the URL alone decides where to connect.
//
// FAILURE REPORTING (dec-2 (a), ac-15). Cloud Run retries a failed task up to
// MAX_RETRIES times (provisioning sets --max-retries 2 and MAX_RETRIES=2). Only the
// final allowed attempt (CLOUD_RUN_TASK_ATTEMPT, 0-based, >= MAX_RETRIES) posts to
// Slack, through the canary's notify path and the per-env webhook the canary uses.
// Earlier failing attempts post nothing: Cloud Run is about to retry them. The message
// names the env, the exit code, the script's JSON result line and the tail of its
// stderr; the access token and any URL password are redacted from all of it.
//
// TWO JOBS, ONE IMAGE (spec-676 t-4). MAINT_TASK selects which maintenance script this
// entrypoint runs, from a fixed list:
//   partitions (the default)   maintain-test-events-partitions.mjs — the job described above
//   prune-stale-test-names     prune-stale-test-names.mjs — the memex-stale-test-name-prune
//                              job (scripts/partition-maintenance/deploy-prune-job.sh), which
//                              deletes test_event_latest rows whose test stopped reporting
// Everything else — identity, socket, deadline, retries, the final-attempt Slack post — is
// the same for both. A value outside the list is a config failure: nothing is run.
//
// Env (wired by scripts/partition-maintenance/deploy-partition-job.sh and deploy-prune-job.sh):
//   MAINT_ENV                    int | prod
//   MAINT_TASK                   partitions (default) | prune-stale-test-names
//   MAX_RETRIES                  the job's --max-retries (2)
//   MAINT_DEADLINE_SECONDS       kill the script after this long (default 540, under
//                                the 600s --task-timeout, so the post still runs)
//   DB_IAM_USER                  partition-maint-job@<project>.iam      (mode a)
//   CLOUDSQL_CONNECTION_NAME     <project>:us-east4:<instance>
//   DB_NAME                      default memex
//   DATABASE_URL                 secret, only in mode b
//   SLACK_WEBHOOK_PROD | SLACK_WEBHOOK_INT   secret, matching MAINT_ENV
//   CLOUD_RUN_TASK_ATTEMPT, CLOUD_RUN_EXECUTION   set by Cloud Run

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { postToSlack } from "../canary/notify.mjs";

// `scopes=` asks for the one OAuth scope Cloud SQL IAM database login needs, instead of the
// service account's default cloud-platform scope: a token that leaked could log in to the
// database as this identity and do nothing else.
export const METADATA_TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token" +
  "?scopes=https://www.googleapis.com/auth/sqlservice.login";
const scriptPath = (name) => fileURLToPath(new URL(`../../packages/server/scripts/${name}`, import.meta.url));
/** What MAINT_TASK may select. `title` and `advice` open the failure message. */
export const TASKS = Object.freeze({
  partitions: Object.freeze({
    script: scriptPath("maintain-test-events-partitions.mjs"),
    title: "test_events partition maintenance failed",
    advice: "The next scheduled run is 01:00 UTC. If the disk is filling, see std-56.",
  }),
  "prune-stale-test-names": Object.freeze({
    script: scriptPath("prune-stale-test-names.mjs"),
    title: "stale test-name prune failed",
    advice:
      "Nothing is at risk: the rows it would have removed stay until the next scheduled run. " +
      "Its run records are in test_name_prune_runs.",
  }),
});
const DEFAULT_TASK = "partitions";
const WEBHOOK_VAR = { prod: "SLACK_WEBHOOK_PROD", int: "SLACK_WEBHOOK_INT" };
const MIGRATION_USER = "postgres";
const STDERR_TAIL_LINES = 12;
const STDERR_TAIL_CHARS = 1200;
const RESULT_LINE_CHARS = 600;
const CAPTURE_LIMIT = 64 * 1024;
const NETWORK_TIMEOUT_MS = 10_000;
// Below the job's --task-timeout (600s) so the final-attempt post still has time to run.
const DEFAULT_DEADLINE_SECONDS = 540;

class ConfigError extends Error {}

// ── pure rules ────────────────────────────────────────────────────────────────

function parseNonNegativeInt(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  if (!/^\d+$/.test(String(raw).trim())) return null;
  return Number.parseInt(String(raw).trim(), 10);
}

/**
 * Is this the last attempt Cloud Run will make? CLOUD_RUN_TASK_ATTEMPT is 0-based, so
 * with MAX_RETRIES=2 the attempts are 0, 1, 2 and only 2 is final. A missing or
 * malformed MAX_RETRIES errs toward alerting: every failure is then treated as final.
 */
export function isFinalAttempt(attemptRaw, maxRetriesRaw) {
  const maxRetries = parseNonNegativeInt(maxRetriesRaw);
  if (maxRetries === null) return true;
  const attempt = parseNonNegativeInt(attemptRaw) ?? 0;
  return attempt >= maxRetries;
}

/** Which connection the job will make. Throws ConfigError when none is configured. */
export function planConnection(env) {
  const database = env.DB_NAME || "memex";
  const conn = env.CLOUDSQL_CONNECTION_NAME || "";
  // The socket DIRECTORY, which is what the script's CLOUD_SQL_SOCKET takes.
  const socketDir = conn ? `/cloudsql/${conn}` : null;
  if (env.DB_IAM_USER && conn) {
    if (env.DB_IAM_USER === MIGRATION_USER) {
      throw new ConfigError("refusing to connect as the migration user (`postgres`)");
    }
    return { mode: "iam", user: env.DB_IAM_USER, database, socketDir };
  }
  if (env.DATABASE_URL) {
    let parsed;
    try {
      // `postgres://user:pass@/memex` (empty host, the natural socket form the script
      // accepts) is refused by WHATWG URL; read it with a placeholder host, as the script does.
      parsed = new URL(env.DATABASE_URL.replace(/@\//, "@socket.invalid/"));
    } catch {
      throw new ConfigError("DATABASE_URL is not a valid URL");
    }
    const user = decodeURIComponent(parsed.username);
    // postgres.js falls back to PGUSER for an empty username and forwards unknown query
    // parameters (e.g. `?user=`) as startup parameters: either could log in as someone
    // other than the user named here, so both are refused.
    if (!user) throw new ConfigError("DATABASE_URL names no user");
    if (parsed.search) throw new ConfigError("DATABASE_URL must carry no query parameters");
    if (user === MIGRATION_USER) {
      throw new ConfigError(
        "refusing to connect as the migration user (`postgres`): the job must use its own identity",
      );
    }
    return { mode: "url", url: env.DATABASE_URL, user, database, socketDir };
  }
  throw new ConfigError(
    "no maintenance identity configured: set DB_IAM_USER + CLOUDSQL_CONNECTION_NAME (IAM auth) or DATABASE_URL",
  );
}

/** An empty-host URL for the script's CLOUD_SQL_SOCKET mode: user, password, database. */
export function buildDatabaseUrl({ user, password, database }) {
  const auth = `${encodeURIComponent(user)}:${encodeURIComponent(password)}`;
  return `postgres://${auth}@/${encodeURIComponent(database)}`;
}

/** The last stdout line that parses as a JSON object: the script's result line. */
export function extractResultLine(stdout) {
  const lines = String(stdout ?? "").split(/\r?\n/).reverse();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return line;
    } catch {
      // not the result line
    }
  }
  return null;
}

function redactAll(text, secrets) {
  let out = String(text ?? "");
  for (const s of secrets) {
    if (!s || s.length < 6) continue;
    for (const form of new Set([s, encodeURIComponent(s)])) out = out.split(form).join("[redacted]");
  }
  return out;
}

function tail(text, lines, chars) {
  const kept = String(text ?? "").trimEnd().split(/\r?\n/).slice(-lines).join("\n");
  return kept.length > chars ? `…${kept.slice(-chars)}` : kept;
}

/** The last stderr line that states an error (`XxxError: …`, `ERROR:`, `FATAL:`). */
function errorHeadline(text) {
  const lines = String(text ?? "").split(/\r?\n/).reverse();
  const hit = lines.find((l) => /\b[A-Za-z]*Error: |\bERROR: |\bFATAL: /.test(l) && !/^\s+at /.test(l));
  return hit ? hit.trim().slice(0, 300) : null;
}

export function buildFailureMessage({ env, exitCode, attempt, maxRetries, execution, resultLine, stderr, redact = [], task = DEFAULT_TASK }) {
  const of = maxRetries === null || maxRetries === undefined ? "" : ` of ${maxRetries + 1}`;
  const { title, advice } = Object.hasOwn(TASKS, task) ? TASKS[task] : TASKS[DEFAULT_TASK];
  const lines = [
    `🚨 *${title} — ${env}*`,
    `Exit code ${exitCode} on attempt ${attempt + 1}${of}; Cloud Run's retries are exhausted. ${advice}`,
  ];
  if (execution) lines.push(`Execution: \`${execution}\``);
  const result = resultLine ? redactAll(resultLine, redact) : null;
  lines.push(
    result
      ? `Result: \`${result.length > RESULT_LINE_CHARS ? `${result.slice(0, RESULT_LINE_CHARS)}…` : result}\``
      : "_No result line was written._",
  );
  const cleanErr = redactAll(stderr, redact);
  // A stack trace's tail is all frames; keep the line that says what went wrong.
  const headline = errorHeadline(cleanErr);
  if (headline) lines.push(`Error: \`${headline}\``);
  const errTail = tail(cleanErr, STDERR_TAIL_LINES, STDERR_TAIL_CHARS);
  if (errTail) lines.push(`stderr (last lines):\n\`\`\`\n${errTail}\n\`\`\``);
  return lines.join("\n");
}

// ── side effects (injectable) ─────────────────────────────────────────────────

export async function fetchAccessToken(fetchImpl) {
  let res;
  try {
    res = await fetchImpl(METADATA_TOKEN_URL, {
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
    });
  } catch (err) {
    throw new ConfigError(`could not reach the metadata server for an access token: ${err?.message ?? err}`);
  }
  if (!res.ok) throw new ConfigError(`the metadata server refused an access token (HTTP ${res.status})`);
  const body = await res.json();
  if (!body?.access_token) throw new ConfigError("the metadata server returned no access token");
  return body.access_token;
}

function capped(buf, chunk) {
  const next = buf + chunk;
  return next.length > CAPTURE_LIMIT ? next.slice(-CAPTURE_LIMIT) : next;
}

/**
 * Line-buffered, redacting sink for one child stream. Whole lines are redacted before
 * they are written to our logs or captured, so a secret split across two chunks is
 * still caught. Redaction here does not rely on the child never printing a secret.
 */
function lineSink(onLine) {
  let pending = "";
  return {
    push(chunk) {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const l of lines) onLine(`${l}\n`);
    },
    flush() {
      if (pending) onLine(pending);
      pending = "";
    },
  };
}

const defaultWrite = (stream, text) => (stream === "stdout" ? process.stdout : process.stderr).write(text);

/**
 * Run a node script, tee its (redacted) output to ours for Cloud Logging, and capture
 * it. A script still running at `timeoutMs` is killed and reported as exit 124, so a
 * DDL stuck behind a lock cannot run the task into Cloud Run's own timeout — which
 * would kill this process too, before the final-attempt post.
 */
export function spawnNodeScript(scriptPath, childEnv, { tee = true, redact = [], timeoutMs = 0, write = defaultWrite } = {}) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const child = spawn(process.execPath, [scriptPath], { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    const out = lineSink((line) => {
      const clean = redactAll(line, redact);
      if (tee) write("stdout", clean);
      stdout = capped(stdout, clean);
    });
    const err = lineSink((line) => {
      const clean = redactAll(line, redact);
      if (tee) write("stderr", clean);
      stderr = capped(stderr, clean);
    });
    child.stdout.on("data", (c) => out.push(c.toString()));
    child.stderr.on("data", (c) => err.push(c.toString()));
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
          }, timeoutMs)
        : null;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      out.flush();
      err.flush();
      resolve(result(stdout, stderr));
    };
    child.on("error", (e) => finish((o, s) => ({ code: 1, stdout: o, stderr: `${s}\nfailed to start the script: ${e.message}` })));
    child.on("close", (code) =>
      finish((o, s) =>
        timedOut
          ? { code: 124, stdout: o, stderr: `${s}\n[partition-job] killed: the script passed its ${Math.round(timeoutMs / 1000)}s deadline` }
          : { code: code ?? 1, stdout: o, stderr: s },
      ),
    );
  });
}

function childEnvFrom(env, databaseUrl, socketDir) {
  const out = { ...env, DATABASE_URL: databaseUrl };
  for (const v of Object.values(WEBHOOK_VAR)) delete out[v];
  // libpq-style PG* variables are postgres.js fallbacks that could change who the
  // script connects as; the URL (plus the socket below) is the whole identity.
  for (const k of Object.keys(out)) if (k.startsWith("PG")) delete out[k];
  // Where to connect is the plan's decision alone: set from the connection name, and an
  // inherited value is removed when there is none.
  if (socketDir) out.CLOUD_SQL_SOCKET = socketDir;
  else delete out.CLOUD_SQL_SOCKET;
  return out;
}

function deadlineMs(env) {
  const s = parseNonNegativeInt(env.MAINT_DEADLINE_SECONDS);
  return (s ?? DEFAULT_DEADLINE_SECONDS) * 1000;
}

function withTimeout(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** One job run. Returns { exitCode, posted }; never throws. */
export async function runJob({
  env = process.env,
  fetchImpl = fetch,
  spawnScript = (childEnv, opts, script) => spawnNodeScript(script, childEnv, opts),
  post = postToSlack,
  log = (m) => console.error(m),
} = {}) {
  const maintEnv = env.MAINT_ENV === "prod" || env.MAINT_ENV === "int" ? env.MAINT_ENV : "unknown";
  const secrets = [];
  const taskName = env.MAINT_TASK || DEFAULT_TASK;
  // Object.hasOwn: a name such as "constructor" must not resolve through the prototype.
  const task = Object.hasOwn(TASKS, taskName) ? TASKS[taskName] : null;
  let result; // every path below assigns it: the spawn on success, the catch on any error

  try {
    if (maintEnv === "unknown") throw new ConfigError(`MAINT_ENV must be int or prod (got "${env.MAINT_ENV ?? ""}")`);
    if (task === null) {
      throw new ConfigError(`MAINT_TASK must be one of ${Object.keys(TASKS).join(", ")} (got "${taskName}")`);
    }
    const plan = planConnection(env);
    if (plan.mode === "url") secrets.push(plan.url, safePassword(plan.url));

    let databaseUrl;
    if (plan.mode === "iam") {
      const token = await fetchAccessToken(fetchImpl);
      secrets.push(token);
      databaseUrl = buildDatabaseUrl({ user: plan.user, password: token, database: plan.database });
    } else {
      databaseUrl = plan.url;
    }
    secrets.push(databaseUrl);
    log(
      `[partition-job] env=${maintEnv} identity=${plan.mode}:${plan.user} via=${plan.socketDir ? "socket" : "url"} attempt=${env.CLOUD_RUN_TASK_ATTEMPT ?? "0"}`,
    );
    if (taskName !== DEFAULT_TASK) log(`[partition-job] task=${taskName}`);
    result = await spawnScript(
      childEnvFrom(env, databaseUrl, plan.socketDir),
      { redact: secrets, timeoutMs: deadlineMs(env) },
      task.script,
    );
  } catch (err) {
    const message = err instanceof ConfigError ? err.message : `unexpected error: ${err?.message ?? err}`;
    result = { code: 1, stdout: "", stderr: `[partition-job] ${redactAll(message, secrets)}` };
    log(result.stderr);
  }

  const exitCode = result.code;
  if (exitCode === 0) return { exitCode, posted: false };

  if (!isFinalAttempt(env.CLOUD_RUN_TASK_ATTEMPT, env.MAX_RETRIES)) {
    log(`[partition-job] exit ${exitCode} on attempt ${env.CLOUD_RUN_TASK_ATTEMPT ?? "0"}; Cloud Run will retry, not posting`);
    return { exitCode, posted: false };
  }

  const text = buildFailureMessage({
    env: maintEnv,
    exitCode,
    attempt: parseNonNegativeInt(env.CLOUD_RUN_TASK_ATTEMPT) ?? 0,
    maxRetries: parseNonNegativeInt(env.MAX_RETRIES),
    execution: env.CLOUD_RUN_EXECUTION,
    resultLine: extractResultLine(result.stdout),
    stderr: result.stderr,
    redact: secrets,
    task: taskName,
  });
  // This env's own webhook only: an int job must never post to the prod channel.
  const webhook = env[WEBHOOK_VAR[maintEnv]];
  let posted = false;
  try {
    posted = (await withTimeout(post(webhook, text), NETWORK_TIMEOUT_MS, "Slack post")) === true;
  } catch (err) {
    log(`[partition-job] Slack post failed: ${err?.message ?? err}`);
  }
  return { exitCode, posted };
}

function safePassword(url) {
  try {
    // Same placeholder as planConnection, so an empty-host URL's password is redacted too.
    return decodeURIComponent(new URL(url.replace(/@\//, "@socket.invalid/")).password);
  } catch {
    return "";
  }
}

if (process.argv[1] && process.argv[1].endsWith("run-job.mjs") && process.argv[1].includes("partition-maintenance")) {
  // exitCode, not process.exit(): let piped stdout (the result line) drain first.
  runJob().then(({ exitCode }) => {
    process.exitCode = exitCode;
  });
}
