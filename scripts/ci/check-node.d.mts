// Types for check-node.mjs (spec-613 t-1). See workspace-alloc.d.mts
// for why the implementation is an untyped `.mjs` and this declaration exists.

/** The major of a `24.20.0` / `v24.20.0` string, or null when it is not one. */
export declare function majorOf(version: string): number | null;

/** Null when `processVersion` runs the major `nvmrc` declares, else what to tell the developer. */
export declare function nodeMajorMismatch(nvmrc: string, processVersion: string): string | null;
