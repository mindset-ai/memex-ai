// Types for check-guard-skips.mjs (spec-511 dec-5). See workspace-alloc.d.mts
// for why the implementation is an untyped `.mjs` and this declaration exists.

/** The tool-surface guards that may carry no skip/todo/only marker, repo-relative. */
export declare const GUARD_FILES: readonly string[];

/** Every marker or missing guard under `root`, as human-readable findings. */
export declare function findGuardSkips(root: string, files?: readonly string[]): string[];
