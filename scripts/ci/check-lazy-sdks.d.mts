// Types for check-lazy-sdks.mjs (spec-616 dec-3). See workspace-alloc.d.mts for why
// the implementation is an untyped `.mjs` and this declaration exists.

/** The SDKs that must load at first use in non-test server source. */
export declare const LAZY_SDKS: readonly string[];

/** Every static import of a lazy SDK in non-test server source under `root`. */
export declare function findStaticSdkImports(root: string): { scanned: number; findings: string[] };
