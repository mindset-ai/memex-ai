// Types for affected-files.mjs (spec-616 dec-5). See workspace-alloc.d.mts for why
// the implementation is an untyped `.mjs` and this declaration exists.

export interface NarrowablePackage {
  pkg: string;
  dir: string;
  whole: string;
  suites: Record<string, (file: string) => boolean>;
}

export interface TestGraph {
  tests: ReadonlyArray<{ file: string; deps: readonly string[]; readsFs: boolean }>;
  setupReach: readonly string[];
}

export interface PackageOutcome {
  mode: 'per-file' | 'today' | 'whole';
  reason: string;
  files?: string[];
  commands: string[];
}

export interface Plan {
  full: boolean;
  reason: string;
  commands: string[];
  matched: unknown[];
  unmatched: string[];
}

export declare const NARROWABLE: readonly NarrowablePackage[];

export declare function vitestCommand(pkg: NarrowablePackage, files: readonly string[]): string;

export declare function narrowPackage(
  pkg: NarrowablePackage,
  changed: readonly string[],
  graph: TestGraph,
  today: readonly string[],
): PackageOutcome;

export declare function refinePlan<P extends Plan>(
  plan: P,
  files: readonly string[],
  opts: { graphs: Record<string, TestGraph>; uiGuards: readonly string[]; whole?: boolean },
): P & { packages: Array<PackageOutcome & { pkg: string }> };

export declare function buildGraph(repoRoot: string, pkg: NarrowablePackage): Promise<TestGraph>;

export declare function readsUi(source: string): boolean;

export declare function findUiGuards(repoRoot: string): string[];
