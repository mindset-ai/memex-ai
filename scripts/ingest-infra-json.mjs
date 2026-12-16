#!/usr/bin/env node
// spec-665 t-4 / t-5: JSON planners for scripts/provision-ingest-route.sh and
// scripts/provision-alerts.sh. gcloud prints JSON; bash cannot edit it safely and jq is not
// a given on an operator's machine, while node is (this is a node repo). Every function is
// PURE and exported for the regression test (ingest-service.spec-665.regression.test.ts); the
// CLI at the bottom reads gcloud's JSON on stdin and writes JSON to stdout. Modelled on
// scripts/partition-maintenance/gcloud-json.mjs.
//
//   node ingest-infra-json.mjs url-map-plan --api-backend memex-api-backend \
//        --ingest-backend-url <full backendServices URL>      (stdin: url-maps describe --format=json)
//     prints {"changed":bool,"urlMap":{...},"notes":[...]} — urlMap is ready for
//     `gcloud compute url-maps import`. Exit 3 when the map cannot be edited safely.
//
//   node ingest-infra-json.mjs backend-create-args --name <n> --global   (stdin: backend-services describe --format=json)
//     prints one gcloud flag per line: memex-api-backend's settings, reproduced.
//
//   node ingest-infra-json.mjs alert-plan --project <p> --url-map <m> --api-service <s> \
//        --ingest-service <s> --channels <a,b> --fivexx <n> --backlog <n> --shed <n> \
//        [--warning-channels <a,b>] --crash-renotify-s <n> --crash-autoclose-s <n> \
//        --crash-loop <n> --crash-loop-window-s <n> --board-rows <n> --board-slow-ms <n> \
//        --board-slow-count <n>                                (stdin: monitoring policies list --format=json)
//     prints {"metrics":[...],"policies":[...]} with only the policies still to create:
//     the three spec-665 policies and the four spec-676 ones (crash and heavy-read alerts).

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// ── URL map ─────────────────────────────────────────────────────────────────

/** The paths memex-ingest owns. Exactly these two, and nothing that merely starts with them. */
export const INGEST_PATHS = Object.freeze({ full: "/api/test-events", prefix: "/api/test-events/" });

/**
 * Paths whose routing must NOT change. The ingest paths must move; these must land exactly
 * where they landed before. `/api/test-eventsX` is the near-miss a bare prefix would steal.
 */
export const UNCHANGED_PROBES = Object.freeze([
  "/",
  "/api/",
  "/api/health",
  "/api/test-eventsX",
  "/api/test-event",
  "/api/specs",
  "/mcp",
  "/install.sh",
  "/some-namespace/main/specs/spec-1",
]);

const MOVED_PROBES = Object.freeze(["/api/test-events", "/api/test-events/", "/api/test-events/batch"]);

function backendName(url) {
  return typeof url === "string" ? url.split("/").pop() : undefined;
}

/**
 * Does one matchRule match `path`? Returns true / false, or "unknown" when the rule carries
 * a condition this planner does not evaluate (regex, path template, header or query match).
 * Unknown is never guessed at — the caller refuses to edit around it.
 */
export function matchRuleMatches(rule, path) {
  if (rule.regexMatch !== undefined || rule.pathTemplateMatch !== undefined) return "unknown";
  if ((rule.headerMatches ?? []).length || (rule.queryParameterMatches ?? []).length) return "unknown";
  if ((rule.metadataFilters ?? []).length) return "unknown";
  const ci = rule.ignoreCase === true;
  const p = ci ? path.toLowerCase() : path;
  if (rule.prefixMatch !== undefined) return p.startsWith(ci ? rule.prefixMatch.toLowerCase() : rule.prefixMatch);
  if (rule.fullPathMatch !== undefined) return p === (ci ? rule.fullPathMatch.toLowerCase() : rule.fullPathMatch);
  return "unknown";
}

function ruleTarget(rule) {
  if (rule.service) return backendName(rule.service);
  if (rule.urlRedirect) return "<redirect>";
  const weighted = rule.routeAction?.weightedBackendServices;
  if (Array.isArray(weighted)) return `<weighted:${weighted.map((w) => backendName(w.backendService)).join("+")}>`;
  return "<none>";
}

function pathRuleMatches(pattern, path) {
  return pattern.endsWith("/*") ? path.startsWith(pattern.slice(0, -1)) : path === pattern;
}

/**
 * Which backend does `path` reach inside one path matcher? Mirrors the load balancer: route
 * rules by ascending priority, first match wins; else path rules, longest pattern wins; else
 * the matcher's default. Throws when a rule it would have to pass is "unknown".
 */
export function resolvePath(matcher, path) {
  const routeRules = [...(matcher.routeRules ?? [])].sort((a, b) => a.priority - b.priority);
  for (const rule of routeRules) {
    const results = (rule.matchRules ?? []).map((m) => matchRuleMatches(m, path));
    if (results.includes(true)) return ruleTarget(rule);
    if (results.includes("unknown")) {
      throw new Error(
        `path matcher "${matcher.name}" route rule priority ${rule.priority} uses a condition this planner cannot evaluate for ${path} — edit by hand`,
      );
    }
  }
  let best;
  for (const rule of matcher.pathRules ?? []) {
    for (const pattern of rule.paths ?? []) {
      if (pathRuleMatches(pattern, path) && (!best || pattern.length > best.pattern.length)) {
        best = { pattern, target: backendName(rule.service) ?? "<none>" };
      }
    }
  }
  if (best) return best.target;
  if (matcher.defaultService) return backendName(matcher.defaultService);
  if (matcher.defaultUrlRedirect) return "<redirect>";
  return "<none>";
}

function firstConcreteHost(urlMap, matcherName) {
  for (const hr of urlMap.hostRules ?? []) {
    if (hr.pathMatcher !== matcherName) continue;
    const host = (hr.hosts ?? []).find((h) => h && !h.includes("*"));
    if (host) return host;
  }
  return undefined;
}

/**
 * Plan the url-map edit that sends /api/test-events and /api/test-events/* to memex-ingest.
 *
 * Every path matcher where those paths reach `apiBackend` today gets one new rule — a route
 * rule at a priority ABOVE (numerically below) the rule that sends them to memex-api, or a
 * path rule when the matcher uses path rules. Nothing else is touched: existing rules, host
 * rules, defaults and tests are carried over verbatim. The plan then RE-RESOLVES every probe
 * path in every matcher and refuses (throws) unless the ingest paths now reach ingest and
 * every other probe lands exactly where it did before. It also appends url-map `tests` (one
 * ingest path, one unchanged path per edited host), so `gcloud compute url-maps validate` and
 * the import itself check the routing server-side, now and on every future edit.
 *
 * Idempotent: a matcher whose ingest paths already reach the ingest backend is left alone.
 */
export function planIngestRoute(urlMapIn, { apiBackend, ingestBackendUrl }) {
  const urlMap = structuredClone(urlMapIn);
  const ingestBackend = backendName(ingestBackendUrl);
  const notes = [];
  let changed = false;
  const before = new Map();

  // Output-only fields that `import` must not be handed back. `fingerprint` STAYS: it makes
  // the import fail if the map changed since it was read, rather than overwrite that change.
  for (const k of ["id", "creationTimestamp", "selfLink", "kind"]) delete urlMap[k];

  for (const matcher of urlMap.pathMatchers ?? []) {
    before.set(matcher.name, Object.fromEntries([...UNCHANGED_PROBES, ...MOVED_PROBES].map((p) => [p, resolvePath(matcher, p)])));
  }

  for (const matcher of urlMap.pathMatchers ?? []) {
    const now = before.get(matcher.name);
    const moved = MOVED_PROBES.map((p) => now[p]);
    if (moved.every((t) => t === ingestBackend)) {
      notes.push(`${matcher.name}: already routes ${INGEST_PATHS.full}[/*] to ${ingestBackend} — unchanged`);
      continue;
    }
    if (!moved.some((t) => t === apiBackend)) {
      notes.push(`${matcher.name}: ${INGEST_PATHS.full} does not reach ${apiBackend} here (${moved.join(", ")}) — unchanged`);
      continue;
    }
    if (!moved.every((t) => t === apiBackend)) {
      throw new Error(`${matcher.name}: the ingest paths are split across backends (${moved.join(", ")}) — edit by hand`);
    }

    const routeRules = matcher.routeRules ?? [];
    if (routeRules.length > 0) {
      // The rule that sends the ingest paths to memex-api today: the lowest-priority-number
      // rule that matches /api/test-events/batch.
      const sorted = [...routeRules].sort((a, b) => a.priority - b.priority);
      const apiRule = sorted.find((r) => (r.matchRules ?? []).some((m) => matchRuleMatches(m, "/api/test-events/batch") === true));
      if (!apiRule) {
        throw new Error(`${matcher.name}: route rules exist but none sends /api/test-events to ${apiBackend} (it is the matcher default) — edit by hand`);
      }
      if (!apiRule.service || backendName(apiRule.service) !== apiBackend) {
        throw new Error(`${matcher.name}: the rule at priority ${apiRule.priority} is not a plain service rule for ${apiBackend} — edit by hand`);
      }
      const used = new Set(routeRules.map((r) => r.priority));
      let priority = apiRule.priority - 1;
      while (priority >= 0 && used.has(priority)) priority -= 1;
      if (priority < 0) {
        throw new Error(`${matcher.name}: no free priority below ${apiRule.priority} for the ingest rule — edit by hand`);
      }
      const base = (apiRule.matchRules ?? []).find((m) => matchRuleMatches(m, "/api/test-events/batch") === true) ?? {};
      const { prefixMatch: _p, fullPathMatch: _f, ...shared } = base;
      const rule = {
        ...structuredClone(apiRule),
        priority,
        description: "spec-665 t-4: test-result ingest to memex-ingest",
        matchRules: [
          { ...shared, fullPathMatch: INGEST_PATHS.full },
          { ...shared, prefixMatch: INGEST_PATHS.prefix },
        ],
        service: ingestBackendUrl,
      };
      matcher.routeRules = [...routeRules, rule].sort((a, b) => a.priority - b.priority);
      notes.push(`${matcher.name}: add route rule priority ${priority} (above /api rule at ${apiRule.priority}) → ${ingestBackend}`);
    } else {
      const taken = new Set((matcher.pathRules ?? []).flatMap((r) => r.paths ?? []));
      if (taken.has(INGEST_PATHS.full) || taken.has(`${INGEST_PATHS.full}/*`)) {
        throw new Error(`${matcher.name}: a path rule already names ${INGEST_PATHS.full} — edit by hand`);
      }
      matcher.pathRules = [
        ...(matcher.pathRules ?? []),
        { paths: [INGEST_PATHS.full, `${INGEST_PATHS.full}/*`], service: ingestBackendUrl },
      ];
      notes.push(`${matcher.name}: add path rule ${INGEST_PATHS.full}, ${INGEST_PATHS.full}/* → ${ingestBackend}`);
    }
    changed = true;

    const host = firstConcreteHost(urlMap, matcher.name);
    if (host) {
      const apiUrl = ingestBackendUrl.replace(/[^/]+$/, apiBackend);
      const tests = urlMap.tests ?? [];
      const want = [
        { host, path: "/api/test-events/batch", service: ingestBackendUrl },
        { host, path: "/api/health", service: apiUrl },
      ];
      for (const t of want) {
        if (!tests.some((x) => x.host === t.host && x.path === t.path)) tests.push(t);
      }
      urlMap.tests = tests;
    } else {
      notes.push(`${matcher.name}: no concrete host in its host rules — no url-map tests added for it`);
    }
  }

  // The proof, re-derived from the EDITED map: ingest paths moved, everything else identical.
  for (const matcher of urlMap.pathMatchers ?? []) {
    const was = before.get(matcher.name);
    for (const p of UNCHANGED_PROBES) {
      const after = resolvePath(matcher, p);
      if (after !== was[p]) throw new Error(`${matcher.name}: ${p} would move ${was[p]} → ${after} — refusing`);
    }
    if (MOVED_PROBES.some((p) => was[p] === apiBackend)) {
      for (const p of MOVED_PROBES) {
        const after = resolvePath(matcher, p);
        if (after !== ingestBackend) throw new Error(`${matcher.name}: ${p} reaches ${after}, not ${ingestBackend} — refusing`);
      }
    }
  }

  return { changed, urlMap, notes };
}

// ── Backend service ─────────────────────────────────────────────────────────

/**
 * The `gcloud compute backend-services create` flags that reproduce memex-api-backend's
 * settings for memex-ingest-backend: scheme, protocol, request logging, custom headers, CDN,
 * and a non-default timeout. The Cloud Armor policy is not a `create` flag — see
 * {@link securityPolicyName}, applied by the script with `backend-services update`. Read from the live backend every run, so
 * the two cannot differ by a value someone typed. The serverless NEG is attached separately
 * (add-backend), exactly as memex-api-backend's is.
 *
 * `timeoutSec` is passed only when it differs from the default 30: Google documents that a
 * serverless-NEG backend's request timeout is the Cloud Run service's own, and a non-default
 * value on such a backend is rejected — so an explicit non-default is surfaced, not hidden.
 */
export function backendCreateArgs(api, { name }) {
  const args = [name, "--global"];
  if (api.loadBalancingScheme) args.push(`--load-balancing-scheme=${api.loadBalancingScheme}`);
  if (api.protocol) args.push(`--protocol=${api.protocol}`);
  if (api.timeoutSec !== undefined && api.timeoutSec !== 30) args.push(`--timeout=${api.timeoutSec}s`);
  if (api.logConfig?.enable) {
    args.push("--enable-logging");
    if (api.logConfig.sampleRate !== undefined) args.push(`--logging-sample-rate=${api.logConfig.sampleRate}`);
  }
  if (api.enableCDN) args.push("--enable-cdn");
  for (const h of api.customRequestHeaders ?? []) args.push(`--custom-request-header=${h}`);
  for (const h of api.customResponseHeaders ?? []) args.push(`--custom-response-header=${h}`);
  args.push("--description=spec-665 t-4: memex-ingest (test-result uploads); settings copied from memex-api-backend");
  return args;
}

/** memex-api-backend's Cloud Armor policy name, or "" — copied so ingest is not the unarmoured door. */
export function securityPolicyName(api) {
  return api?.securityPolicy ? backendName(api.securityPolicy) : "";
}

// ── Alerting (t-5) ──────────────────────────────────────────────────────────

/** Log-based metric names. Stable: the alert policies below refer to them by these names. */
export const METRIC_NAMES = Object.freeze({
  backlog: "memex_ingest_backlog_total",
  shed: "memex_emission_shed_requests",
});

/** Display names double as the idempotency key: a policy with this name is never recreated. */
export const POLICY_NAMES = Object.freeze({
  fivexx: "memex 5xx burst (spec-665)",
  backlog: "memex ingest backlog above threshold (spec-665)",
  shed: "memex emission gate would-shed rate (spec-665)",
});

/**
 * Log-based metric bodies for `gcloud logging metrics create NAME --config-from-file`.
 *
 * - backlog: a DISTRIBUTION over `total` on the drain worker's `event="ingest_backlog"` JSON
 *   line. Not filtered by service: the worker runs only where MEMEX_INGEST_WORKER=1, and a
 *   filter on the service name would go silent the day the service is renamed.
 * - shed: a COUNTER of `event="emission_shed"` lines (one line per refused-or-would-refuse
 *   request), labelled by `mode` (shadow | enforcing) and `cause`.
 */
export function logMetricBodies() {
  return [
    {
      name: METRIC_NAMES.backlog,
      description: "spec-665 t-5: unapplied test-event backlog (jsonPayload.total of event=ingest_backlog)",
      filter: 'resource.type="cloud_run_revision" AND jsonPayload.event="ingest_backlog"',
      valueExtractor: "EXTRACT(jsonPayload.total)",
      metricDescriptor: { metricKind: "DELTA", valueType: "DISTRIBUTION", unit: "1" },
      bucketOptions: { exponentialBuckets: { numFiniteBuckets: 40, growthFactor: 1.5, scale: 1 } },
    },
    {
      name: METRIC_NAMES.shed,
      description: "spec-665 t-5: emission admission gate refusals and would-be refusals (event=emission_shed)",
      filter: 'resource.type="cloud_run_revision" AND jsonPayload.event="emission_shed"',
      metricDescriptor: {
        metricKind: "DELTA",
        valueType: "INT64",
        unit: "1",
        labels: [
          { key: "mode", valueType: "STRING", description: "shadow | enforcing" },
          { key: "cause", valueType: "STRING", description: "which bound refused" },
        ],
      },
      labelExtractors: { mode: "EXTRACT(jsonPayload.mode)", cause: "EXTRACT(jsonPayload.cause)" },
    },
  ];
}

function thresholdCondition(displayName, { filter, aggregations, threshold, duration }) {
  return {
    displayName,
    conditionThreshold: {
      filter,
      aggregations,
      comparison: "COMPARISON_GT",
      thresholdValue: threshold,
      duration,
      trigger: { count: 1 },
    },
  };
}

/** The three alert policies (ac-5), as `gcloud monitoring policies create --policy-from-file` bodies. */
export function alertPolicyBodies({ urlMap, apiService, ingestService, channels, fivexx, backlog, shed, env }) {
  if (!Array.isArray(channels) || channels.length === 0) throw new Error("at least one notification channel is required");
  for (const [k, v] of Object.entries({ fivexx, backlog, shed })) {
    if (!Number.isFinite(v) || v <= 0) throw new Error(`threshold ${k} must be a positive number (got ${v})`);
  }
  const sum2m = [{ alignmentPeriod: "120s", perSeriesAligner: "ALIGN_SUM", crossSeriesReducer: "REDUCE_SUM" }];
  const doc = (text) => ({ content: `${text}\n\nEnv: ${env}. Source: spec-665 t-5 (scripts/provision-alerts.sh). Recovery: std-56.`, mimeType: "text/markdown" });
  return [
    {
      displayName: POLICY_NAMES.fivexx,
      combiner: "OR",
      notificationChannels: channels,
      documentation: doc(
        `More than ${fivexx} 5xx responses in 2 minutes, at the load balancer (${urlMap}) or on Cloud Run ${apiService} / ${ingestService}. ` +
          "Users are seeing errors. Check Cloud Run instance counts and Cloud SQL connections first (the 2026-12-01 incident was connection exhaustion).",
      ),
      conditions: [
        thresholdCondition(`LB ${urlMap} 5xx > ${fivexx} / 2 min`, {
          filter: `resource.type = "https_lb_rule" AND resource.labels.url_map_name = "${urlMap}" AND metric.type = "loadbalancing.googleapis.com/https/request_count" AND metric.labels.response_code_class = 500`,
          aggregations: sum2m,
          threshold: fivexx,
          duration: "0s",
        }),
        thresholdCondition(`Cloud Run ${apiService} 5xx > ${fivexx} / 2 min`, {
          filter: `resource.type = "cloud_run_revision" AND resource.labels.service_name = "${apiService}" AND metric.type = "run.googleapis.com/request_count" AND metric.labels.response_code_class = "5xx"`,
          aggregations: sum2m,
          threshold: fivexx,
          duration: "0s",
        }),
        thresholdCondition(`Cloud Run ${ingestService} 5xx > ${fivexx} / 2 min`, {
          filter: `resource.type = "cloud_run_revision" AND resource.labels.service_name = "${ingestService}" AND metric.type = "run.googleapis.com/request_count" AND metric.labels.response_code_class = "5xx"`,
          aggregations: sum2m,
          threshold: fivexx,
          duration: "0s",
        }),
      ],
    },
    {
      displayName: POLICY_NAMES.backlog,
      combiner: "OR",
      notificationChannels: channels,
      documentation: doc(
        `The unapplied test-event backlog has stayed above ${backlog} for 5 minutes. AC verdicts are landing late. ` +
          `Check the ${ingestService} drain worker (logs: jsonPayload.event="ingest_backlog") and its instance count.`,
      ),
      conditions: [
        thresholdCondition(`ingest backlog > ${backlog} for 5 min`, {
          filter: `resource.type = "cloud_run_revision" AND metric.type = "logging.googleapis.com/user/${METRIC_NAMES.backlog}"`,
          aggregations: [{ alignmentPeriod: "60s", perSeriesAligner: "ALIGN_PERCENTILE_99", crossSeriesReducer: "REDUCE_MAX" }],
          threshold: backlog,
          duration: "300s",
        }),
      ],
    },
    {
      displayName: POLICY_NAMES.shed,
      combiner: "OR",
      notificationChannels: channels,
      documentation: doc(
        `The emission admission gate refused (or, in shadow mode, would have refused) more than ${shed} uploads in 5 minutes. ` +
          "In enforcing mode CI verification results are being dropped; in shadow mode the mark would be hit. See spec-665 dec-4.",
      ),
      conditions: [
        thresholdCondition(`emission_shed > ${shed} / 5 min`, {
          filter: `resource.type = "cloud_run_revision" AND metric.type = "logging.googleapis.com/user/${METRIC_NAMES.shed}"`,
          aggregations: [{ alignmentPeriod: "300s", perSeriesAligner: "ALIGN_SUM", crossSeriesReducer: "REDUCE_SUM" }],
          threshold: shed,
          duration: "0s",
        }),
      ],
    },
  ];
}

// ── Crash and heavy-read alerting (spec-676 t-6, ac-10) ─────────────────────
//
// Kept beside the spec-665 bodies and NOT folded into them: `alertPolicyBodies` and
// `logMetricBodies` are pinned by position in ingest-service.spec-665.regression.test.ts.

/** Log-based metric names for the spec-676 policies. */
export const CRASH_METRIC_NAMES = Object.freeze({
  instanceStarts: "memex_instance_starts",
  heavyBoardRead: "memex_board_read_heavy",
  slowBoardRead: "memex_board_read_slow",
});

/** Display names (the idempotency key) of the four spec-676 policies. */
export const CRASH_POLICY_NAMES = Object.freeze({
  heapCrash: "memex heap out-of-memory crash (spec-676)",
  memoryLimit: "memex container memory limit exceeded (spec-676)",
  crashLoop: "memex instance crash loop (spec-676)",
  heavyRead: "memex heavy board read (spec-676)",
});

/** The Cloud Run deploy-cutover start reason. Excluded from the crash-loop count. */
export const DEPLOY_START_REASON = "DEPLOYMENT_ROLLOUT";

function serviceScope(apiService, ingestService) {
  return `resource.type="cloud_run_revision" AND resource.labels.service_name=("${apiService}" OR "${ingestService}")`;
}

/**
 * The two log filters that page on ONE matching line (log-match policies, no metric).
 *
 * - heapCrash: Node's own abort line, or Cloud Run's report of the SIGABRT that follows it.
 *   Either alone is enough: the Node line is lost if stderr is not flushed before the abort.
 * - memoryLimit: Cloud Run's "Memory limit of N MiB exceeded with M MiB used" line, written
 *   when the CONTAINER is killed (the heap ceiling was above what the container could hold).
 */
export function crashLogFilters({ apiService, ingestService }) {
  const scope = serviceScope(apiService, ingestService);
  return {
    heapCrash: `${scope} AND (textPayload:"JavaScript heap out of memory" OR textPayload:"Container terminated on signal 6")`,
    memoryLimit: `${scope} AND textPayload:"Memory limit of" AND textPayload:"exceeded"`,
  };
}

function requireNumber(name, v, { min, integer = true }) {
  if (!Number.isFinite(v) || v < min || (integer && !Number.isInteger(v))) {
    throw new Error(`${name} must be ${integer ? "an integer" : "a number"} of at least ${min} (got ${v})`);
  }
}

function validateCrashInput({ crashRenotifyS, crashAutocloseS, crashLoop, crashLoopWindowS, boardRows, boardSlowMs, boardSlowCount }) {
  // 300 s and 1800 s are Cloud Monitoring's own floors for these two fields.
  requireNumber("crashRenotifyS", crashRenotifyS, { min: 300 });
  requireNumber("crashAutocloseS", crashAutocloseS, { min: 1800 });
  requireNumber("crashLoop", crashLoop, { min: 1 });
  requireNumber("crashLoopWindowS", crashLoopWindowS, { min: 60 });
  if (crashLoopWindowS % 60 !== 0) throw new Error(`crashLoopWindowS must be a multiple of 60 (got ${crashLoopWindowS})`);
  requireNumber("boardRows", boardRows, { min: 1 });
  requireNumber("boardSlowMs", boardSlowMs, { min: 1 });
  requireNumber("boardSlowCount", boardSlowCount, { min: 0 });
}

/**
 * Log-based COUNTER metrics for the two policies that need a count over a window.
 *
 * - instanceStarts: one per Cloud Run "Starting new instance. Reason: X - …" system line,
 *   labelled with X so the policy can leave deploy cutovers out. The service comes from the
 *   resource labels every log-based metric keeps.
 * - heavyBoardRead / slowBoardRead: one per `docs_list_timing` line over the row or time
 *   bound. The bound is IN the filter, so a single heavy read is counted exactly; a
 *   distribution's p99 would hide one heavy read among a hundred light ones. Not filtered
 *   by service, for the reason the backlog metric is not.
 */
export function crashMetricBodies(input) {
  validateCrashInput(input);
  const { apiService, ingestService, boardRows, boardSlowMs } = input;
  const counter = (labels) => ({ metricKind: "DELTA", valueType: "INT64", unit: "1", ...(labels ? { labels } : {}) });
  return [
    {
      name: CRASH_METRIC_NAMES.instanceStarts,
      description: "spec-676 t-6: Cloud Run instance starts (system log 'Starting new instance'), labelled by start reason",
      filter: `${serviceScope(apiService, ingestService)} AND textPayload:"Starting new instance"`,
      metricDescriptor: counter([{ key: "reason", valueType: "STRING", description: "AUTOSCALING | DEPLOYMENT_ROLLOUT | ...; empty when the line names none" }]),
      labelExtractors: { reason: 'REGEXP_EXTRACT(textPayload, "Reason: ([A-Z_]+)")' },
    },
    {
      name: CRASH_METRIC_NAMES.heavyBoardRead,
      description: `spec-676 t-6: docs list reads that fetched more than ${boardRows} AC-health rows (event=docs_list_timing)`,
      filter: `resource.type="cloud_run_revision" AND jsonPayload.event="docs_list_timing" AND jsonPayload.counts.acHealthRows>${boardRows}`,
      metricDescriptor: counter(),
    },
    {
      name: CRASH_METRIC_NAMES.slowBoardRead,
      description: `spec-676 t-6: docs list reads slower than ${boardSlowMs} ms (event=docs_list_timing)`,
      filter: `resource.type="cloud_run_revision" AND jsonPayload.event="docs_list_timing" AND jsonPayload.totalMs>${boardSlowMs}`,
      metricDescriptor: counter(),
    },
  ];
}

/** The four spec-676 policies, as `gcloud monitoring policies create --policy-from-file` bodies. */
export function crashAlertPolicyBodies(input) {
  validateCrashInput(input);
  const { apiService, ingestService, channels, warningChannels, env } = input;
  const { crashRenotifyS, crashAutocloseS, crashLoop, crashLoopWindowS, boardRows, boardSlowMs, boardSlowCount } = input;
  if (!Array.isArray(channels) || channels.length === 0) throw new Error("at least one notification channel is required");
  const warnTo = Array.isArray(warningChannels) && warningChannels.length > 0 ? warningChannels : channels;
  const filters = crashLogFilters({ apiService, ingestService });
  const doc = (text) => ({ content: `${text}\n\nEnv: ${env}. Source: spec-676 t-6 (scripts/provision-alerts.sh). Recovery: std-56.`, mimeType: "text/markdown" });
  const windowMin = crashLoopWindowS / 60;
  const logMatch = (displayName, conditionName, filter, text) => ({
    displayName,
    combiner: "OR",
    severity: "CRITICAL",
    notificationChannels: channels,
    documentation: doc(text),
    conditions: [{ displayName: conditionName, conditionMatchedLog: { filter } }],
    // A log-match policy notifies per matching line; the rate limit is what makes a crash
    // loop one notification every period, not one per crash.
    alertStrategy: { notificationRateLimit: { period: `${crashRenotifyS}s` }, autoClose: `${crashAutocloseS}s` },
  });
  const starts = (service) =>
    thresholdCondition(`${service} instance starts > ${crashLoop} / ${windowMin} min (deploys excluded)`, {
      filter: `resource.type = "cloud_run_revision" AND resource.labels.service_name = "${service}" AND metric.type = "logging.googleapis.com/user/${CRASH_METRIC_NAMES.instanceStarts}" AND metric.labels.reason != "${DEPLOY_START_REASON}"`,
      aggregations: [{ alignmentPeriod: `${crashLoopWindowS}s`, perSeriesAligner: "ALIGN_SUM", crossSeriesReducer: "REDUCE_SUM" }],
      threshold: crashLoop,
      duration: "0s",
    });
  const sum5m = [{ alignmentPeriod: "300s", perSeriesAligner: "ALIGN_SUM", crossSeriesReducer: "REDUCE_SUM" }];
  return [
    logMatch(
      CRASH_POLICY_NAMES.heapCrash,
      `heap out of memory or signal 6 on ${apiService} / ${ingestService}`,
      filters.heapCrash,
      `A Node process on ${apiService} or ${ingestService} ran out of JavaScript heap and aborted (any one matching log line fires this). ` +
        "Requests on that instance were dropped. Find the request that every crashed instance served (2026-12-10: one tenant's Specs board read), " +
        "and check the service's memory and --max-old-space-size against what packages/server/deploy.sh declares.",
    ),
    logMatch(
      CRASH_POLICY_NAMES.memoryLimit,
      `container memory limit exceeded on ${apiService} / ${ingestService}`,
      filters.memoryLimit,
      `Cloud Run killed a container on ${apiService} or ${ingestService} for exceeding its memory limit (any one matching log line fires this). ` +
        "The process grew past the container before Node's own heap ceiling stopped it: check that the heap ceiling is below the container memory.",
    ),
    {
      displayName: CRASH_POLICY_NAMES.crashLoop,
      combiner: "OR",
      severity: "CRITICAL",
      notificationChannels: channels,
      documentation: doc(
        `More than ${crashLoop} instance starts in ${windowMin} minutes on one service, not counting starts whose reason is ${DEPLOY_START_REASON}. ` +
          "Instances are probably dying and being replaced. Check the service's logs for why they exit. " +
          "A sharp autoscale-up that adds this many instances at once also fires this: if instance count is rising with traffic and nothing is exiting, it is that.",
      ),
      conditions: [starts(apiService), starts(ingestService)],
      alertStrategy: { autoClose: `${crashAutocloseS}s` },
    },
    {
      displayName: CRASH_POLICY_NAMES.heavyRead,
      combiner: "OR",
      severity: "WARNING",
      notificationChannels: warnTo,
      documentation: doc(
        `Early warning, not an outage: a docs list read fetched more than ${boardRows} AC-health rows, or more than ${boardSlowCount} reads took over ${boardSlowMs} ms within 5 minutes. ` +
          'A tenant is approaching what one read can afford. Find it by memexId in the logs: jsonPayload.event="docs_list_timing".',
      ),
      conditions: [
        thresholdCondition(`board read fetched > ${boardRows} AC-health rows`, {
          filter: `resource.type = "cloud_run_revision" AND metric.type = "logging.googleapis.com/user/${CRASH_METRIC_NAMES.heavyBoardRead}"`,
          aggregations: sum5m,
          threshold: 0,
          duration: "0s",
        }),
        thresholdCondition(`more than ${boardSlowCount} board reads over ${boardSlowMs} ms / 5 min`, {
          filter: `resource.type = "cloud_run_revision" AND metric.type = "logging.googleapis.com/user/${CRASH_METRIC_NAMES.slowBoardRead}"`,
          aggregations: sum5m,
          threshold: boardSlowCount,
          duration: "0s",
        }),
      ],
      alertStrategy: { autoClose: `${crashAutocloseS}s` },
    },
  ];
}

/** Keep only the policies whose display name does not exist yet. */
export function policiesToCreate(existing, desired) {
  const names = new Set((Array.isArray(existing) ? existing : []).map((p) => p?.displayName));
  return desired.filter((p) => !names.has(p.displayName));
}

// ── CLI ─────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[a.slice(2)] = true;
    else {
      out[a.slice(2)] = next;
      i++;
    }
  }
  return out;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const opts = parseArgs(rest);
  const raw = readFileSync(0, "utf8").trim();
  const json = raw ? JSON.parse(raw) : {};
  try {
    if (cmd === "url-map-plan") {
      const plan = planIngestRoute(json, { apiBackend: opts["api-backend"], ingestBackendUrl: opts["ingest-backend-url"] });
      process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
    } else if (cmd === "backend-create-args") {
      process.stdout.write(`${backendCreateArgs(json, { name: opts.name }).join("\n")}\n`);
    } else if (cmd === "security-policy") {
      process.stdout.write(securityPolicyName(json));
    } else if (cmd === "alert-plan") {
      const channels = String(opts.channels ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const desired = alertPolicyBodies({
        urlMap: opts["url-map"],
        apiService: opts["api-service"],
        ingestService: opts["ingest-service"],
        channels,
        fivexx: Number(opts.fivexx),
        backlog: Number(opts.backlog),
        shed: Number(opts.shed),
        env: opts.env,
      });
      const list = (v) => String(v === true ? "" : (v ?? "")).split(",").map((s) => s.trim()).filter(Boolean);
      const crashInput = {
        apiService: opts["api-service"],
        ingestService: opts["ingest-service"],
        channels,
        warningChannels: list(opts["warning-channels"]),
        env: opts.env,
        crashRenotifyS: Number(opts["crash-renotify-s"]),
        crashAutocloseS: Number(opts["crash-autoclose-s"]),
        crashLoop: Number(opts["crash-loop"]),
        crashLoopWindowS: Number(opts["crash-loop-window-s"]),
        boardRows: Number(opts["board-rows"]),
        boardSlowMs: Number(opts["board-slow-ms"]),
        boardSlowCount: Number(opts["board-slow-count"]),
      };
      const metrics = [...logMetricBodies(), ...crashMetricBodies(crashInput)];
      const policies = policiesToCreate(json, [...desired, ...crashAlertPolicyBodies(crashInput)]);
      process.stdout.write(`${JSON.stringify({ metrics, policies }, null, 2)}\n`);
    } else {
      console.error(`unknown command: ${cmd}`);
      process.exit(2);
    }
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(3);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
