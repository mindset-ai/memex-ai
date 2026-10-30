// Types for check-node-pins.mjs (spec-613 t-2). See workspace-alloc.d.mts
// for why the implementation is an untyped `.mjs` and this declaration exists.

/** Every surface that disagrees with `.nvmrc`, as human-readable findings. */
export declare function findNodePinDrift(root: string): string[];
