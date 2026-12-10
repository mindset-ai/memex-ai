// spec-676 t-2 (ac-4) — the board AC-health read, run in a process whose heap is capped.
//
// Not a test and not imported by anything: acs-health-small-heap.spec-676.integration.test.ts
// spawns it as
//
//   node --max-old-space-size=256 --expose-gc --import tsx <this file>
//
// A child process is the seam because a heap limit cannot be set on the test runner
// itself. It runs the REAL read, `listDocs` with `includeAcHealth` (and so the real
// `aggregateAcHealthForBriefs`), READS times at once against the Memex the parent seeded,
// and prints ONE JSON line on stdout. Before spec-676 it never got that far: it died with
// "JavaScript heap out of memory", which is what the parent asserts on.
//
// WHAT "HEAP GROWTH" MEANS HERE. The number the parent holds to a budget is growth in the
// LIVE heap: what the reads are holding, measured straight after a forced collection at
// every step boundary of every read. That includes the moment that matters, when the
// AC-health fetch has resolved and everything it returned is held at once. Plain
// `heapUsed` is reported beside it (`rawPeakMb`) but not budgeted: it also counts garbage
// the young generation has not collected yet, which measured about 45 MB for four reads
// of this board however little they retained, and says more about V8's semi-space size
// than about the read.
//
// Environment (all set by the parent):
//   DATABASE_URL            the vitest worker's own database
//   AC_HEALTH_HEAP_MEMEX_ID the seeded Memex
//   AC_HEALTH_HEAP_READS    how many board reads to run at once (default 4)

import { getHeapStatistics } from "node:v8";

const memexId = process.env.AC_HEALTH_HEAP_MEMEX_ID;
const collect = (globalThis as { gc?: () => void }).gc;
if (!memexId || !collect) {
  console.error("ac-health-heap-child: needs AC_HEALTH_HEAP_MEMEX_ID and node --expose-gc");
  process.exit(2);
}
const reads = Number(process.env.AC_HEALTH_HEAP_READS ?? 4);

// Loaded after the argument check so a mis-spawn fails fast, before the server graph.
const { listDocs } = await import("../documents.js");
const { startListTiming } = await import("../../observability/docs-list-timing.js");

const MB = 1024 * 1024;
const heapUsed = () => process.memoryUsage().heapUsed;

collect();
const baseline = heapUsed();
let livePeak = baseline;
let rawPeak = baseline;
const sampleRaw = () => {
  rawPeak = Math.max(rawPeak, heapUsed());
};
/** What is held right now: collect first, so garbage does not count. */
const sampleLive = () => {
  sampleRaw();
  collect();
  livePeak = Math.max(livePeak, heapUsed());
};

const interval = setInterval(sampleRaw, 1);
const startedAt = performance.now();
const results = await Promise.all(
  Array.from({ length: reads }, async () => {
    const inner = startListTiming();
    const docs = await listDocs(memexId, {
      docType: "spec",
      includeAcHealth: true,
      // The real recorder, with a heap sample at every boundary it is told about.
      // `add("acHealthRows")` and `record("acHealthFetch")` are called by the aggregator
      // while the fetched rows are still in scope.
      timing: {
        step: async (name, fn) => {
          try {
            return await inner.step(name, fn);
          } finally {
            sampleLive();
          }
        },
        add: (name, n) => {
          sampleLive();
          inner.add(name, n);
        },
        record: (name, ms) => {
          sampleLive();
          inner.record(name, ms);
        },
      },
    });
    sampleLive();
    const snap = inner.finish();
    let totalActive = 0;
    let covered = 0;
    let failing = 0;
    let verified = 0;
    for (const doc of docs) {
      totalActive += doc.acHealth?.totalActive ?? 0;
      covered += doc.acHealth?.covered ?? 0;
      failing += doc.acHealth?.failing ?? 0;
      verified += doc.acHealth?.verified ?? 0;
    }
    return {
      specs: docs.length,
      totalActive,
      covered,
      failing,
      verified,
      acHealthRows: snap.counts.acHealthRows ?? 0,
      acHealthBytes: snap.counts.acHealthBytes ?? 0,
    };
  }),
);
sampleLive();
clearInterval(interval);

const round = (bytes: number) => Math.round((bytes / MB) * 10) / 10;
console.log(
  JSON.stringify({
    reads,
    heapLimitMb: round(getHeapStatistics().heap_size_limit),
    baselineMb: round(baseline),
    livePeakMb: round(livePeak),
    growthMb: round(livePeak - baseline),
    rawPeakMb: round(rawPeak),
    elapsedMs: Math.round(performance.now() - startedAt),
    results,
  }),
);
process.exit(0);
