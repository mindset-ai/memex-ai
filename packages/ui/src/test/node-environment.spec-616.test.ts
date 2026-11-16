// @vitest-environment node
// spec-616 t-7 (ac-18): ui test files that touch no DOM run under `node`, which skips
// jsdom's per-file setup (~0.5-2 s per file). The risk is a silent one: code that probes
// `typeof window` takes its non-browser branch under node, so a misplaced DOM test can
// pass while testing the wrong path. src/test/setup.ts makes every DOM global throw
// under node, `typeof` probes included, so a misplaced test fails loudly instead. This
// file runs under node itself, so it exercises that tripwire directly.
import { tagAc } from '@memex-ai-ac/vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const AC = 'mindset-prod/memex-building-itself/specs/spec-616/acs/ac-18';
const UI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIRECTIVE = /^\/\/ @vitest-environment node\b/;

describe('under the node environment, DOM globals fail loudly', () => {
  it.each(['window', 'document', 'localStorage', 'sessionStorage'])('reading %s throws, naming the directive', (name) => {
    tagAc(AC);
    expect(() => (globalThis as Record<string, unknown>)[name]).toThrow(/@vitest-environment node/);
  });

  it('a typeof probe throws too, so code cannot quietly take its non-browser branch', () => {
    tagAc(AC);
    expect(() => typeof window).toThrow(/@vitest-environment node/);
    expect(() => typeof document).toThrow(/@vitest-environment node/);
  });

  it('a test can still stub a DOM global on purpose', () => {
    tagAc(AC);
    const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { value: { location: { href: 'x' } }, configurable: true });
    expect((globalThis as { window: { location: { href: string } } }).window.location.href).toBe('x');
    Object.defineProperty(globalThis, 'window', original!);
  });
});

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name.startsWith('.')) return [];
    const p = join(dir, e.name);
    return e.isDirectory() ? testFiles(p) : /\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe('only DOM-free test files carry the node directive', () => {
  const nodeFiles = [...testFiles(join(UI_ROOT, 'src')), ...testFiles(join(UI_ROOT, 'e2e'))].filter((f) =>
    DIRECTIVE.test(readFileSync(f, 'utf8')),
  );

  it('the directive is in use (the guard below is not vacuous)', () => {
    tagAc(AC);
    expect(nodeFiles.length).toBeGreaterThan(50);
  });

  it('no node-environment file renders with Testing Library or imports a .tsx module', () => {
    tagAc(AC);
    const offenders = nodeFiles.flatMap((file) => {
      if (file.endsWith('.tsx')) return [`${relative(UI_ROOT, file)}: a .tsx test file`];
      const src = readFileSync(file, 'utf8');
      const specs = [...src.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
      return specs.flatMap((s) => {
        if (s.startsWith('@testing-library/')) return [`${relative(UI_ROOT, file)}: imports ${s}`];
        if (!s.startsWith('.')) return [];
        const base = resolve(dirname(file), s.replace(/\.js$/, ''));
        const isTsx = s.endsWith('.tsx') || existsSync(`${base}.tsx`) || existsSync(join(base, 'index.tsx'));
        return isTsx ? [`${relative(UI_ROOT, file)}: imports ${s}`] : [];
      });
    });
    expect(offenders).toEqual([]);
  });
});
