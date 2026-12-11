// The licence-tier predicate, shared by the per-Spec fair-code guards.
//
// In this repo THE FILE PATH IS THE LICENCE MARKER: a `.ee.` filename or a `.ee`
// directory segment puts a file under the Memex Enterprise License; everything else is
// the core licence, FSL-1.1-ALv2 (Fair Source, spec-671). Adding or removing the marker
// re-licenses the file, so every Spec makes an explicit core/EE call up front
// [per std-25], and external contributions to EE files are not accepted.
//
// Extracted from spec-500's guard when spec-545 became its second consumer. Four lines
// is a thin module, and normally the deletion test would say inline it — but this
// particular predicate decides which licence a file ships under, and two copies that
// drift on a detail (is `.ee` an exact path segment, or any segment containing it?)
// disagree about something with legal consequences rather than merely cosmetic ones
// [per std-51]. One definition, many callers.

/** True when a repo-relative path carries the EE marker in its filename or a dirname. */
export function isEeMarked(repoRelPath: string): boolean {
  const segments = repoRelPath.split("/");
  const base = segments.pop() ?? "";
  // `.ee.` filename marker OR `.ee` as an exact directory segment. An exact segment
  // match on purpose: a directory merely CONTAINING ".ee" (say `packages/tree.ee-old`)
  // is not the marker, and treating it as one would mis-report a fair-code file as EE.
  return base.includes(".ee.") || segments.includes(".ee");
}

/** The EE-marked subset of `paths` — empty when every path is fair-code. */
export function eeMarkedAmong(paths: readonly string[]): string[] {
  return paths.filter(isEeMarked);
}

// ── spec-692 dec-8: the one exception the milestone guards make ──────────────────────────
//
// Milestones are fair-code core (spec-590 dec-8) and Outcomes are Enterprise Edition
// (spec-692 dec-1). Measuring an Outcome means EE code reading the milestone tables and
// core milestone code calling it, which three guards forbade outright:
//   spec-590-fair-code-boundary  no EE file may say "milestone"
//   licence.spec-592 / spec-593  no milestone file may import an EE module
// The owner confirmed the exception on 11 Dec 2026, and it is exactly this wide: a file
// under a `.ee/outcomes/` directory may name the milestone tables and types it reads, and
// a milestone file may import from a `.ee/outcomes/` directory. Nothing else moves. An EE
// file anywhere else still may not say "milestone", a milestone file still may not sit on
// an EE path, and it still may not import any other EE module. The three guards call the
// functions below, and licence-exception.spec-692 holds them to that.

/**
 * True when a repo-relative path is a file inside a `.ee/outcomes/` directory: an exact
 * `.ee` segment directly followed by an exact `outcomes` directory segment.
 */
export function isOutcomesEePath(repoRelPath: string): boolean {
  const dirs = repoRelPath.split("/").slice(0, -1);
  return dirs.some((segment, i) => segment === ".ee" && dirs[i + 1] === "outcomes");
}

/**
 * spec-590's finding: the EE-marked files among `paths` whose text says "milestone",
 * leaving out the files under `.ee/outcomes/`. Empty when no Enterprise gate names them.
 */
export function eeFilesNamingMilestones(
  paths: readonly string[],
  read: (repoRelPath: string) => string,
): string[] {
  return paths
    .filter(isEeMarked)
    .filter((p) => !isOutcomesEePath(p))
    .filter((p) => /milestone/i.test(read(p)));
}

// The same import shape the spec-592 and spec-593 guards have always matched: a `from`
// specifier with `ee` as a whole dot- or slash-delimited part: an `.ee` directory on the
// way to the module, or `.ee.` in its filename.
const EE_IMPORT_SPECIFIER = /from\s+["']([^"']*(?:^|[/.])ee(?:[/.][^"']*)?)["']/gm;

/** A specifier that stays inside a `.ee/outcomes/` directory (no `..` after it). */
function isOutcomesEeSpecifier(specifier: string): boolean {
  const at = specifier.indexOf("/.ee/outcomes/");
  return at >= 0 && !specifier.slice(at).split("/").includes("..");
}

/**
 * spec-592's and spec-593's finding for one source file: the EE modules it imports, leaving
 * out imports from a `.ee/outcomes/` directory. Empty when the file imports no other EE code.
 */
export function eeImportsOutsideOutcomes(source: string): string[] {
  return [...source.matchAll(EE_IMPORT_SPECIFIER)]
    .map((match) => match[1])
    .filter((specifier) => !isOutcomesEeSpecifier(specifier));
}
