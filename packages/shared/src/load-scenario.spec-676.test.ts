// spec-676 t-6: the large-tenant load scenario's two scripts, run as an operator runs them.
//
// - scripts/load/board-read.mjs against a loopback server standing in for memex-api: it
//   sends 20 board reads at once per round with the token, fails on any 5xx or a probe p95
//   over the bound, will not start on a 401, and never prints the token.
// - scripts/load/seed-large-tenant.sh: every refusal that keeps it on int and on one test
//   Memex is checked BEFORE it connects to anything, so those run here with no database.
//   The INSERT itself was run against a scratch local database when it was written; it is
//   not re-run here because @memex/shared's suite has no Postgres.
//
// NOT TAGGED to spec-676 ac-11: that criterion is a result measured on int.
import { spawn, spawnSync } from 'node:child_process';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BOARD_READ = join(REPO_ROOT, 'scripts', 'load', 'board-read.mjs');
const SEEDER = join(REPO_ROOT, 'scripts', 'load', 'seed-large-tenant.sh');
const TOKEN = 'spec676-not-a-real-token';
const BOARD_PATH = '/api/big-ns/loadtest-board/docs?type=spec&include=acHealth,assignees,lastActivity,openDecisions,qaReport';

type Seen = { url: string; auth: string | undefined; at: number };

let server: Server | undefined;
afterEach(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = undefined;
});

/** A stand-in memex-api. `handle` decides each response; every request is recorded. */
async function fakeApi(handle: (req: IncomingMessage, res: ServerResponse, nth: number) => void): Promise<{ base: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  let boardReads = 0;
  server = createServer((req, res) => {
    seen.push({ url: req.url ?? '', auth: req.headers.authorization, at: Date.now() });
    req.resume();
    if (req.url === BOARD_PATH) return handle(req, res, ++boardReads);
    res.writeHead(req.url === '/mcp' ? 401 : 200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

function runBoardRead(base: string, env: Record<string, string> = {}): Promise<{ status: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BOARD_READ], {
      env: {
        PATH: process.env.PATH ?? '',
        BASE_URL: base,
        BOARD_MEMEX: 'big-ns/loadtest-board',
        MEMEX_BEARER: TOKEN,
        PROBE_TENANT: 'other-ns/other-memex',
        ROUNDS: '2',
        ROUND_PAUSE_MS: '0',
        PROBE_EVERY_MS: '20',
        ...env,
      },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (status) => resolve({ status, out, err }));
  });
}

const ok = (_req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(200, { 'content-type': 'application/json', 'x-memex-service': 'memex-api' });
  res.end('[]');
};
const reportOf = (out: string) => JSON.parse(out.slice(out.indexOf('\n{\n')));

describe('spec-676 t-6: scripts/load/board-read.mjs', () => {
  it('sends 20 authenticated board reads at once per round, probes other paths, and passes on a healthy server', async () => {
    // Hold every board read until 20 are waiting: only truly simultaneous reads get through.
    const waiting: ServerResponse[] = [];
    const api = await fakeApi((req, res, nth) => {
      if (nth === 1) return ok(req, res); // the pre-flight read
      waiting.push(res);
      if (waiting.length === 20) for (const r of waiting.splice(0)) ok(req, r);
    });
    const res = await runBoardRead(api.base);
    expect(res.status, res.err + res.out).toBe(0);

    const board = api.seen.filter((s) => s.url === BOARD_PATH);
    expect(board).toHaveLength(1 + 2 * 20);
    expect(board.every((s) => s.auth === `Bearer ${TOKEN}`)).toBe(true);
    // Probes stand for other tenants: they carry no board token.
    const probes = api.seen.filter((s) => s.url !== BOARD_PATH);
    expect(new Set(probes.map((s) => s.url))).toEqual(new Set(['/api/health', '/api/other-ns/other-memex/docs?type=spec', '/mcp']));
    expect(probes.every((s) => s.auth === undefined)).toBe(true);

    const report = reportOf(res.out);
    expect(report.rounds).toHaveLength(2);
    expect(report.rounds[0].statuses).toEqual({ '200': 20 });
    expect(report.rounds[0]).toHaveProperty('p95_ms');
    expect(report.board_served_by).toEqual({ 'memex-api': 41 });
    expect(report.verdict).toMatchObject({ board_5xx: 0, board_non_200: 0, probe_failures: 0, probes_over_bound: [], pass: true });
    expect(report.count_restarts.instance_starts).toContain('textPayload:"Starting new instance"');
    expect(report.count_restarts.instance_starts).toContain(`timestamp>="${report.window.started_at}"`);
    expect(res.out + res.err).not.toContain(TOKEN);
  });

  it('exits 1 on a single 5xx, and reports which round it was in', async () => {
    const api = await fakeApi((req, res, nth) => {
      if (nth !== 30) return ok(req, res);
      res.writeHead(503);
      res.end();
    });
    const res = await runBoardRead(api.base);
    expect(res.status).toBe(1);
    const report = reportOf(res.out);
    expect(report.verdict).toMatchObject({ board_5xx: 1, pass: false });
    expect(report.rounds.map((r: { server_failures: number }) => r.server_failures)).toEqual([0, 1]);
    expect(report.rounds[1].statuses).toEqual({ '200': 19, '503': 1 });
  });

  it('exits 1 when a probe p95 is over the bound, with zero 5xx', async () => {
    const api = await fakeApi((req, res) => void setTimeout(() => ok(req, res), 60));
    const res = await runBoardRead(api.base, { PROBE_P95_MAX_MS: '0.001' });
    expect(res.status).toBe(1);
    const report = reportOf(res.out);
    expect(report.verdict).toMatchObject({ board_5xx: 0, probe_failures: 0, pass: false });
    expect(report.verdict.probes_over_bound).toContain('health');
  });

  it('will not start when the first read is not a 200, and does not print the token', async () => {
    const api = await fakeApi((_req, res) => {
      res.writeHead(401);
      res.end();
    });
    const res = await runBoardRead(api.base);
    expect(res.status).toBe(2);
    expect(res.err).toContain('the first board read returned 401');
    expect(api.seen.filter((s) => s.url === BOARD_PATH)).toHaveLength(1);
    expect(res.out + res.err).not.toContain(TOKEN);
  });

  it('refuses prod, a missing token, and probing the Memex under load', () => {
    const run = (env: Record<string, string>) =>
      spawnSync(process.execPath, [BOARD_READ, '--dry-run'], { encoding: 'utf-8', env: { PATH: process.env.PATH ?? '', ...env } });
    const base = { BASE_URL: 'https://int.example.test', BOARD_MEMEX: 'a/b', MEMEX_BEARER: TOKEN };
    expect(run(base).status).toBe(0);
    expect(run({ ...base, MEMEX_BEARER: '' }).status).toBe(2);
    expect(run({ ...base, BASE_URL: 'https://memex.ai' }).stderr).toContain('refusing to run against prod');
    expect(run({ ...base, PROBE_TENANT: 'a/b' }).stderr).toContain('must be a different Memex');
    expect(run(base).stdout).not.toContain(TOKEN);
  });
});

describe('spec-676 t-6: scripts/load/seed-large-tenant.sh stays on int and on one test Memex', () => {
  const MEMEX = '00000000-0000-4000-8000-0000000000aa';
  // No PG* settings: anything that got past the refusals would stop at "set PGHOST".
  const seed = (args: string[], env: Record<string, string> = {}) =>
    spawnSync('bash', [SEEDER, ...args], { encoding: 'utf-8', env: { PATH: process.env.PATH ?? '', ...env } });
  const good = ['--memex-id', MEMEX, '--confirm-env', 'int', '--project', 'fake-project-int'];

  it.each([
    ['no --memex-id', ['seed', '--confirm-env', 'int', '--project', 'p'], {}, '--memex-id <uuid> is required'],
    ['a --memex-id that is not a UUID', ['seed', '--memex-id', "x' OR '1'='1", '--confirm-env', 'int', '--project', 'p'], {}, 'must be a UUID'],
    ['no --confirm-env', ['seed', '--memex-id', MEMEX, '--project', 'p'], {}, '--confirm-env int is required'],
    ['--confirm-env prod', ['seed', '--memex-id', MEMEX, '--confirm-env', 'prod', '--project', 'p'], {}, '--confirm-env int is required'],
    ['no --project', ['seed', '--memex-id', MEMEX, '--confirm-env', 'int'], {}, '--project'],
    ['a prod project', ['seed', '--memex-id', MEMEX, '--confirm-env', 'int', '--project', 'fake-project-PROD'], {}, 'names a prod project'],
    ['ENV=prod', ['seed', ...good], { ENV: 'prod' }, 'ENV=prod is not int'],
    ['a prod-looking PGHOST', ['seed', ...good], { PGHOST: 'db.prod.internal', PGDATABASE: 'memex' }, 'PGHOST looks like prod'],
    ['a prod-looking DATABASE_URL', ['cleanup', ...good], { DATABASE_URL: 'postgres://u:hunter2@prod-db/memex' }, 'DATABASE_URL looks like prod'],
    ['no connection settings', ['seed', ...good], {}, 'set PGHOST and PGDATABASE'],
    ['an unknown command', ['drop', ...good], {}, 'first argument must be seed, cleanup or status'],
  ])('refuses %s', (_name, args, env, message) => {
    const res = seed(args as string[], env as Record<string, string>);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain(message as string);
    expect(res.stderr).toContain('Nothing was changed.');
    // A refusal names the setting, never its value.
    expect(res.stdout + res.stderr).not.toContain('hunter2');
  });

  it('--print-sql shows statements confined to the one Memex, its load-test slug and the seed tag', () => {
    const res = seed(['seed', ...good, '--rows', '1000', '--print-sql']);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('nothing was connected to or changed');
    expect(res.stdout).toContain("m.slug LIKE 'loadtest-%'");
    expect(res.stdout).toContain(`WHERE a.memex_id = '${MEMEX}'`);
    expect(res.stdout).toContain('generate_series(0, 1000 - 1)');
    expect(res.stdout).toContain("'spec-676-loadseed/synthetic/worktrees/wt-'");
    expect(res.stdout).toContain('ON CONFLICT DO NOTHING');

    const cleanup = seed(['cleanup', ...good, '--print-sql']).stdout;
    const deletes = cleanup.match(/DELETE FROM[\s\S]*?;/g) ?? [];
    expect(deletes).toEqual([
      `DELETE FROM test_event_latest\nWHERE memex_id = '${MEMEX}' AND starts_with(test_identifier, 'spec-676-loadseed/');`,
    ]);
    expect(cleanup).not.toMatch(/\b(TRUNCATE|DROP|UPDATE)\b/);
  });
});
