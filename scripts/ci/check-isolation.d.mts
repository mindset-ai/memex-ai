// Types for check-isolation.mjs (spec-616 dec-3). See workspace-alloc.d.mts for why
// the implementation is an untyped `.mjs` and this declaration exists.

/** Every place under `root` that turns vitest's per-file isolation off. */
export declare function findIsolationOff(root: string): {
  files: string[];
  scanned: number;
  findings: string[];
};
