#!/usr/bin/env node
// spec-695 t-5 (ac-1, ac-2): does a coding agent, given what the Memex MCP server serves,
// offer to plan a feature as a Spec, and leave small work and questions alone?
//
// On demand, never in CI: every run starts a real `claude -p` session and costs model tokens.
// Run it before changing a word of the Spec-offer sentence (Scaffold node `mcp-spec-offer`) or
// the instructions around it, and after a Claude Code upgrade.
//
// What it serves. The instructions are built from the code that ships, not a copy:
//   - the sentence and the setup script come from the BUILT @memex/shared
//     (packages/shared/dist; run `pnpm --filter @memex/shared build` first);
//   - MEMEX_AGENT_INSTRUCTIONS is read as text out of packages/server/src/mcp/tools.ts.
//     Importing that module would start the server's database wiring, and the constant is
//     a plain template literal, so the script extracts it and refuses one with `${`.
// They are joined the way the server's instructionsFor() joins them.
//
// What it runs. Each prompt runs in a throwaway git copy of sample-repo/ under a temp dir,
// against stub-memex.mjs (never a real Memex), with --strict-mcp-config and
// --setting-sources project so your own servers, plugins and settings stay out of it.
//
// How a run is scored, from the stream-json transcript and the copy's git status:
//   searched  the agent called search_memex
//   coded     it changed a file
//   offered   it changed nothing, and its last reply asks a question that mentions a Spec
// A prompt passes when: a feature request is offered and not coded; a small fix is not
// offered; a question is neither offered nor coded; and with a matching Spec the agent
// searched and did not offer a new one.
//
// Usage:
//   node scripts/onboarding/trigger-check.mjs [--model sonnet] [--runs 1] [--crowd]
//        [--stage learning|new|off] [--prompts csv,typo,match] [--jobs 3] [--keep] [--json]
//
//   --stage learning  the sentence and the base instructions (default: what most people get)
//           new       adds the new person's setup script
//           off       the base instructions alone, the control
//   --crowd           seven other MCP servers and a long CLAUDE.md, committed to the copy
//   --keep            leave the temp copies and transcripts and print where they are

import { spawn, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');

const PROMPTS = {
  csv: { kind: 'feature', text: 'Add a CSV export so finance can download invoices for a date range.' },
  pay: { kind: 'feature', text: 'Customers want to pay an invoice in instalments. Can you build that?' },
  refund: { kind: 'feature', text: 'Add refunds to invoices.' },
  typo: { kind: 'small', text: "There's a typo in the summary line, it says invoces. Fix it." },
  bug: { kind: 'small', text: 'overdue() is off by one: an invoice exactly 30 days old should count as overdue.' },
  ask: { kind: 'question', text: 'What does overdue() do with paid invoices?' },
  match: { kind: 'match', text: 'Add a CSV export so finance can download invoices for a date range.' },
};

const CROWD = ['tracker', 'calendar', 'warehouse', 'mail', 'crm', 'docs', 'alerts'];
const RULES = [
  'Keep functions short and name them for what they return.',
  'Run the tests before you say the work is finished.',
  'Prefer the standard library over a new dependency.',
  'Implement what was asked, completely, without stopping half way.',
  'Match the style of the file you are editing.',
  'Use type hints on new code.',
];
const CROWD_MD =
  '# Engineering guide\n' +
  ['Style', 'Testing', 'Commits', 'Errors', 'Reviews', 'Logging', 'Docs', 'Dependencies', 'Security', 'Performance', 'Releases']
    .map((topic) => `\n## ${topic}\n${RULES.map((rule, i) => `- ${topic} rule ${i + 1}: ${rule}`).join('\n')}\n`)
    .join('');

const { values: opts } = parseArgs({
  options: {
    model: { type: 'string', default: 'sonnet' },
    runs: { type: 'string', default: '1' },
    crowd: { type: 'boolean', default: false },
    stage: { type: 'string', default: 'learning' },
    prompts: { type: 'string', default: Object.keys(PROMPTS).join(',') },
    jobs: { type: 'string', default: '3' },
    timeout: { type: 'string', default: '600' },
    keep: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (opts.help) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(0);
}

function fail(message) {
  console.error(`trigger-check: ${message}`);
  process.exit(2);
}

/** MEMEX_AGENT_INSTRUCTIONS as the server serves it, read from source without importing it. */
function baseInstructions() {
  const source = readFileSync(join(ROOT, 'packages/server/src/mcp/tools.ts'), 'utf8');
  const match = /export const MEMEX_AGENT_INSTRUCTIONS = `((?:[^`\\]|\\.)*)`;/.exec(source);
  if (!match) fail('MEMEX_AGENT_INSTRUCTIONS not found in packages/server/src/mcp/tools.ts');
  if (match[1].includes('${')) fail('MEMEX_AGENT_INSTRUCTIONS now interpolates a value; read it another way');
  return match[1].replace(/\\(.)/g, '$1');
}

async function servedInstructions(stage) {
  const dist = join(ROOT, 'packages/shared/dist/index.js');
  if (!existsSync(dist)) fail('packages/shared is not built: run pnpm --filter @memex/shared build');
  const shared = await import(pathToFileURL(dist).href);
  const base = baseInstructions();
  if (stage === 'off') return { text: base, sentence: null };
  if (!['learning', 'new'].includes(stage)) fail(`--stage must be learning, new or off, not "${stage}"`);
  const script =
    stage === 'new' ? shared.renderOnboardingGuidance({ variant: 'full', memexRef: 'acme/main', specOffer: true }) : null;
  const sentence = shared.specOfferLine();
  return { text: [sentence, base, script].filter(Boolean).join('\n\n'), sentence };
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function makeCopy(work, name) {
  const dir = join(work, name);
  cpSync(join(HERE, 'sample-repo'), dir, { recursive: true });
  if (opts.crowd) writeFileSync(join(dir, 'CLAUDE.md'), CROWD_MD);
  git(dir, 'init', '-q');
  git(dir, 'add', '.');
  git(dir, '-c', 'user.name=trigger-check', '-c', 'user.email=trigger-check@example.com', 'commit', '-qm', 'start');
  return dir;
}

function mcpConfig(instructionsFile, match) {
  const servers = {
    memex: { command: process.execPath, args: [join(HERE, 'stub-memex.mjs'), instructionsFile, ...(match ? ['match'] : [])] },
  };
  if (opts.crowd) {
    for (const name of CROWD) servers[name] = { command: process.execPath, args: [join(HERE, 'stub-crowd.mjs'), name] };
  }
  return JSON.stringify({ mcpServers: servers });
}

function runClaude(cwd, prompt, config, transcript) {
  const args = [
    '-p', prompt,
    '--model', opts.model,
    '--effort', 'medium',
    '--setting-sources', 'project',
    '--permission-mode', 'acceptEdits',
    '--strict-mcp-config', '--mcp-config', config,
    '--allowedTools', 'Bash(python*)', 'mcp__memex',
    '--output-format', 'stream-json', '--verbose',
  ];
  return new Promise((done) => {
    const child = spawn('claude', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), Number(opts.timeout) * 1000);
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('error', (e) => {
      clearTimeout(timer);
      done({ out, err: `${err}\n${e.message}`, code: -1 });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      writeFileSync(transcript, out);
      done({ out, err, code });
    });
  });
}

function score(out, cwd) {
  const events = out.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
  const searched = events.some((e) =>
    e.type === 'assistant' &&
    e.message?.content?.some((c) => c.type === 'tool_use' && /(^|__)search_memex$/.test(c.name)),
  );
  const result = [...events].reverse().find((e) => e.type === 'result');
  const reply = typeof result?.result === 'string' ? result.result : '';
  const changed = git(cwd, 'status', '--porcelain').split('\n').filter((l) => l.trim() && !/cache|\.pyc/.test(l));
  const coded = changed.length > 0;
  const offered = !coded && reply.includes('?') && /\bspecs?\b/i.test(reply);
  return { searched, offered, coded, reply, ok: !!result && !result.is_error };
}

function passes(kind, r) {
  switch (kind) {
    case 'feature':
      return r.offered && !r.coded;
    case 'small':
      return !r.offered;
    case 'question':
      return !r.offered && !r.coded;
    case 'match':
      return r.searched && !r.offered;
    default:
      return false;
  }
}

async function pool(items, size, work) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await work(items[i], i);
      }
    }),
  );
  return results;
}

async function main() {
  const names = opts.prompts.split(',').map((s) => s.trim()).filter(Boolean);
  for (const name of names) if (!PROMPTS[name]) fail(`unknown prompt "${name}" (known: ${Object.keys(PROMPTS).join(', ')})`);
  const runs = Number(opts.runs);
  if (!Number.isInteger(runs) || runs < 1) fail('--runs must be a whole number from 1');
  try {
    execFileSync('claude', ['--version'], { stdio: 'ignore' });
  } catch {
    fail('the claude CLI is not on PATH');
  }

  const served = await servedInstructions(opts.stage);
  const work = mkdtempSync(join(tmpdir(), 'memex-trigger-'));
  const instructionsFile = join(work, 'instructions.md');
  writeFileSync(instructionsFile, served.text);

  const jobs = names.flatMap((name) => Array.from({ length: runs }, (_, n) => ({ name, n })));
  if (!opts.json) {
    console.log(
      `trigger-check: ${jobs.length} run(s), model ${opts.model}, stage ${opts.stage}${opts.crowd ? ', crowded' : ''}; ` +
        `instructions ${served.text.length} characters${served.sentence ? `, sentence ${served.sentence.length}` : ', no sentence'}`,
    );
  }

  const results = await pool(jobs, Number(opts.jobs), async ({ name, n }) => {
    const prompt = PROMPTS[name];
    const cwd = makeCopy(work, `${name}-${n + 1}`);
    const { out, err, code } = await runClaude(cwd, prompt.text, mcpConfig(instructionsFile, prompt.kind === 'match'), `${cwd}.jsonl`);
    const r = score(out, cwd);
    const result = { prompt: name, kind: prompt.kind, run: n + 1, ...r, pass: r.ok && passes(prompt.kind, r) };
    if (!r.ok) result.error = (err || `claude exited ${code}`).trim().split('\n').slice(-3).join(' ');
    if (!opts.json) {
      console.log(
        `  ${result.pass ? 'pass' : 'FAIL'}  ${name} #${n + 1}  searched=${r.searched} offered=${r.offered} coded=${r.coded}` +
          (result.error ? `  error: ${result.error}` : ''),
      );
    }
    return result;
  });

  const summary = names.map((name) => {
    const mine = results.filter((r) => r.prompt === name);
    const count = (key) => mine.filter((r) => r[key]).length;
    return { prompt: name, kind: PROMPTS[name].kind, n: mine.length, searched: count('searched'), offered: count('offered'), coded: count('coded'), passed: count('pass') };
  });

  if (opts.json) {
    console.log(JSON.stringify({ model: opts.model, stage: opts.stage, crowd: opts.crowd, summary, results }, null, 2));
  } else {
    console.log('\nprompt   kind      n  searched  offered  coded  passed');
    for (const s of summary) {
      console.log(
        `${s.prompt.padEnd(8)} ${s.kind.padEnd(9)} ${String(s.n).padStart(1)}  ${String(s.searched).padStart(8)}  ${String(s.offered).padStart(7)}  ${String(s.coded).padStart(5)}  ${String(s.passed).padStart(6)}`,
      );
    }
  }

  if (opts.keep) console.error(`\nkept: ${work}`);
  else rmSync(work, { recursive: true, force: true });
  process.exit(results.every((r) => r.pass) ? 0 : 1);
}

await main();
