// spec-676 t-1 (dec-5) — each Cloud Run service's container memory and V8 heap ceiling,
// checked as a pair before a deploy touches anything.
//
// On 2026-12-10 memex-api ran in a 512Mi container with no heap ceiling declared, so Node chose
// one itself (about 258 MB). One tenant's board read outgrew it and the service crash-looped for
// 3h19m. The fix that day was made by hand on the live service (2Gi, and
// NODE_OPTIONS=--max-old-space-size=1536), which left the repo wrong in the other direction:
// deploy.sh restated `--memory 512Mi` and merged env vars, so the next deploy would have kept the
// 1,536 MB ceiling and shrunk the container under it.
//
// Both failures are the same defect: two values that only make sense together, with one of them
// owned by nobody [std-50]. This module refuses either half going missing, and refuses a ceiling
// the container cannot hold.
//
// PURE, like scaling-budget.ts beside it: no gcloud, no process.exit, no environment reads. The
// values arrive from scripts/deploy-config.sh through packages/server/deploy.sh and
// scripts/verify-heap-declaration.ts.

/**
 * The largest share of its container a heap ceiling may take. `--max-old-space-size` bounds the
 * old generation only; the young generation, buffers, native allocations and the Cloud SQL
 * socket all live in the remainder. Cloud Run kills a container at its memory limit with no
 * JavaScript stack and no heap-out-of-memory line, so the ceiling has to be reached first.
 */
export const MAX_HEAP_SHARE = 0.8;

export type HeapDeclaration = {
  service: string;
  /** Cloud Run `--memory`, as written: `2Gi`, `512Mi`. Undefined when not declared. */
  memory: string | undefined;
  /** `--max-old-space-size` in MB, as written. Undefined when not declared. */
  heapMb: string | undefined;
};

export type HeapCheck = {
  service: string;
  /** One line per defect; empty means the pair is sound. */
  failures: string[];
  /** Present when both halves parsed. */
  memoryMb?: number;
  heapMb?: number;
  maxHeapMb?: number;
};

/** Cloud Run memory (`512Mi`, `2Gi`) in MiB. Only the binary units the deploy uses; else null. */
function parseMemoryMb(memory: string): number | null {
  const m = /^([1-9][0-9]*)(Mi|Gi)$/.exec(memory.trim());
  if (!m) return null;
  return Number(m[1]) * (m[2] === "Gi" ? 1024 : 1);
}

function blank(v: string | undefined): boolean {
  return v === undefined || v.trim() === "";
}

function checkHeapDeclaration(d: HeapDeclaration): HeapCheck {
  const failures: string[] = [];
  if (blank(d.memory)) failures.push(`${d.service}: container memory is not declared`);
  if (blank(d.heapMb)) {
    failures.push(
      `${d.service}: heap ceiling is not declared (Node would size its own heap from the container)`,
    );
  }
  if (failures.length > 0) return { service: d.service, failures };

  const memoryMb = parseMemoryMb(d.memory as string);
  if (memoryMb === null) {
    failures.push(`${d.service}: container memory '${d.memory}' is not <integer>Mi or <integer>Gi`);
  }
  const heapText = (d.heapMb as string).trim();
  const heapMb = /^[1-9][0-9]*$/.test(heapText) ? Number(heapText) : null;
  if (heapMb === null) {
    failures.push(`${d.service}: heap ceiling '${d.heapMb}' is not a positive integer of MB`);
  }
  if (memoryMb === null || heapMb === null) return { service: d.service, failures };

  const maxHeapMb = Math.floor(memoryMb * MAX_HEAP_SHARE);
  if (heapMb > maxHeapMb) {
    failures.push(
      `${d.service}: heap ceiling ${heapMb} MB is above ${MAX_HEAP_SHARE * 100}% of its ` +
        `${d.memory} container (${memoryMb} MB; the most it may be is ${maxHeapMb} MB)`,
    );
  }
  return { service: d.service, failures, memoryMb, heapMb, maxHeapMb };
}

/**
 * deploy.sh's `HEAP_DECLARATIONS`: `service:memory:heapMb`, comma-separated. An empty memory or
 * heap field is KEPT as undeclared so {@link checkHeapDeclaration} can name it; a shape that
 * cannot be read at all throws, because a guard that drops an entry would pass by checking less.
 */
export function parseHeapDeclarations(spec: string | undefined): HeapDeclaration[] {
  if (spec === undefined || spec.trim() === "") {
    throw new Error("HEAP_DECLARATIONS is empty: no service's memory and heap ceiling reached the guard");
  }
  return spec.split(",").map((entry) => {
    const parts = entry.split(":");
    if (parts.length !== 3 || parts[0].trim() === "") {
      throw new Error(`HEAP_DECLARATIONS entry '${entry}' is not service:memory:heapMb`);
    }
    const [service, memory, heapMb] = parts.map((p) => p.trim());
    return {
      service,
      memory: memory === "" ? undefined : memory,
      heapMb: heapMb === "" ? undefined : heapMb,
    };
  });
}

/** Every declaration checked; `ok` only when none has a failure. */
export function checkHeapDeclarations(declarations: HeapDeclaration[]): {
  ok: boolean;
  checks: HeapCheck[];
} {
  const checks = declarations.map(checkHeapDeclaration);
  return { ok: checks.every((c) => c.failures.length === 0), checks };
}

/**
 * How far above `--max-old-space-size` a running instance's `heap_size_limit` may read and still
 * count as the declared ceiling. V8 reports old generation PLUS young generation, and sizes the
 * young generation from the memory it can see, so the two never match exactly.
 *
 * Measured 2026-12-10 on the image the service runs (node:24.22.2-alpine, arm64 and amd64 alike,
 * `docker run -m <container> -e NODE_OPTIONS=--max-old-space-size=<n>`):
 *   container 2g,   --max-old-space-size=1536  →  1632 MB  (+96)
 *   container 512m, --max-old-space-size=384   →   387 MB  (+3)
 * and on a developer machine (macOS arm64, Node 24.22.3, no container limit):
 *   --max-old-space-size=1536  →  1728 MB  (+192)
 *   --max-old-space-size=384   →   576 MB  (+192)
 * The same image with NO ceiling declared reads 259 MB in 512m and 1120 MB in 2g — both BELOW
 * the declared value, which is why the lower bound is exact: a limit under the declaration means
 * the declaration did not arrive.
 */
export const HEAP_LIMIT_TOLERANCE_MB = 256;

/** True when a reported `heap_size_limit` (MB) is the declared ceiling, give or take the young generation. */
export function heapLimitMatches(actualMb: number, declaredMb: number): boolean {
  return actualMb >= declaredMb && actualMb <= declaredMb + HEAP_LIMIT_TOLERANCE_MB;
}
