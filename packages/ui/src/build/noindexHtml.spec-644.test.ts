// @vitest-environment node
// spec-644 dec-1 (ac-7, ac-1, ac-3) and dec-2 (ac-10) — the SPA build emits the
// noindex robots meta only for a non-prod deploy, and ships no robots.txt.
//
// Runs the real Vite plugin's transformIndexHtml over the real index.html.

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tagAc } from '@memex-ai-ac/vitest';
import { injectNoindexMeta, isNonProdDeploy, noindexHtmlPlugin } from './noindexHtml';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-644/acs/ac-${n}`;
const HERE = dirname(fileURLToPath(import.meta.url));
const UI_ROOT = join(HERE, '../..');
const indexHtml = readFileSync(join(UI_ROOT, 'index.html'), 'utf8');
const ROBOTS_META = /<meta\s+name="robots"\s+content="noindex, nofollow"\s*\/?>/;

function transform(env: string | undefined): string {
  const plugin = noindexHtmlPlugin(env);
  const hook = plugin.transformIndexHtml as (html: string) => string;
  return hook(indexHtml);
}

describe('spec-644 dec-1: build-time noindex meta', () => {
  it('VITE_DEPLOY_ENV=int → index.html carries <meta name="robots" content="noindex, nofollow"> inside <head>', () => {
    tagAc(AC(7));
    tagAc(AC(1));
    const out = transform('int');
    expect(out).toMatch(ROBOTS_META);
    const head = out.slice(out.indexOf('<head>'), out.indexOf('</head>'));
    expect(head).toMatch(ROBOTS_META);
    expect(out.match(/name="robots"/g)).toHaveLength(1);
  });

  it.each(['prod', 'PROD', '', undefined])('VITE_DEPLOY_ENV=%s → no robots meta at all', (env) => {
    tagAc(AC(7));
    tagAc(AC(3));
    const out = transform(env);
    expect(out).not.toMatch(/name="robots"/);
    expect(out).toBe(indexHtml);
  });

  it('the source index.html itself carries no robots meta (dev and default builds stay indexable)', () => {
    tagAc(AC(7));
    tagAc(AC(3));
    expect(indexHtml).not.toMatch(/name="robots"/);
  });

  it('isNonProdDeploy / injectNoindexMeta agree on the env rule', () => {
    tagAc(AC(7));
    expect(isNonProdDeploy('int')).toBe(true);
    expect(isNonProdDeploy('prod')).toBe(false);
    expect(isNonProdDeploy(undefined)).toBe(false);
    expect(injectNoindexMeta('<head></head>', 'int')).toMatch(ROBOTS_META);
  });

  it('vite.config.ts wires the plugin from VITE_DEPLOY_ENV, and deploy.sh sets it from ${ENV}', () => {
    tagAc(AC(8));
    const viteConfig = readFileSync(join(UI_ROOT, 'vite.config.ts'), 'utf8');
    expect(viteConfig).toMatch(/noindexHtmlPlugin\(process\.env\.VITE_DEPLOY_ENV\)/);
    const deploy = readFileSync(join(UI_ROOT, 'deploy.sh'), 'utf8');
    expect(deploy).toMatch(/VITE_DEPLOY_ENV="\$\{ENV\}"\s*\\\n[\s\S]*?pnpm run build/);
  });

  it('server deploy.sh passes MEMEX_DEPLOY_ENV=${ENV} to Cloud Run', () => {
    tagAc(AC(8));
    const deploy = readFileSync(join(UI_ROOT, '../server/deploy.sh'), 'utf8');
    const envVarsLine = deploy.split('\n').find((l) => l.includes('--update-env-vars "^|^NODE_ENV=production'));
    expect(envVarsLine).toBeDefined();
    expect(envVarsLine).toContain('|MEMEX_DEPLOY_ENV=${ENV}|');
  });
});

describe('spec-644 dec-2: no robots.txt ships from the UI', () => {
  it('packages/ui/public has no robots.txt', () => {
    tagAc(AC(10));
    expect(existsSync(join(UI_ROOT, 'public/robots.txt'))).toBe(false);
  });
});
