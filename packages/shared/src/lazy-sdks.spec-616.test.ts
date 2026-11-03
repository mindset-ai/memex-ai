// spec-616 t-9 (dec-3 part A, ac-9): the vitest twin of `make check-lazy-sdks`.
//
// Four SDKs are loaded by dynamic `import()` at first use, never statically: a static
// import makes every test that reaches the importing file (through the `mcp/tools.ts`
// hub, most of the server suite) pay their load time, used or not. `make check` runs
// in no CI job, so this suite, offline and a required CI job, drives the SAME
// function [per std-2's twin-guard pattern]. Each form is proven on a fixture first.
import { tagAc } from '@memex-ai-ac/vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { LAZY_SDKS, findStaticSdkImports } from '../../../scripts/ci/check-lazy-sdks.mjs';

const AC = 'mindset-prod/memex-building-itself/specs/spec-616/acs/ac-9';
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SRC = 'packages/server/src';

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

function repo(files: Record<string, string>): string {
  root = mkdtempSync(join(tmpdir(), 'lazy-sdks-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

describe('check-lazy-sdks: a static import of a lazy SDK is caught, naming the file', () => {
  it('each of the four SDKs, in every static form', () => {
    tagAc(AC);
    const out = findStaticSdkImports(
      repo({
        [`${SRC}/a.ts`]: 'import OpenAI from "openai";',
        [`${SRC}/b.ts`]: "import { CohereClient } from 'cohere-ai';",
        [`${SRC}/.ee/c.ts`]: 'import {\n  WebClient,\n} from "@slack/web-api";',
        [`${SRC}/d.ts`]: 'import * as kms from "@google-cloud/kms";',
        [`${SRC}/e.ts`]: 'export { WebClient } from "@slack/web-api";',
        [`${SRC}/f.ts`]: 'import "openai";',
        [`${SRC}/g.ts`]: 'import { type WebClient, LogLevel } from "@slack/web-api";',
        // A subpath loads the package too.
        [`${SRC}/h.ts`]: 'import { Embeddings } from "openai/resources";',
        [`${SRC}/i.ts`]: 'import { v1 } from "@google-cloud/kms/build/src";',
      }),
    );
    expect(out.findings.map((f: string) => f.split(':')[0]).sort()).toEqual(
      ['.ee/c.ts', 'a.ts', 'b.ts', 'd.ts', 'e.ts', 'f.ts', 'g.ts', 'h.ts', 'i.ts'].map((f) => `${SRC}/${f}`),
    );
  });

  it('type-only imports, dynamic imports, tests and other packages are allowed', () => {
    tagAc(AC);
    const out = findStaticSdkImports(
      repo({
        [`${SRC}/a.ts`]: 'import type OpenAI from "openai";\nconst { default: O } = await import("openai");',
        [`${SRC}/b.ts`]: 'import type { WebClient } from "@slack/web-api";\nimport x from "openai-like";',
        [`${SRC}/c.test.ts`]: 'import { WebClient } from "@slack/web-api";',
        'packages/extractor/src/d.ts': 'import OpenAI from "openai";',
      }),
    );
    expect(out.findings).toEqual([]);
    expect(out.scanned).toBe(2);
  });
});

describe('check-lazy-sdks on the real tree', () => {
  it('scans the server source, and no lazy SDK is imported statically', () => {
    tagAc(AC);
    expect(LAZY_SDKS).toEqual(['openai', 'cohere-ai', '@slack/web-api', '@google-cloud/kms']);
    const out = findStaticSdkImports(REPO_ROOT);
    expect(out.scanned).toBeGreaterThan(300);
    expect(out.findings).toEqual([]);
  });
});
