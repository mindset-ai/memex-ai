// spec-676 t-6: scripts/provision-alerts.sh plans and creates the four crash and heavy-read
// alerts, and a second run changes nothing.
//
// The script runs as an operator runs it: a real bash process, with a recording `gcloud` on
// PATH that keeps the "project" (its log metrics and alert policies) in a temp directory. So
// the idempotency case is the real one: run, then run again against what the first run made.
//
// Lives in @memex/shared for the reason the other script tests do: scripts/ has no suite of
// its own, and this package's suite runs in CI.
//
// NOT TAGGED to spec-676 ac-10 on purpose. ac-10 is "the alert reaches the on-call channel
// on int and prod", which only the int proof in the script's header can show. A green here
// says the plan is right, not that anyone was notified.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SCRIPT = join(REPO_ROOT, 'scripts', 'provision-alerts.sh');
const PROJECT = 'fake-project-int';
const CHANNEL = `projects/${PROJECT}/notificationChannels/1`;

const NAMES = {
  heapCrash: 'memex heap out-of-memory crash (spec-676)',
  memoryLimit: 'memex container memory limit exceeded (spec-676)',
  crashLoop: 'memex instance crash loop (spec-676)',
  heavyRead: 'memex heavy board read (spec-676)',
};
const SPEC_665_NAMES = [
  'memex 5xx burst (spec-665)',
  'memex ingest backlog above threshold (spec-665)',
  'memex emission gate would-shed rate (spec-665)',
];
const METRICS = [
  'memex_ingest_backlog_total',
  'memex_emission_shed_requests',
  'memex_instance_starts',
  'memex_board_read_heavy',
  'memex_board_read_slow',
];

// A `gcloud` that answers only the calls the script makes, from files in GCLOUD_STUB_STATE.
// Anything else exits 9, so a new gcloud call in the script fails here instead of passing.
const GCLOUD_STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const state = process.env.GCLOUD_STUB_STATE;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(state, "calls.log"), JSON.stringify(args) + "\\n");
const is = (...words) => words.every((w, i) => args[i] === w);
const after = (flag) => args[args.indexOf(flag) + 1];
const policiesFile = path.join(state, "policies.json");
const policies = () => (fs.existsSync(policiesFile) ? JSON.parse(fs.readFileSync(policiesFile, "utf8")) : []);
if (is("secrets", "versions", "access")) {
  process.stdout.write(fs.readFileSync(path.join(state, "deploy.env"), "utf8"));
} else if (is("beta", "monitoring", "channels", "list") || is("beta", "monitoring", "channels", "describe")) {
  // no channels to list; every named channel exists
} else if (is("monitoring", "policies", "list")) {
  process.stdout.write(JSON.stringify(policies()));
} else if (is("monitoring", "policies", "create")) {
  fs.writeFileSync(policiesFile, JSON.stringify([...policies(), JSON.parse(fs.readFileSync(after("--policy-from-file"), "utf8"))]));
} else if (is("logging", "metrics", "describe")) {
  if (!fs.existsSync(path.join(state, "metric-" + args[3] + ".json"))) {
    process.stderr.write("ERROR: (gcloud.logging.metrics.describe) NOT_FOUND: Metric " + args[3] + " does not exist.\\n");
    process.exit(1);
  }
} else if (is("logging", "metrics", "create")) {
  fs.copyFileSync(after("--config-from-file"), path.join(state, "metric-" + args[3] + ".json"));
} else {
  process.stderr.write("gcloud stub: unexpected call " + JSON.stringify(args) + "\\n");
  process.exit(9);
}
`;

const DEPLOY_ENV = `GCP_PROJECT="${PROJECT}"
REGION="us-fake1"
CLOUD_SQL_INSTANCE_NAME="fake-sql"
DB_NAME="memex"
DB_USER="postgres"
DB_PASS="unused"
SERVICE="memex-api"
STATIC_BUCKET="gs://fake-bucket"
URL_MAP_NAME="fake-url-map"
PUBLIC_HOST="fake.example.com"
API_PUBLIC_HOST="fake.example.com"
GOOGLE_CLIENT_ID="fake-client"
EMAIL_FROM="Fake <support@example.com>"
SLACK_CLIENT_ID="fake-slack"
`;

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh fake project: a state directory and a bin directory holding the gcloud stub. */
function fakeProject(): { state: string; bin: string } {
  const root = mkdtempSync(join(tmpdir(), 'spec676-alerts-'));
  tempDirs.push(root);
  const state = join(root, 'state');
  const bin = join(root, 'bin');
  for (const dir of [state, bin, join(root, 'tmp')]) mkdirSync(dir);
  writeFileSync(join(state, 'deploy.env'), DEPLOY_ENV);
  writeFileSync(join(bin, 'gcloud'), GCLOUD_STUB);
  chmodSync(join(bin, 'gcloud'), 0o755);
  return { state, bin };
}

function provision(project: { state: string; bin: string }, env: Record<string, string> = {}) {
  const res = spawnSync('bash', [SCRIPT], {
    encoding: 'utf-8',
    env: {
      PATH: `${project.bin}${delimiter}${process.env.PATH ?? ''}`,
      HOME: process.env.HOME ?? '',
      // The script keeps its plan and bodies under TMPDIR; keep them inside the fake project.
      TMPDIR: join(project.state, '..', 'tmp'),
      GCLOUD_STUB_STATE: project.state,
      ENV: 'int',
      // Force the canonical-secret path so a developer's local deploy.int.env is never read.
      DEPLOY_CONFIG_SOURCE: 'secret',
      DEPLOY_CONFIG_PROJECT: PROJECT,
      ...env,
    },
  });
  return { status: res.status, out: res.stdout, err: res.stderr };
}

function calls(project: { state: string }): string[][] {
  const file = join(project.state, 'calls.log');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
}
const creates = (project: { state: string }) => calls(project).filter((c) => c.includes('create'));

type Condition = {
  displayName: string;
  conditionMatchedLog?: { filter: string };
  conditionThreshold?: { filter: string; thresholdValue: number; duration: string; aggregations: { alignmentPeriod: string }[] };
};
type Policy = {
  displayName: string;
  severity?: string;
  notificationChannels: string[];
  conditions: Condition[];
  alertStrategy?: { notificationRateLimit?: { period: string }; autoClose?: string };
};

function createdPolicies(project: { state: string }): Map<string, Policy> {
  const list = JSON.parse(readFileSync(join(project.state, 'policies.json'), 'utf-8')) as Policy[];
  return new Map(list.map((p) => [p.displayName, p]));
}
function createdMetric(project: { state: string }, name: string): { filter: string; labelExtractors?: Record<string, string> } {
  return JSON.parse(readFileSync(join(project.state, `metric-${name}.json`), 'utf-8'));
}

describe('spec-676 t-6: provision-alerts.sh — crash and heavy-read alerts', () => {
  it('a dry run prints the whole plan, bodies included, and changes nothing', () => {
    const project = fakeProject();
    const res = provision(project, { DRY_RUN: '1' });
    expect(res.status, res.err).toBe(0);

    for (const name of [...SPEC_665_NAMES, ...Object.values(NAMES)]) {
      expect(res.out).toContain(`create alert policy '${name}'`);
      expect(res.out).toContain(`"displayName": "${name}"`);
    }
    for (const metric of METRICS) expect(res.out).toContain(`create log metric ${metric}`);

    // The filters, as they will be sent (JSON-escaped in the printed bodies).
    expect(res.out).toContain('textPayload:\\"JavaScript heap out of memory\\" OR textPayload:\\"Container terminated on signal 6\\"');
    expect(res.out).toContain('textPayload:\\"Memory limit of\\" AND textPayload:\\"exceeded\\"');
    expect(res.out).toContain('textPayload:\\"Starting new instance\\"');
    expect(res.out).toContain('metric.labels.reason != \\"DEPLOYMENT_ROLLOUT\\"');
    expect(res.out).toContain('jsonPayload.event=\\"docs_list_timing\\" AND jsonPayload.counts.acHealthRows>50000');
    expect(res.out).toContain('jsonPayload.event=\\"docs_list_timing\\" AND jsonPayload.totalMs>2000');
    expect(res.out).toContain('resource.labels.service_name=(\\"memex-api\\" OR \\"memex-ingest\\")');

    expect(res.out.match(/^\[dry-run\] gcloud logging metrics create /gm)).toHaveLength(METRICS.length);
    expect(res.out.match(/^\[dry-run\] gcloud monitoring policies create /gm)).toHaveLength(7);
    // No channel was given: the plan uses the placeholder and says so.
    expect(res.out).toContain('CHANNEL_ID_PLACEHOLDER');
    expect(creates(project)).toEqual([]);
    expect(existsSync(join(project.state, 'policies.json'))).toBe(false);
  });

  it('creates the four policies with the documented defaults, for both services', () => {
    const project = fakeProject();
    const res = provision(project, { NOTIFICATION_CHANNELS: CHANNEL });
    expect(res.status, res.err).toBe(0);
    const policies = createdPolicies(project);
    expect([...policies.keys()]).toEqual([...SPEC_665_NAMES, ...Object.values(NAMES)]);

    // The two crash alerts: one matching line is enough, on either service.
    for (const name of [NAMES.heapCrash, NAMES.memoryLimit]) {
      const policy = policies.get(name)!;
      expect(policy.conditions).toHaveLength(1);
      const filter = policy.conditions[0].conditionMatchedLog!.filter;
      expect(filter).toContain('resource.type="cloud_run_revision"');
      expect(filter).toContain('resource.labels.service_name=("memex-api" OR "memex-ingest")');
      expect(policy.alertStrategy).toEqual({ notificationRateLimit: { period: '300s' }, autoClose: '1800s' });
      expect(policy.severity).toBe('CRITICAL');
      expect(policy.notificationChannels).toEqual([CHANNEL]);
    }
    expect(policies.get(NAMES.heapCrash)!.conditions[0].conditionMatchedLog!.filter).toContain(
      '(textPayload:"JavaScript heap out of memory" OR textPayload:"Container terminated on signal 6")',
    );
    expect(policies.get(NAMES.memoryLimit)!.conditions[0].conditionMatchedLog!.filter).toContain(
      'textPayload:"Memory limit of" AND textPayload:"exceeded"',
    );

    // The crash loop: one condition per service, deploy cutovers left out.
    const loop = policies.get(NAMES.crashLoop)!;
    expect(loop.conditions.map((c) => c.displayName)).toEqual([
      'memex-api instance starts > 3 / 5 min (deploys excluded)',
      'memex-ingest instance starts > 3 / 5 min (deploys excluded)',
    ]);
    for (const [i, service] of ['memex-api', 'memex-ingest'].entries()) {
      const t = loop.conditions[i].conditionThreshold!;
      expect(t.filter).toContain(`resource.labels.service_name = "${service}"`);
      expect(t.filter).toContain('metric.type = "logging.googleapis.com/user/memex_instance_starts"');
      expect(t.filter).toContain('metric.labels.reason != "DEPLOYMENT_ROLLOUT"');
      expect(t.thresholdValue).toBe(3);
      expect(t.aggregations[0].alignmentPeriod).toBe('300s');
    }
    const starts = createdMetric(project, 'memex_instance_starts');
    expect(starts.filter).toContain('textPayload:"Starting new instance"');
    expect(starts.labelExtractors).toEqual({ reason: 'REGEXP_EXTRACT(textPayload, "Reason: ([A-Z_]+)")' });

    // The heavy read: any read over the row bound, or more than three slow reads in 5 min.
    const heavy = policies.get(NAMES.heavyRead)!;
    expect(heavy.severity).toBe('WARNING');
    expect(heavy.conditions.map((c) => [c.conditionThreshold!.thresholdValue, c.conditionThreshold!.filter])).toEqual([
      [0, 'resource.type = "cloud_run_revision" AND metric.type = "logging.googleapis.com/user/memex_board_read_heavy"'],
      [3, 'resource.type = "cloud_run_revision" AND metric.type = "logging.googleapis.com/user/memex_board_read_slow"'],
    ]);
    expect(createdMetric(project, 'memex_board_read_heavy').filter).toBe(
      'resource.type="cloud_run_revision" AND jsonPayload.event="docs_list_timing" AND jsonPayload.counts.acHealthRows>50000',
    );
    expect(createdMetric(project, 'memex_board_read_slow').filter).toBe(
      'resource.type="cloud_run_revision" AND jsonPayload.event="docs_list_timing" AND jsonPayload.totalMs>2000',
    );
  });

  it('a second run against what the first one made plans and creates nothing', () => {
    const project = fakeProject();
    expect(provision(project, { NOTIFICATION_CHANNELS: CHANNEL }).status).toBe(0);
    const made = creates(project).length;
    expect(made).toBe(METRICS.length + 7);

    const dry = provision(project, { NOTIFICATION_CHANNELS: CHANNEL, DRY_RUN: '1' });
    expect(dry.status, dry.err).toBe(0);
    expect(dry.out).not.toContain('[dry-run]');
    expect(dry.out).toContain('every alert policy exists (unchanged)');
    for (const metric of METRICS) expect(dry.out).toContain(`log metric ${metric} exists (unchanged)`);

    const again = provision(project, { NOTIFICATION_CHANNELS: CHANNEL });
    expect(again.status, again.err).toBe(0);
    expect(creates(project)).toHaveLength(made);
    expect(createdPolicies(project).size).toBe(7);
  });

  it('every spec-676 threshold is overridable by env', () => {
    const project = fakeProject();
    const warning = `projects/${PROJECT}/notificationChannels/2`;
    const res = provision(project, {
      NOTIFICATION_CHANNELS: CHANNEL,
      WARNING_NOTIFICATION_CHANNELS: warning,
      CRASH_RENOTIFY_S: '600',
      CRASH_AUTOCLOSE_S: '3600',
      CRASH_LOOP_THRESHOLD: '6',
      CRASH_LOOP_WINDOW_S: '600',
      BOARD_READ_ROWS_THRESHOLD: '10000',
      BOARD_READ_SLOW_MS: '1500',
      BOARD_READ_SLOW_COUNT: '10',
    });
    expect(res.status, res.err).toBe(0);
    const policies = createdPolicies(project);
    expect(policies.get(NAMES.heapCrash)!.alertStrategy).toEqual({ notificationRateLimit: { period: '600s' }, autoClose: '3600s' });
    const loop = policies.get(NAMES.crashLoop)!.conditions[0].conditionThreshold!;
    expect([loop.thresholdValue, loop.aggregations[0].alignmentPeriod]).toEqual([6, '600s']);
    expect(createdMetric(project, 'memex_board_read_heavy').filter).toContain('acHealthRows>10000');
    expect(createdMetric(project, 'memex_board_read_slow').filter).toContain('totalMs>1500');
    const heavy = policies.get(NAMES.heavyRead)!;
    expect(heavy.conditions[1].conditionThreshold!.thresholdValue).toBe(10);
    // Only the early warning moves to the warning channel; the crash alerts still page.
    expect(heavy.notificationChannels).toEqual([warning]);
    expect(policies.get(NAMES.crashLoop)!.notificationChannels).toEqual([CHANNEL]);
  });

  it('refuses a real run without a channel, a foreign channel, and a threshold Cloud Monitoring would reject', () => {
    const noChannel = fakeProject();
    const a = provision(noChannel);
    expect(a.status).toBe(1);
    expect(a.err).toContain('set NOTIFICATION_CHANNELS');
    expect(creates(noChannel)).toEqual([]);

    const foreign = fakeProject();
    const b = provision(foreign, {
      NOTIFICATION_CHANNELS: CHANNEL,
      WARNING_NOTIFICATION_CHANNELS: 'projects/another-project/notificationChannels/9',
    });
    expect(b.status).toBe(1);
    expect(b.err).toContain('is not a notification channel in');
    expect(creates(foreign)).toEqual([]);

    const badWindow = fakeProject();
    const c = provision(badWindow, { NOTIFICATION_CHANNELS: CHANNEL, CRASH_LOOP_WINDOW_S: '90' });
    expect(c.status).not.toBe(0);
    expect(c.err).toContain('crashLoopWindowS must be a multiple of 60');
    expect(creates(badWindow)).toEqual([]);
  });
});
