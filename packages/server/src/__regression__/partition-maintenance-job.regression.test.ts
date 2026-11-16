// spec-622 t-5 / ac-15 — the partition-maintenance Cloud Run job's entrypoint
// (scripts/partition-maintenance/run-job.mjs) reports to Slack ONLY when its final
// allowed attempt fails (dec-2 (a)), through the canary's notify path.
//
// The final-attempt rule, the message and the connection plan are pure exported
// functions; `runJob` takes its side effects (metadata fetch, the script spawn, the
// Slack post) as injectable dependencies. The Slack side is
// exercised for real: `postToSlack` from scripts/canary/notify.mjs posts to a local
// HTTP server standing in for the webhook, and the test counts what arrives.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
// @ts-expect-error - untyped job entrypoint script (no .d.ts)
import * as runJobModule from "../../../../scripts/partition-maintenance/run-job.mjs";
import {
  isFinalAttempt,
  buildFailureMessage,
  planConnection,
  buildDatabaseUrl,
  extractResultLine,
  runJob,
  spawnNodeScript,
  // @ts-expect-error - untyped job entrypoint script (no .d.ts)
} from "../../../../scripts/partition-maintenance/run-job.mjs";

const AC15 = "mindset-prod/memex-building-itself/specs/spec-622/acs/ac-15";
const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
// Built from parts so the repo's secret scanners don't read a test fixture as a real
// credential. The odd characters are what matter: they exercise URL-encoding and redaction.
const TOKEN = ["fake", "oauth-token_with/odd+chars="].join(".");
// Same reason: a credential-bearing URI is assembled, never written as one literal.
const pgUrl = (user: string, password: string, host: string) =>
  `${["postgresql", ""].join(":")}//${user}:${password}@${host}:5432/memex`;
const IAM_USER = "partition-maint-job@memex-ai-prod.iam";

// ── fake Slack webhook ──────────────────────────────────────────────────────
let webhook: Server;
let webhookUrl = "";
let posts: Array<{ text: string }> = [];

beforeAll(async () => {
  webhook = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      posts.push(JSON.parse(body));
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((r) => webhook.listen(0, "127.0.0.1", () => r()));
  webhookUrl = `http://127.0.0.1:${(webhook.address() as AddressInfo).port}/hook`;
});
afterAll(async () => {
  await new Promise<void>((r) => webhook.close(() => r()));
});
beforeEach(() => {
  posts = [];
});

type SpawnCall = { env: Record<string, string | undefined> };

function deps(opts: {
  attempt?: string;
  code: number;
  stdout?: string;
  stderr?: string;
  extraEnv?: Record<string, string | undefined>;
  tokenFails?: boolean;
}) {
  const calls: SpawnCall[] = [];
  const fetches: Array<{ url: string; headers: Record<string, string> }> = [];
  const env: Record<string, string | undefined> = {
    MAINT_ENV: "prod",
    MAX_RETRIES: "2",
    CLOUD_RUN_TASK_ATTEMPT: opts.attempt ?? "0",
    CLOUD_RUN_EXECUTION: "memex-partition-maintenance-abc12",
    DB_IAM_USER: IAM_USER,
    CLOUDSQL_CONNECTION_NAME: "memex-ai-prod:us-east4:memex-prod",
    SLACK_WEBHOOK_PROD: webhookUrl,
    SLACK_WEBHOOK_INT: "http://127.0.0.1:1/never",
    ...opts.extraEnv,
  };
  return {
    calls,
    fetches,
    run: () =>
      runJob({
        env,
        fetchImpl: async (url: string, init: { headers: Record<string, string> }) => {
          fetches.push({ url, headers: init.headers });
          if (opts.tokenFails) return { ok: false, status: 403, json: async () => ({}) };
          return { ok: true, status: 200, json: async () => ({ access_token: TOKEN, expires_in: 3599 }) };
        },
        spawnScript: async (childEnv: Record<string, string | undefined>) => {
          calls.push({ env: childEnv });
          return { code: opts.code, stdout: opts.stdout ?? "", stderr: opts.stderr ?? "" };
        },
        log: () => {},
      }),
  };
}

const FAILED_RESULT = '{"ok":false,"created":[],"dropped":[],"skipped":[{"name":"test_events_p20261108","reason":"lock_timeout"}]}';

describe("spec-622 ac-15: the final-attempt rule", () => {
  it("attempts 0 and 1 of max-retries 2 are not final; attempt 2 (and beyond) is", () => {
    tagAc(AC15);
    expect(isFinalAttempt("0", "2")).toBe(false);
    expect(isFinalAttempt("1", "2")).toBe(false);
    expect(isFinalAttempt("2", "2")).toBe(true);
    expect(isFinalAttempt("3", "2")).toBe(true);
    // CLOUD_RUN_TASK_ATTEMPT absent (a local run) counts as attempt 0.
    expect(isFinalAttempt(undefined, "2")).toBe(false);
  });

  it("a missing or malformed MAX_RETRIES errs toward alerting (every failure is final)", () => {
    tagAc(AC15);
    expect(isFinalAttempt("0", undefined)).toBe(true);
    expect(isFinalAttempt("0", "")).toBe(true);
    expect(isFinalAttempt("0", "two")).toBe(true);
  });
});

describe("spec-622 ac-15: Slack is told only when the final allowed attempt fails", () => {
  it("attempt 0 failing posts nothing, and the job exits with the script's code", async () => {
    tagAc(AC15);
    const d = deps({ attempt: "0", code: 1, stdout: FAILED_RESULT, stderr: "boom" });
    const out = await d.run();
    expect(out.exitCode).toBe(1);
    expect(out.posted).toBe(false);
    expect(posts).toHaveLength(0);
  });

  it("attempt 1 failing posts nothing", async () => {
    tagAc(AC15);
    const d = deps({ attempt: "1", code: 1, stdout: FAILED_RESULT, stderr: "boom" });
    const out = await d.run();
    expect(out.exitCode).toBe(1);
    expect(posts).toHaveLength(0);
  });

  it("attempt 2 failing posts exactly once to the prod webhook, naming env, exit code and the error", async () => {
    tagAc(AC15);
    const d = deps({
      attempt: "2",
      code: 3,
      stdout: `[partitions] starting\n${FAILED_RESULT}\n`,
      stderr: "[partitions] detach of test_events_p20261108 still blocked after 3 tries: canceling statement due to lock timeout\n",
    });
    const out = await d.run();
    expect(out.exitCode).toBe(3);
    expect(out.posted).toBe(true);
    expect(posts).toHaveLength(1);
    const text = posts[0].text;
    expect(text).toContain("prod");
    expect(text).toContain("Exit code 3");
    expect(text).toContain("lock timeout");
    expect(text).toContain("test_events_p20261108"); // from the JSON result line
    expect(text).toContain("memex-partition-maintenance-abc12"); // execution, for the logs
  });

  it("success on the final attempt posts nothing", async () => {
    tagAc(AC15);
    const d = deps({ attempt: "2", code: 0, stdout: '{"ok":true,"created":[],"dropped":["test_events_p20261110"]}' });
    const out = await d.run();
    expect(out.exitCode).toBe(0);
    expect(out.posted).toBe(false);
    expect(posts).toHaveLength(0);
  });

  it("int routes to SLACK_WEBHOOK_INT, matching how the canary picks a webhook per env", async () => {
    tagAc(AC15);
    const d = deps({
      attempt: "2",
      code: 1,
      stderr: "x",
      extraEnv: { MAINT_ENV: "int", SLACK_WEBHOOK_INT: webhookUrl, SLACK_WEBHOOK_PROD: "http://127.0.0.1:1/never" },
    });
    await d.run();
    expect(posts).toHaveLength(1);
    expect(posts[0].text).toContain("int");
  });

  it("the message never carries the access token, even if the script echoes it", async () => {
    tagAc(AC15);
    const d = deps({ attempt: "2", code: 1, stderr: `FATAL: password authentication failed (pw=${TOKEN})` });
    await d.run();
    expect(posts).toHaveLength(1);
    expect(posts[0].text).not.toContain(TOKEN);
    expect(posts[0].text).not.toContain(encodeURIComponent(TOKEN));
    expect(posts[0].text).toContain("password authentication failed");
  });

  it("a metadata-token failure is a failed run: exit 1, reported on the final attempt, script never started", async () => {
    tagAc(AC15);
    const d = deps({ attempt: "2", code: 0, tokenFails: true });
    const out = await d.run();
    expect(out.exitCode).toBe(1);
    expect(d.calls).toHaveLength(0);
    expect(posts).toHaveLength(1);
    expect(posts[0].text).toContain("access token");
  });
});

describe("spec-622 ac-15: the connection is the maintenance identity, never the migration user", () => {
  it("IAM auth: metadata token as password in an empty-host URL, plus CLOUD_SQL_SOCKET for the script", async () => {
    tagAc(AC15);
    const d = deps({ attempt: "0", code: 0 });
    await d.run();
    expect(d.fetches).toHaveLength(1);
    expect(d.fetches[0].url).toBe(
      // The minimal scope for Cloud SQL IAM database login, not the SA's default cloud-platform.
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=https://www.googleapis.com/auth/sqlservice.login",
    );
    expect(d.fetches[0].headers["Metadata-Flavor"]).toBe("Google");

    expect(d.calls).toHaveLength(1);
    const childEnv = d.calls[0].env;
    // The script's CLOUD_SQL_SOCKET contract: the socket directory names where, the URL
    // names only user, password and database (an empty host is accepted).
    expect(childEnv.CLOUD_SQL_SOCKET).toBe("/cloudsql/memex-ai-prod:us-east4:memex-prod");
    const url = childEnv.DATABASE_URL as string;
    expect(url).toMatch(/^postgres(ql)?:\/\/[^@/]+@\/memex$/);
    const u = new URL(url.replace(/@\//, "@socket.invalid/"));
    expect(decodeURIComponent(u.username)).toBe(IAM_USER);
    expect(decodeURIComponent(u.password)).toBe(TOKEN);
    expect(u.search).toBe("");
    // The script has no business holding the Slack webhooks.
    expect(childEnv.SLACK_WEBHOOK_PROD).toBeUndefined();
    expect(childEnv.SLACK_WEBHOOK_INT).toBeUndefined();
  });

  it("there is no loopback relay any more: the entrypoint exports none and opens no listener", () => {
    tagAc(AC15);
    expect("startSocketForwarder" in runJobModule).toBe(false);
    const src = readFileSync(join(REPO_ROOT, "scripts", "partition-maintenance", "run-job.mjs"), "utf-8");
    expect(src).not.toMatch(/createServer|\.listen\(/);
  });

  it("the plan names the Cloud Run Cloud SQL socket directory for the connection name", () => {
    tagAc(AC15);
    const plan = planConnection({ DB_IAM_USER: IAM_USER, CLOUDSQL_CONNECTION_NAME: "p:us-east4:i" });
    expect(plan.mode).toBe("iam");
    expect(plan.socketDir).toBe("/cloudsql/p:us-east4:i");
    expect(plan.user).toBe(IAM_USER);
  });

  it("fallback: DATABASE_URL from the job's own secret, with CLOUD_SQL_SOCKET when a connection name is set", async () => {
    tagAc(AC15);
    const secretUrl = pgUrl("partition_maint", "s3cr%2Bt", "localhost");
    const d = deps({ attempt: "0", code: 0, extraEnv: { DB_IAM_USER: undefined, DATABASE_URL: secretUrl } });
    await d.run();
    expect(d.fetches).toHaveLength(0);
    expect(d.calls[0].env.DATABASE_URL).toBe(secretUrl);
    expect(d.calls[0].env.CLOUD_SQL_SOCKET).toBe("/cloudsql/memex-ai-prod:us-east4:memex-prod");
  });

  it("fallback with an empty-host (socket-form) URL: accepted, and its password is still redacted", async () => {
    tagAc(AC15);
    const d = deps({
      attempt: "2",
      code: 1,
      stderr: "FATAL: password authentication failed (pw=Pa55-socket-secret)",
      extraEnv: { DB_IAM_USER: undefined, DATABASE_URL: "postgresql://partition_maint:Pa55-socket-secret@/memex" },
    });
    await d.run();
    expect(d.calls).toHaveLength(1);
    expect(posts).toHaveLength(1);
    expect(posts[0].text).not.toContain("Pa55-socket-secret");
  });

  it("fallback without a connection name: the URL as-is over TCP, and no inherited CLOUD_SQL_SOCKET", async () => {
    tagAc(AC15);
    const secretUrl = pgUrl("partition_maint", "pw", "db.internal");
    const d = deps({
      attempt: "0",
      code: 0,
      extraEnv: {
        DB_IAM_USER: undefined,
        CLOUDSQL_CONNECTION_NAME: undefined,
        DATABASE_URL: secretUrl,
        CLOUD_SQL_SOCKET: "/cloudsql/somewhere-else",
      },
    });
    await d.run();
    expect(d.calls[0].env.DATABASE_URL).toBe(secretUrl);
    expect(d.calls[0].env.CLOUD_SQL_SOCKET).toBeUndefined();
  });

  it("the REAL maintenance script accepts what the entrypoint hands it (it fails on the absent socket, not on config)", async () => {
    tagAc(AC15);
    const out = await runJob({
      env: {
        PATH: process.env.PATH,
        SYSTEMROOT: process.env.SYSTEMROOT,
        MAINT_ENV: "prod",
        MAX_RETRIES: "2",
        CLOUD_RUN_TASK_ATTEMPT: "2",
        DB_IAM_USER: IAM_USER,
        CLOUDSQL_CONNECTION_NAME: "no-such-project:us-east4:no-such-instance",
        SLACK_WEBHOOK_PROD: webhookUrl,
      },
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ access_token: TOKEN }) }),
      log: () => {},
    });
    expect(out.exitCode).not.toBe(0);
    expect(posts).toHaveLength(1);
    const text = posts[0].text;
    // The script got as far as connecting: none of its config refusals fired.
    expect(text).not.toMatch(/must still name|carries \?host=|absolute socket directory|DATABASE_URL is required|not a valid postgres URL/);
    expect(text).toContain("no-such-instance");
    expect(text).not.toContain(TOKEN);
  });

  it("refuses the migration user (`postgres`) outright, and says so on the final attempt", async () => {
    tagAc(AC15);
    const d = deps({
      attempt: "2",
      code: 0,
      extraEnv: { DB_IAM_USER: undefined, DATABASE_URL: "postgresql://postgres:pw-of-owner@localhost:5432/memex" },
    });
    const out = await d.run();
    expect(out.exitCode).toBe(1);
    expect(d.calls).toHaveLength(0);
    expect(posts).toHaveLength(1);
    expect(posts[0].text).toContain("migration user");
    expect(posts[0].text).not.toContain("pw-of-owner");
  });

  it("refuses a URL that could still log in as someone else (empty user, or a user= query parameter)", () => {
    tagAc(AC15);
    expect(() => planConnection({ DATABASE_URL: "postgresql://:pw@localhost/memex" })).toThrow(/user/);
    expect(() => planConnection({ DATABASE_URL: "postgresql://partition_maint:pw@localhost/memex?user=postgres" })).toThrow(
      /query/,
    );
  });

  it("the child gets no PG* variables that could override the planned identity", async () => {
    tagAc(AC15);
    const d = deps({ attempt: "0", code: 0, extraEnv: { PGUSER: "postgres", PGPASSWORD: "owner-pw", PGHOST: "elsewhere" } });
    await d.run();
    const childEnv = d.calls[0].env;
    expect(childEnv.PGUSER).toBeUndefined();
    expect(childEnv.PGPASSWORD).toBeUndefined();
    expect(childEnv.PGHOST).toBeUndefined();
  });

  it("an int job never falls back to the prod webhook", async () => {
    tagAc(AC15);
    const d = deps({
      attempt: "2",
      code: 1,
      stderr: "x",
      extraEnv: { MAINT_ENV: "int", SLACK_WEBHOOK_INT: undefined, SLACK_WEBHOOK_PROD: webhookUrl },
    });
    const out = await d.run();
    expect(out.posted).toBe(false);
    expect(posts).toHaveLength(0);
  });

  it("no identity configured at all is a config failure, not a silent no-op", () => {
    tagAc(AC15);
    expect(() => planConnection({})).toThrow(/DB_IAM_USER|DATABASE_URL/);
  });

  it("buildDatabaseUrl URL-encodes user and token, with an empty host for the socket", () => {
    tagAc(AC15);
    const url = buildDatabaseUrl({ user: IAM_USER, password: TOKEN, database: "memex" });
    expect(url).not.toContain(TOKEN);
    expect(url).toContain(encodeURIComponent(TOKEN));
    expect(url).toContain("partition-maint-job%40memex-ai-prod.iam");
    expect(url.endsWith("@/memex")).toBe(true);
  });
});

describe("spec-622 ac-15: message and output handling", () => {
  it("extractResultLine finds the last JSON object line on stdout", () => {
    tagAc(AC15);
    expect(extractResultLine('hello\n{"a":1}\nnoise\n{"b":2}\n')).toBe('{"b":2}');
    expect(extractResultLine("no json here\n{not json")).toBeNull();
  });

  it("keeps the error's own message line even when the stderr tail is all stack frames", () => {
    tagAc(AC15);
    const stderr = [
      'PostgresError: password authentication failed for user "partition_maint"',
      ...Array.from({ length: 20 }, (_, i) => `    at frame${i} (file:///app/x.js:${i}:1)`),
      "}",
    ].join("\n");
    const text = buildFailureMessage({ env: "prod", exitCode: 1, attempt: 2, maxRetries: 2, resultLine: null, stderr });
    expect(text).toContain('Error: `PostgresError: password authentication failed for user "partition_maint"`');
    expect(text).toContain("frame19");
  });

  it("buildFailureMessage names env, exit code, attempt and the stderr tail, and nothing it was told to redact", () => {
    tagAc(AC15);
    const text = buildFailureMessage({
      env: "prod",
      exitCode: 2,
      attempt: 2,
      maxRetries: 2,
      execution: "exec-1",
      resultLine: null,
      stderr: Array.from({ length: 40 }, (_, i) => `line ${i} secretvalue`).join("\n"),
      redact: ["secretvalue"],
    });
    expect(text).toContain("prod");
    expect(text).toContain("Exit code 2");
    expect(text).toContain("attempt 3 of 3");
    expect(text).toContain("line 39"); // the tail…
    expect(text).not.toContain("line 0 "); // …not the head
    expect(text).not.toContain("secretvalue");
  });
});

describe("spec-622 ac-15: the real child spawn", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "pm-job-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("spawnNodeScript returns the child's exit code and its stdout/stderr", async () => {
    tagAc(AC15);
    const script = join(dir, "fake-maint.mjs");
    writeFileSync(
      script,
      `console.log('[partitions] hi'); console.log(JSON.stringify({ok:false, saw: process.env.DATABASE_URL})); console.error('bad thing'); process.exit(3);\n`,
    );
    const res = await spawnNodeScript(script, { ...process.env, DATABASE_URL: "postgres://x" }, { tee: false });
    expect(res.code).toBe(3);
    expect(extractResultLine(res.stdout)).toBe('{"ok":false,"saw":"postgres://x"}');
    expect(res.stderr).toContain("bad thing");
  });

  it("a script that outlives the deadline is killed and reported as a failure (exit 124), so the final post still happens", async () => {
    tagAc(AC15);
    const script = join(dir, "hang.mjs");
    writeFileSync(script, "console.error('waiting on a lock'); setTimeout(() => {}, 60000);\n");
    const res = await spawnNodeScript(script, { ...process.env }, { tee: false, timeoutMs: 500 });
    expect(res.code).toBe(124);
    expect(res.stderr).toContain("deadline");
  });

  it("what is tee'd to the job's logs is redacted line by line, even when a secret spans chunks", async () => {
    tagAc(AC15);
    const script = join(dir, "leak.mjs");
    writeFileSync(
      script,
      `process.stdout.write('url=postgres://u:${"SECRET-TOKEN-1234".slice(0, 9)}'); setTimeout(() => { process.stdout.write('${"SECRET-TOKEN-1234".slice(9)}@h/db\\n'); process.stderr.write('pw SECRET-TOKEN-1234 end\\n'); }, 50);\n`,
    );
    const teed: string[] = [];
    const res = await spawnNodeScript(script, { ...process.env }, {
      tee: true,
      redact: ["SECRET-TOKEN-1234"],
      write: (_stream: string, text: string) => teed.push(text),
    });
    const all = teed.join("") + res.stdout + res.stderr;
    expect(all).not.toContain("SECRET-TOKEN-1234");
    expect(teed.join("")).toContain("url=postgres://u:[redacted]@h/db");
  });
});

/** Every source path of every COPY instruction (multi-source lines included). */
function copySources(dockerfile: string): string[] {
  return dockerfile
    .split(/\r?\n/)
    .filter((l) => /^COPY\s/.test(l))
    .flatMap((l) => l.trim().split(/\s+/).slice(1, -1).filter((t) => !t.startsWith("--")));
}

describe("spec-622 ac-15: the image", () => {
  const DOCKERFILE = readFileSync(join(REPO_ROOT, "scripts", "partition-maintenance", "Dockerfile"), "utf-8");

  const PM_DIR = join(REPO_ROOT, "scripts", "partition-maintenance");

  it("installs only postgres, from a committed lock whose version AND integrity match pnpm-lock.yaml [per std-24]", () => {
    tagAc(AC15);
    const pnpmLock = readFileSync(join(REPO_ROOT, "pnpm-lock.yaml"), "utf-8");
    const entries = [...pnpmLock.matchAll(/^ {2}postgres@(\d+\.\d+\.\d+):\r?\n {4}resolution: \{integrity: (sha512-[A-Za-z0-9+/=]+)\}/gm)];
    expect(entries).toHaveLength(1);
    const [, pnpmVersion, pnpmIntegrity] = entries[0];

    const pkg = JSON.parse(readFileSync(join(PM_DIR, "package.json"), "utf-8"));
    expect(pkg.private).toBe(true);
    expect(pkg.dependencies).toEqual({ postgres: pnpmVersion });
    expect(pkg.devDependencies).toBeUndefined();
    expect(pkg.scripts).toBeUndefined();

    const npmLock = JSON.parse(readFileSync(join(PM_DIR, "package-lock.json"), "utf-8"));
    expect(npmLock.lockfileVersion).toBe(3);
    expect(Object.keys(npmLock.packages).sort()).toEqual(["", "node_modules/postgres"]);
    const locked = npmLock.packages["node_modules/postgres"];
    expect(locked.version).toBe(pnpmVersion);
    expect(locked.integrity).toBe(pnpmIntegrity);
    expect(locked.resolved).toBe(`https://registry.npmjs.org/postgres/-/postgres-${pnpmVersion}.tgz`);

    // Installed from the lock, with no lifecycle scripts, and in exactly one place.
    const installs = DOCKERFILE.split("\n").filter((l) => !/^\s*#/.test(l) && /\bnpm (install|i|ci)\b/.test(l));
    expect(installs).toHaveLength(1);
    expect(installs[0]).toMatch(/npm ci\b.*--ignore-scripts/);
    expect(installs[0]).toContain("--omit=dev");
  });

  it("the base image is the .nvmrc Node release, pinned by digest", () => {
    tagAc(AC15);
    const nvmrc = readFileSync(join(REPO_ROOT, ".nvmrc"), "utf-8").trim();
    // Split on CRLF too: a Windows checkout with core.autocrlf=true writes this file with CRLF.
    const froms = DOCKERFILE.split(/\r?\n/).filter((l) => /^FROM\s/i.test(l));
    expect(froms).toHaveLength(1);
    // Escape every regex metacharacter (backslash included), not just the dots of a version.
    const nvmrcPattern = nvmrc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    expect(froms[0]).toMatch(new RegExp(`^FROM node:${nvmrcPattern}-alpine@sha256:[0-9a-f]{64}$`));
  });

  it("the image's package.json is not a pnpm workspace package", () => {
    tagAc(AC15);
    const ws = readFileSync(join(REPO_ROOT, "pnpm-workspace.yaml"), "utf-8");
    const globs = [...ws.matchAll(/^\s*-\s*["']?([^"'\n]+)["']?\s*$/gm)].map((m) => m[1].trim());
    expect(globs.length).toBeGreaterThan(0);
    for (const g of globs) expect(g.startsWith("scripts")).toBe(false);
  });

  it("copies the maintenance script, the canary notifier and the entrypoint, and every COPY source exists", () => {
    tagAc(AC15);
    expect(DOCKERFILE).toContain("packages/server/scripts/maintain-test-events-partitions.mjs");
    expect(DOCKERFILE).toContain("scripts/canary/notify.mjs");
    expect(DOCKERFILE).toContain('ENTRYPOINT ["node", "scripts/partition-maintenance/run-job.mjs"]');
    for (const src of copySources(DOCKERFILE)) {
      expect(existsSync(join(REPO_ROOT, src)), `COPY source ${src}`).toBe(true);
    }
  });

  it("copies the shared integrity module beside the maintenance script, and every relative import the script makes", () => {
    tagAc(AC15);
    const sources = copySources(DOCKERFILE);
    expect(sources).toContain("packages/server/scripts/test-events-integrity.mjs");
    expect(DOCKERFILE).toMatch(
      /^COPY packages\/server\/scripts\/test-events-integrity\.mjs \.\/packages\/server\/scripts\/test-events-integrity\.mjs$/m,
    );
    // Whatever the script imports relatively must be in the image, at the same relative path.
    const script = readFileSync(join(REPO_ROOT, "packages", "server", "scripts", "maintain-test-events-partitions.mjs"), "utf-8");
    for (const m of script.matchAll(/^\s*import\s[^;]*?from\s+["'](\.{1,2}\/[^"']+)["']/gm)) {
      const rel = join("packages/server/scripts", m[1]).replace(/\\/g, "/");
      expect(sources, `the script imports ${m[1]}`).toContain(rel);
    }
  });
});
