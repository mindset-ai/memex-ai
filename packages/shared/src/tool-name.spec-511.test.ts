// spec-511 t-1 (ac-17): `ToolName` is the literal union of every name the
// manifest declares, so a name-keyed set that quotes a tool which does not
// exist fails the typecheck instead of silently narrowing a gate.
//
// vitest does not typecheck (typecheck.enabled is false here, and the package's
// `tsc` excludes test files), so a `@ts-expect-error` in this file would prove
// nothing. Instead each case compiles a small in-memory source against the REAL
// `tool-manifest.ts` with the TypeScript compiler API and asserts on the
// diagnostics it produces.
import { tagAc } from '@memex-ai-ac/vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { toolManifest } from './tool-manifest.js';

const AC_TOOL_NAME_TYPE = 'mindset-prod/memex-building-itself/specs/spec-511/acs/ac-17';

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
// The compiler hands the host forward-slash paths on every platform, so the probe's
// name must be forward-slashed too or, on Windows, `join`'s backslashes never match
// and the probe reads as "file not found". A no-op on Linux and macOS.
const VIRTUAL_FILE = join(SRC_DIR, '__tool-name-probe__.ts').replace(/\\/g, '/');

function compilerOptions(): ts.CompilerOptions {
  const configPath = join(SRC_DIR, '..', 'tsconfig.json');
  const { config } = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, dirname(configPath));
  return { ...parsed.options, noEmit: true, declaration: false, declarationMap: false };
}

/** Typecheck `source` as if it sat next to tool-manifest.ts; return its own diagnostics. */
function diagnosticsFor(source: string): readonly ts.Diagnostic[] {
  const options = compilerOptions();
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, ...rest) =>
    fileName === VIRTUAL_FILE
      ? ts.createSourceFile(fileName, source, languageVersion)
      : getSourceFile(fileName, languageVersion, ...rest);
  const fileExists = host.fileExists.bind(host);
  host.fileExists = (fileName) => fileName === VIRTUAL_FILE || fileExists(fileName);

  const program = ts.createProgram([VIRTUAL_FILE], options, host);
  const probe = program.getSourceFile(VIRTUAL_FILE);
  return ts.getPreEmitDiagnostics(program, probe);
}

function render(diagnostics: readonly ts.Diagnostic[]): string[] {
  return diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}

describe('ToolName — the manifest-derived tool-name type (spec-511 ac-17)', () => {
  it('admits every name the manifest declares', () => {
    tagAc(AC_TOOL_NAME_TYPE);
    const names = toolManifest.map((e) => JSON.stringify(e.name)).join(', ');
    const source = [
      "import type { ToolName } from './tool-manifest.js';",
      `export const all: readonly ToolName[] = [${names}];`,
    ].join('\n');

    expect(render(diagnosticsFor(source))).toEqual([]);
  });

  it('rejects a name the manifest does not declare', () => {
    tagAc(AC_TOOL_NAME_TYPE);
    const source = [
      "import type { ToolName } from './tool-manifest.js';",
      "export const live: ToolName = 'get_doc';",
      "export const stale: ToolName = 'create_acc';",
    ].join('\n');

    const messages = render(diagnosticsFor(source));

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/Type '"create_acc"' is not assignable to type/);
  });

  it('is a closed union, not a widened string', () => {
    tagAc(AC_TOOL_NAME_TYPE);
    const source = [
      "import type { ToolName } from './tool-manifest.js';",
      'declare const anyString: string;',
      'export const widened: ToolName = anyString;',
    ].join('\n');

    const messages = render(diagnosticsFor(source));

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/Type 'string' is not assignable to type/);
  });
});
