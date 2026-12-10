// spec-665 t-4 / t-5 — memex-ingest as its own Cloud Run service, its place in the connection
// budget, the load-balancer route that sends it /api/test-events[/*], and the alerting.
//
// Four layers, each pinned at the level where it can actually fail:
//   1. the budget guard COUNTS memex-ingest — including on its first deploy, when it is not live
//      yet — and aborts prod when the sum no longer fits (pure: src/deploy/scaling-budget.ts);
//   2. deploy.sh's real Step 4 blocks, lifted and run under a recording gcloud, hand Cloud Run
//      the sizing dec-2 resolved, the worker switch on ingest only, and an env identical to
//      memex-api's outside the per-service keys;
//   3. the url-map planner moves exactly the ingest paths and refuses anything it cannot prove
//      (scripts/ingest-infra-json.mjs);
//   4. the alert bodies name real metrics, need a supplied channel, and are create-once.
//
// None of this reaches GCP. Whether the route is live is the smoke's job
// (__smoke__/ingest-route.smoke.test.ts); this file proves what the scripts WILL do.

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  computeBudget,
  decideOutcome,
  parsePlannedServices,
  withPlannedServices,
  type ServiceObservation,
} from "../deploy/scaling-budget.js";
import {
  INGEST_PATHS,
  UNCHANGED_PROBES,
  METRIC_NAMES,
  POLICY_NAMES,
  alertPolicyBodies,
  backendCreateArgs,
  logMetricBodies,
  planIngestRoute,
  policiesToCreate,
  resolvePath,
  securityPolicyName,
  // @ts-expect-error - untyped provisioning helper (no .d.ts), as partition-maintenance's
} from "../../../../scripts/ingest-infra-json.mjs";

const AC10 = "mindset-prod/memex-building-itself/specs/spec-665/acs/ac-10";
const AC2 = "mindset-prod/memex-building-itself/specs/spec-665/acs/ac-2";
const AC5 = "mindset-prod/memex-building-itself/specs/spec-665/acs/ac-5";
// spec-676 t-1: the two services now carry DIFFERENT --memory and NODE_OPTIONS on purpose.
const AC21_676 = "mindset-prod/memex-building-itself/specs/spec-676/acs/ac-21";

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const DEPLOY_SH = readFileSync(join(REPO_ROOT, "packages", "server", "deploy.sh"), "utf-8");
const DEPLOY_CONFIG = readFileSync(join(REPO_ROOT, "scripts", "deploy-config.sh"), "utf-8");
const VERIFY_SCRIPT = readFileSync(
  join(REPO_ROOT, "packages", "server", "scripts", "verify-scaling-budget.ts"),
  "utf-8",
);
const MAKEFILE = readFileSync(join(REPO_ROOT, "Makefile"), "utf-8");

// ── 1. The budget ─────────────────────────────────────────────────────────────

// Prod as documented in std-26 Gotcha #12: memex-api 2×8×5 = 80, backstage declared, admin 5.
const API: ServiceObservation = { service: "memex-api", maxInstances: 8, declaredPerInstance: 5 };
const BACKSTAGE: ServiceObservation = { service: "backstage", maxInstances: 3, declaredPerInstance: 11 };

describe("spec-665 ac-10: the pre-flight budget counts memex-ingest", () => {
  it("parses deploy.sh's PLANNED_SERVICES entry", () => {
    tagAc(AC10);
    expect(parsePlannedServices("memex-ingest:3:5")).toEqual([
      { service: "memex-ingest", maxInstances: 3, declaredPerInstance: 5 },
    ]);
    expect(parsePlannedServices(undefined)).toEqual([]);
    expect(parsePlannedServices("  ")).toEqual([]);
  });

  it.each(["memex-ingest:3", "memex-ingest:x:5", "memex-ingest:0:5", "memex-ingest:3:0", ":3:5"])(
    "refuses a malformed entry (%s) rather than silently dropping a term",
    (bad) => {
      tagAc(AC10);
      expect(() => parsePlannedServices(bad)).toThrow(/PLANNED_SERVICES/);
    },
  );

  it("APPENDS ingest on its first deploy, when it is not live yet", () => {
    tagAc(AC10);
    const services = withPlannedServices([API, BACKSTAGE], parsePlannedServices("memex-ingest:3:5"));
    expect(services.map((s) => s.service)).toEqual(["memex-api", "backstage", "memex-ingest"]);
    const budget = computeBudget({ services, usable: 197 });
    // 80 + 66 + 30 + 5 = 181 — dec-2's arithmetic, reproduced by the guard itself.
    expect(budget.terms.find((t) => t.service === "memex-ingest")?.peak).toBe(30);
    expect(budget.peakTotal).toBe(181);
    expect(budget.withinBudget).toBe(true);
  });

  it("REPLACES ingest's live numbers with the planned ones on later deploys", () => {
    tagAc(AC10);
    const liveIngest: ServiceObservation = { service: "memex-ingest", maxInstances: 1, declaredPerInstance: 5 };
    const services = withPlannedServices([API, liveIngest], parsePlannedServices("memex-ingest:3:5"));
    expect(services).toHaveLength(2);
    expect(services[1]).toMatchObject({ service: "memex-ingest", maxInstances: 3, declaredPerInstance: 5 });
  });

  it("aborts prod — and only warns on int — when ingest tips the sum over", () => {
    tagAc(AC10);
    // A ceiling where memex-api + backstage fit and adding ingest does not.
    const usable = 170;
    const without = computeBudget({ services: [API, BACKSTAGE], usable });
    expect(without.withinBudget).toBe(true);

    const withIngest = computeBudget({
      services: withPlannedServices([API, BACKSTAGE], parsePlannedServices("memex-ingest:3:5")),
      usable,
    });
    expect(withIngest.withinBudget).toBe(false);

    const prod = decideOutcome({ env: "prod", budget: withIngest });
    expect(prod.fatal).toBe(true);
    expect(prod.failures.join("\n")).toMatch(/memex-ingest 2×3×5=30/);

    const int = decideOutcome({ env: "int", budget: withIngest });
    expect(int.fatal).toBe(false);
    expect(int.warnings.join("\n")).toMatch(/memex-ingest/);
  });

  it("the guard applies planned services in plan mode only", () => {
    tagAc(AC10);
    expect(VERIFY_SCRIPT).toMatch(
      /mode === "plan" \? withPlannedServices\(ownPlanned, parsePlannedServices\(process\.env\.PLANNED_SERVICES\)\)/,
    );
  });

  it("deploy.sh hands the plan run ingest's term, at the values Step 4a applies", () => {
    tagAc(AC10);
    const planAt = DEPLOY_SH.indexOf("--mode=plan");
    const planLine = DEPLOY_SH.slice(DEPLOY_SH.lastIndexOf("\n", planAt), planAt);
    expect(planLine).toContain(
      'PLANNED_SERVICES="${INGEST_SERVICE}:${INGEST_MAX_INSTANCES}:${INGEST_DECLARED_CONNECTIONS}"',
    );
    expect(DEPLOY_SH).toContain("INGEST_DECLARED_CONNECTIONS=$(( INGEST_DB_POOL_MAX + 1 ))");
  });

  it("Step 4b re-checks ingest's APPLIED values after it deploys, without double-emitting", () => {
    tagAc(AC10);
    const ingestDeploy = DEPLOY_SH.indexOf('gcloud run deploy "${INGEST_SERVICE}"');
    const appliedLine = DEPLOY_SH.split("\n").find(
      (l) => l.includes('SERVICE="${INGEST_SERVICE}"') && l.includes("--mode=applied"),
    );
    expect(appliedLine).toBeDefined();
    expect(appliedLine).toContain('MAX_INSTANCES="${INGEST_MAX_INSTANCES}"');
    expect(appliedLine).toContain('MIN_INSTANCES="${INGEST_MIN_INSTANCES}"');
    expect(appliedLine).toContain('DB_POOL_MAX="${INGEST_DB_POOL_MAX}"');
    expect(appliedLine).toContain("MEMEX_EMIT=false");
    expect(DEPLOY_SH.indexOf(appliedLine as string)).toBeGreaterThan(ingestDeploy);
  });
});

// ── 2. deploy.sh, run ─────────────────────────────────────────────────────────

describe("spec-665 ac-10: deploy-config.sh declares memex-ingest's sizing (dec-2 = prod values)", () => {
  it.each([
    ["INGEST_SERVICE", "memex-ingest"],
    ["INGEST_MIN_INSTANCES", "1"],
    ["INGEST_MAX_INSTANCES", "3"],
    ["INGEST_DB_POOL_MAX", "4"],
    ["INGEST_WORKER_CONNECTIONS", "2"],
  ])("%s defaults to %s, overridable per env, and is exported to the guard", (key, value) => {
    tagAc(AC10);
    expect(DEPLOY_CONFIG).toContain(`${key}="\${${key}:-${value}}"`);
    const exportLine = DEPLOY_CONFIG.split("\n").find((l) => l.startsWith("export INGEST_SERVICE "));
    expect(exportLine?.split(/\s+/)).toContain(key);
  });

  it("the smoke receives the service names and the route switch", () => {
    tagAc(AC10);
    for (const env of ["int", "prod"]) {
      const target = MAKEFILE.slice(MAKEFILE.indexOf(`smoke-${env}:`), MAKEFILE.indexOf("pnpm --filter @memex/server smoke", MAKEFILE.indexOf(`smoke-${env}:`)));
      expect(target).toContain('SMOKE_INGEST_SERVICE="$$INGEST_SERVICE"');
      expect(target).toContain('SMOKE_INGEST_ROUTE="$${INGEST_ROUTE:-}"');
      expect(target).toContain('SMOKE_API_SERVICE="$$SERVICE"');
    }
  });
});

/** From the secrets wiring through the end of the memex-ingest deploy: both real gcloud calls. */
function step4Block(): string {
  const start = DEPLOY_SH.indexOf("# Build the secrets wiring string.");
  const end = DEPLOY_SH.indexOf("# END memex-ingest deploy");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return DEPLOY_SH.slice(start, end);
}

type DeployCall = { service: string; args: string[] };

/**
 * spec-676 t-1: the memory / heap-ceiling pairs, lifted from scripts/deploy-config.sh as written
 * rather than restated here, so the recorded calls carry the REAL declaration.
 */
function heapDeclarationLines(): string {
  const lines = DEPLOY_CONFIG.split("\n").filter((l) => /^(API|INGEST)_(MEMORY|HEAP_MB)="[^"$]*"$/.test(l));
  expect(lines).toHaveLength(4);
  return lines.join("\n");
}

function recordedDeploys(
  env: "int" | "prod",
  extra = "",
  transform: (block: string) => string = (b) => b,
): DeployCall[] {
  const dir = mkdtempSync(join(tmpdir(), "spec665-args-"));
  const out = join(dir, "calls").replace(/\\/g, "/");
  try {
    const harness = `
set -euo pipefail
gcloud() {
  if [ "$1 $2" = "run deploy" ]; then printf '%s\\0' "$@" >> "${out}"; printf '\\n--CALL--\\n' >> "${out}"; fi
  return 0
}
ENV="${env}"
GCP_PROJECT="fake-project"
REGION="us-fake1"
SERVICE="memex-api"
IMAGE="fake-image"
SERVICE_ACCOUNT="runtime@fake-project.iam.gserviceaccount.com"
CLOUD_SQL_INSTANCE_CONN="fake-project:us-fake1:fake-sql"
GOOGLE_CLIENT_ID="fake-client"
EMAIL_FROM="Fake <support@example.com>"
APP_BASE_URL="https://fake.example.com"
API_BASE_URL="https://fake.example.com"
SLACK_CLIENT_ID="fake-slack"
RUNTIME_DB_URL_SECRET="memex-api-database-url"
HAS_SLACK=1
HAS_COHERE=0
HAS_MIXPANEL=1
HAS_STRIPE=0
HAS_GOOGLE_ADS_CONVERSIONS=0
HAS_LINKEDIN_CONVERSIONS=0
MIN_INSTANCES=1
MAX_INSTANCES=8
DB_POOL_MAX=4
MEMEX_DECLARED_CONNECTIONS=5
INGEST_SERVICE="memex-ingest"
INGEST_MIN_INSTANCES=1
INGEST_MAX_INSTANCES=3
INGEST_DB_POOL_MAX=4
INGEST_WORKER_CONNECTIONS=2
INGEST_DECLARED_CONNECTIONS=5
MEMEX_EMISSION_GATE_MODE=shadow
COST_PANEL_MEMEXES="*"
MINDSET_LEGACY_MODES=""
${heapDeclarationLines()}
${extra}
${transform(step4Block())}
`;
    const script = join(dir, "harness.sh");
    writeFileSync(script, harness);
    const res = spawnSync("bash", [script], { encoding: "utf-8" });
    expect(res.status, res.stderr).toBe(0);
    return readFileSync(out, "utf-8")
      .split("\n--CALL--\n")
      .filter((c) => c.trim() !== "")
      .map((c) => {
        const args = c.split("\0").filter((a) => a !== "");
        return { service: args[2], args };
      });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function flag(args: string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name) return args[i + 1];
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return undefined;
}

function envMap(args: string[]): Map<string, string> {
  const raw = (flag(args, "--update-env-vars") ?? "").replace(/^\^\|\^/, "");
  return new Map(
    raw
      .split("|")
      .filter((kv) => kv !== "")
      .map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)] as [string, string]),
  );
}

/**
 * The keys that are SUPPOSED to differ between the two services — and nothing else.
 * NODE_OPTIONS joined on spec-676 t-1 (dec-5): each service declares its own heap ceiling.
 */
const PER_SERVICE_KEYS = new Set([
  "DB_POOL_MAX",
  "DB_CONNECTIONS_PER_INSTANCE",
  "MEMEX_INGEST_WORKER",
  "MEMEX_INGEST_WORKER_CONNECTIONS",
  "NODE_OPTIONS",
]);

/**
 * The flags that must be IDENTICAL on both services. `--memory` left this list on spec-676 t-1:
 * it is per-service now, and pinned to its declared value instead.
 */
const SHARED_FLAGS = [
  "--update-secrets",
  "--remove-secrets",
  "--remove-env-vars",
  "--add-cloudsql-instances",
  "--service-account",
  "--port",
  "--region",
  "--project",
];

/** A service's env list with the per-service keys taken out, in a stable order. */
function sharedEnv(m: Map<string, string>): [string, string][] {
  return [...m.entries()].filter(([k]) => !PER_SERVICE_KEYS.has(k)).sort(([x], [y]) => x.localeCompare(y));
}

describe.each(["int", "prod"] as const)("spec-665 t-4: deploy.sh Step 4 / 4a (%s)", (env) => {
  it("deploys memex-api, then memex-ingest from the SAME image", () => {
    tagAc(AC2);
    const calls = recordedDeploys(env);
    expect(calls.map((c) => c.service)).toEqual(["memex-api", "memex-ingest"]);
    expect(flag(calls[1].args, "--image")).toBe(flag(calls[0].args, "--image"));
  });

  it("memex-ingest gets dec-2's sizing, CPU always allocated, and the worker; memex-api declares it off", () => {
    tagAc(AC10);
    tagAc(AC2);
    const [api, ingest] = recordedDeploys(env);
    expect(flag(ingest.args, "--min-instances")).toBe("1");
    expect(flag(ingest.args, "--max-instances")).toBe("3");
    expect(flag(ingest.args, "--concurrency")).toBe("80");
    expect(ingest.args).toContain("--no-cpu-throttling");
    expect(ingest.args).toContain("--cpu-boost");

    const ie = envMap(ingest.args);
    expect(ie.get("DB_POOL_MAX")).toBe("4");
    expect(ie.get("DB_CONNECTIONS_PER_INSTANCE")).toBe("5");
    expect(ie.get("MEMEX_INGEST_WORKER")).toBe("1");
    expect(ie.get("MEMEX_INGEST_WORKER_CONNECTIONS")).toBe("2");

    // std-50: the worker switch is DECLARED on memex-api, not left to a default.
    const ae = envMap(api.args);
    expect(ae.get("MEMEX_INGEST_WORKER")).toBe("0");
    expect(ae.has("MEMEX_INGEST_WORKER_CONNECTIONS")).toBe(false);
    expect(api.args).not.toContain("--no-cpu-throttling");
  });

  it("memex-ingest gets the same secrets, runtime SA and Cloud SQL attachment as memex-api", () => {
    tagAc(AC10);
    const [api, ingest] = recordedDeploys(env);
    for (const name of SHARED_FLAGS) {
      expect(flag(ingest.args, name), name).toBe(flag(api.args, name));
    }
    expect(ingest.args).toContain("--allow-unauthenticated");
  });

  it("each service gets its OWN declared memory and heap ceiling (spec-676 dec-5)", () => {
    tagAc(AC21_676);
    const [api, ingest] = recordedDeploys(env);
    expect(flag(api.args, "--memory")).toBe("2Gi");
    expect(envMap(api.args).get("NODE_OPTIONS")).toBe("--max-old-space-size=1536");
    expect(flag(ingest.args, "--memory")).toBe("512Mi");
    expect(envMap(ingest.args).get("NODE_OPTIONS")).toBe("--max-old-space-size=384");
    // The `^|^` delimiter is what lets a value holding `=` and `--` through whole: the entry
    // reaches gcloud as one KEY=VALUE between pipes, split at the FIRST `=` only.
    const raw = flag(api.args, "--update-env-vars") ?? "";
    expect(raw.startsWith("^|^")).toBe(true);
    expect(raw.split("|")).toContain("NODE_OPTIONS=--max-old-space-size=1536");
  });

  it("those values are deploy-config.sh's, not literals in deploy.sh", () => {
    tagAc(AC21_676);
    const block = step4Block();
    expect(block).not.toMatch(/--memory\s+[0-9]/);
    expect(block).not.toMatch(/max-old-space-size=[0-9]/);
    const [api, ingest] = recordedDeploys(
      env,
      'API_MEMORY="4Gi"\nAPI_HEAP_MB="3000"\nINGEST_MEMORY="1Gi"\nINGEST_HEAP_MB="700"',
    );
    expect(flag(api.args, "--memory")).toBe("4Gi");
    expect(envMap(api.args).get("NODE_OPTIONS")).toBe("--max-old-space-size=3000");
    expect(flag(ingest.args, "--memory")).toBe("1Gi");
    expect(envMap(ingest.args).get("NODE_OPTIONS")).toBe("--max-old-space-size=700");
  });

  it("the two env lists are identical outside the per-service keys (no silent drift)", () => {
    tagAc(AC10);
    const [api, ingest] = recordedDeploys(env);
    const a = envMap(api.args);
    const i = envMap(ingest.args);
    expect(sharedEnv(i)).toEqual(sharedEnv(a));
    expect(a.size).toBeGreaterThan(10);
  });

  it("allowing --memory and NODE_OPTIONS to differ did not blunt the drift check", () => {
    tagAc(AC21_676);
    // The allow-list is exactly these five keys: a sixth cannot arrive unnoticed.
    expect([...PER_SERVICE_KEYS].sort()).toEqual([
      "DB_CONNECTIONS_PER_INSTANCE",
      "DB_POOL_MAX",
      "MEMEX_INGEST_WORKER",
      "MEMEX_INGEST_WORKER_CONNECTIONS",
      "NODE_OPTIONS",
    ]);

    // A key added to ONE service only — the drift the check exists for — still differs.
    const oneSided = recordedDeploys(env, "", (block) => {
      const marker = "|MEMEX_INGEST_WORKER=0|";
      expect(block.split(marker)).toHaveLength(2);
      return block.replace(marker, `${marker}DRIFT_ONLY_ON_API=1|`);
    });
    expect(envMap(oneSided[0].args).get("DRIFT_ONLY_ON_API")).toBe("1");
    expect(sharedEnv(envMap(oneSided[1].args))).not.toEqual(sharedEnv(envMap(oneSided[0].args)));

    // So does a shared key whose VALUE differs on one service.
    const valueDrift = recordedDeploys(env, "", (block) => {
      const marker = "|OAUTH_ENABLED=1|";
      const at = block.lastIndexOf(marker);
      expect(at).toBeGreaterThan(block.indexOf('gcloud run deploy "${INGEST_SERVICE}"'));
      return `${block.slice(0, at)}|OAUTH_ENABLED=0|${block.slice(at + marker.length)}`;
    });
    expect(envMap(valueDrift[0].args).get("OAUTH_ENABLED")).toBe("1");
    expect(envMap(valueDrift[1].args).get("OAUTH_ENABLED")).toBe("0");
    expect(sharedEnv(envMap(valueDrift[1].args))).not.toEqual(sharedEnv(envMap(valueDrift[0].args)));
  });
});

describe("spec-665 t-4: deploy.sh refuses malformed ingest sizing before touching anything", () => {
  function preflight(vars: string): number | null {
    const start = DEPLOY_SH.indexOf("# ── spec-665 t-4: memex-ingest sizing pre-flight");
    const end = DEPLOY_SH.indexOf("\n", DEPLOY_SH.indexOf('echo "  ✓ ${INGEST_SERVICE}: min'));
    expect(start).toBeGreaterThan(-1);
    const dir = mkdtempSync(join(tmpdir(), "spec665-pre-"));
    try {
      const script = join(dir, "pre.sh");
      writeFileSync(script, `set -euo pipefail\nINGEST_SERVICE=memex-ingest\n${vars}\n${DEPLOY_SH.slice(start, end)}\n`);
      return spawnSync("bash", [script], { encoding: "utf-8" }).status;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const ok = "INGEST_MIN_INSTANCES=1 INGEST_MAX_INSTANCES=3 INGEST_DB_POOL_MAX=4 INGEST_WORKER_CONNECTIONS=2";

  it("accepts dec-2's values", () => {
    tagAc(AC10);
    expect(preflight(ok.split(" ").join("\n"))).toBe(0);
  });

  it.each([
    ["a worker share that leaves no connection for the accept path", "INGEST_WORKER_CONNECTIONS=4"],
    ["a non-integer", "INGEST_MAX_INSTANCES=three"],
    ["min above max", "INGEST_MIN_INSTANCES=4"],
    ["a zero cap", "INGEST_MAX_INSTANCES=0\nINGEST_MIN_INSTANCES=0"],
  ])("refuses %s", (_label, override) => {
    tagAc(AC10);
    expect(preflight(`${ok.split(" ").join("\n")}\n${override}`)).toBe(1);
  });
});

// ── 3. The load-balancer route ────────────────────────────────────────────────

const BS = "https://www.googleapis.com/compute/v1/projects/p/global/backendServices";
const BUCKET = "https://www.googleapis.com/compute/v1/projects/p/global/backendBuckets/memex-app-backend";
const INGEST_URL = `${BS}/memex-ingest-backend`;

/** Shaped like prod's map as std-9 describes it: an apex matcher with priority route rules, a www matcher. */
function routeRuleMap() {
  return {
    kind: "compute#urlMap",
    id: "123",
    selfLink: "https://…/urlMaps/memex-app-lb",
    creationTimestamp: "2026-01-01",
    name: "memex-app-lb",
    fingerprint: "abc=",
    defaultService: BUCKET,
    hostRules: [
      { hosts: ["memex.ai"], pathMatcher: "app" },
      { hosts: ["www.memex.ai"], pathMatcher: "www" },
    ],
    pathMatchers: [
      {
        name: "app",
        defaultService: BUCKET,
        routeRules: [
          { priority: 1, matchRules: [{ fullPathMatch: "/install.sh" }], service: `${BS}/memex-api-backend` },
          { priority: 5, matchRules: [{ prefixMatch: "/api/" }], service: `${BS}/memex-api-backend` },
          { priority: 6, matchRules: [{ prefixMatch: "/mcp" }], service: `${BS}/memex-api-backend` },
        ],
      },
      { name: "www", defaultService: BUCKET },
    ],
  };
}

describe("spec-665 ac-10: the url-map plan moves exactly the ingest paths", () => {
  it("adds one rule above the /api/ rule, and nothing else moves", () => {
    tagAc(AC10);
    const original = routeRuleMap();
    const plan = planIngestRoute(original, { apiBackend: "memex-api-backend", ingestBackendUrl: INGEST_URL });
    expect(plan.changed).toBe(true);
    const app = plan.urlMap.pathMatchers.find((m: { name: string }) => m.name === "app");
    const added = app.routeRules.find((r: { service: string }) => r.service === INGEST_URL);
    expect(added.priority).toBe(4);
    expect(added.matchRules).toEqual([{ fullPathMatch: INGEST_PATHS.full }, { prefixMatch: INGEST_PATHS.prefix }]);
    expect(app.routeRules).toHaveLength(4);

    for (const p of ["/api/test-events", "/api/test-events/", "/api/test-events/batch"]) {
      expect(resolvePath(app, p)).toBe("memex-ingest-backend");
    }
    for (const p of UNCHANGED_PROBES) {
      expect(resolvePath(app, p), p).toBe(resolvePath(original.pathMatchers[0], p));
    }
    expect(resolvePath(app, "/api/test-eventsX")).toBe("memex-api-backend");
    // www is untouched.
    expect(plan.urlMap.pathMatchers[1]).toEqual(original.pathMatchers[1]);
  });

  it("keeps the fingerprint (import fails on a concurrent edit) and drops output-only fields", () => {
    tagAc(AC10);
    const plan = planIngestRoute(routeRuleMap(), { apiBackend: "memex-api-backend", ingestBackendUrl: INGEST_URL });
    expect(plan.urlMap.fingerprint).toBe("abc=");
    for (const k of ["id", "selfLink", "creationTimestamp", "kind"]) expect(plan.urlMap).not.toHaveProperty(k);
  });

  it("adds url-map tests so validate/import prove the route server-side", () => {
    tagAc(AC10);
    const plan = planIngestRoute(routeRuleMap(), { apiBackend: "memex-api-backend", ingestBackendUrl: INGEST_URL });
    expect(plan.urlMap.tests).toEqual([
      { host: "memex.ai", path: "/api/test-events/batch", service: INGEST_URL },
      { host: "memex.ai", path: "/api/health", service: `${BS}/memex-api-backend` },
    ]);
  });

  it("is idempotent: planning the planned map changes nothing", () => {
    tagAc(AC10);
    const once = planIngestRoute(routeRuleMap(), { apiBackend: "memex-api-backend", ingestBackendUrl: INGEST_URL });
    const twice = planIngestRoute(once.urlMap, { apiBackend: "memex-api-backend", ingestBackendUrl: INGEST_URL });
    expect(twice.changed).toBe(false);
    expect(twice.urlMap).toEqual(once.urlMap);
  });

  it("skips a taken priority rather than colliding", () => {
    tagAc(AC10);
    const map = routeRuleMap();
    map.pathMatchers[0].routeRules!.push({ priority: 4, matchRules: [{ prefixMatch: "/x/" }], service: `${BS}/memex-api-backend` });
    const plan = planIngestRoute(map, { apiBackend: "memex-api-backend", ingestBackendUrl: INGEST_URL });
    const added = plan.urlMap.pathMatchers[0].routeRules.find((r: { service: string }) => r.service === INGEST_URL);
    expect(added.priority).toBe(3);
  });

  it("works on a path-rule matcher too", () => {
    tagAc(AC10);
    const map = {
      name: "memex-app-lb",
      hostRules: [{ hosts: ["int.memex.ai"], pathMatcher: "int" }],
      pathMatchers: [
        { name: "int", defaultService: BUCKET, pathRules: [{ paths: ["/api/*", "/mcp"], service: `${BS}/memex-api-backend` }] },
      ],
    };
    const plan = planIngestRoute(map, { apiBackend: "memex-api-backend", ingestBackendUrl: INGEST_URL });
    const m = plan.urlMap.pathMatchers[0];
    expect(resolvePath(m, "/api/test-events/batch")).toBe("memex-ingest-backend");
    expect(resolvePath(m, "/api/test-events")).toBe("memex-ingest-backend");
    expect(resolvePath(m, "/api/health")).toBe("memex-api-backend");
    expect(resolvePath(m, "/mcp")).toBe("memex-api-backend");
  });

  it("refuses when a rule it cannot evaluate sits ahead of the /api/ rule", () => {
    tagAc(AC10);
    const map = routeRuleMap();
    map.pathMatchers[0].routeRules!.push({ priority: 2, matchRules: [{ regexMatch: "^/api/.*" } as never], service: `${BS}/memex-api-backend` });
    expect(() => planIngestRoute(map, { apiBackend: "memex-api-backend", ingestBackendUrl: INGEST_URL })).toThrow(/cannot evaluate/);
  });

  it("refuses when there is no free priority above the /api/ rule", () => {
    tagAc(AC10);
    const map = routeRuleMap();
    const rules = map.pathMatchers[0].routeRules!;
    rules.splice(0, rules.length, { priority: 0, matchRules: [{ fullPathMatch: "/install.sh" }], service: `${BS}/memex-api-backend` }, { priority: 1, matchRules: [{ prefixMatch: "/api/" }], service: `${BS}/memex-api-backend` });
    expect(() => planIngestRoute(map, { apiBackend: "memex-api-backend", ingestBackendUrl: INGEST_URL })).toThrow(/no free priority/);
  });
});

describe("spec-665 t-4: memex-ingest-backend copies memex-api-backend's settings", () => {
  it("reproduces scheme, protocol, logging and headers; omits the default timeout", () => {
    tagAc(AC10);
    const args = backendCreateArgs(
      {
        loadBalancingScheme: "EXTERNAL_MANAGED",
        protocol: "HTTPS",
        timeoutSec: 30,
        logConfig: { enable: true, sampleRate: 1 },
        customResponseHeaders: ["X-Frame-Options: DENY"],
        securityPolicy: "https://…/securityPolicies/memex-armor",
      },
      { name: "memex-ingest-backend" },
    );
    expect(args.slice(0, 2)).toEqual(["memex-ingest-backend", "--global"]);
    expect(args).toContain("--load-balancing-scheme=EXTERNAL_MANAGED");
    expect(args).toContain("--protocol=HTTPS");
    expect(args).toContain("--enable-logging");
    expect(args).toContain("--logging-sample-rate=1");
    expect(args).toContain("--custom-response-header=X-Frame-Options: DENY");
    expect(args.some((a: string) => a.startsWith("--timeout"))).toBe(false);
    expect(securityPolicyName({ securityPolicy: "https://…/securityPolicies/memex-armor" })).toBe("memex-armor");
    expect(securityPolicyName({})).toBe("");
  });
});

// ── 4. Alerting (t-5) ─────────────────────────────────────────────────────────

const ALERT_INPUT = {
  urlMap: "memex-app-lb",
  apiService: "memex-api",
  ingestService: "memex-ingest",
  channels: ["projects/memex-ai-prod/notificationChannels/1"],
  fivexx: 20,
  backlog: 20000,
  shed: 50,
  env: "prod",
};

describe("spec-665 ac-5: alerting on 5xx bursts and ingest backlog", () => {
  it("log metrics read the drain worker's backlog line and the gate's shed line", () => {
    tagAc(AC5);
    const [backlog, shed] = logMetricBodies();
    expect(backlog.name).toBe(METRIC_NAMES.backlog);
    expect(backlog.filter).toContain('jsonPayload.event="ingest_backlog"');
    expect(backlog.valueExtractor).toBe("EXTRACT(jsonPayload.total)");
    expect(backlog.metricDescriptor.valueType).toBe("DISTRIBUTION");
    expect(shed.name).toBe(METRIC_NAMES.shed);
    expect(shed.filter).toContain('jsonPayload.event="emission_shed"');
    expect(Object.keys(shed.labelExtractors)).toEqual(["mode", "cause"]);
  });

  it("the 5xx policy watches the load balancer AND both Cloud Run services over 2 minutes", () => {
    tagAc(AC5);
    const [fivexx] = alertPolicyBodies(ALERT_INPUT);
    expect(fivexx.displayName).toBe(POLICY_NAMES.fivexx);
    const filters = fivexx.conditions.map((c: { conditionThreshold: { filter: string } }) => c.conditionThreshold.filter);
    expect(filters[0]).toContain('resource.labels.url_map_name = "memex-app-lb"');
    expect(filters[0]).toContain("response_code_class = 500");
    expect(filters[1]).toContain('service_name = "memex-api"');
    expect(filters[2]).toContain('service_name = "memex-ingest"');
    for (const c of fivexx.conditions) {
      expect(c.conditionThreshold.thresholdValue).toBe(20);
      expect(c.conditionThreshold.aggregations[0].alignmentPeriod).toBe("120s");
    }
    expect(fivexx.notificationChannels).toEqual(ALERT_INPUT.channels);
  });

  it("the backlog policy fires only after 5 minutes above the threshold", () => {
    tagAc(AC5);
    const backlog = alertPolicyBodies(ALERT_INPUT)[1];
    const t = backlog.conditions[0].conditionThreshold;
    expect(t.filter).toContain(`logging.googleapis.com/user/${METRIC_NAMES.backlog}`);
    expect(t.thresholdValue).toBe(20000);
    expect(t.duration).toBe("300s");
  });

  it("never invents a channel: none supplied is an error", () => {
    tagAc(AC5);
    expect(() => alertPolicyBodies({ ...ALERT_INPUT, channels: [] })).toThrow(/notification channel/);
    expect(() => alertPolicyBodies({ ...ALERT_INPUT, fivexx: Number.NaN })).toThrow(/fivexx/);
  });

  it("is create-once: an existing policy (by display name) is not planned again", () => {
    tagAc(AC5);
    const desired = alertPolicyBodies(ALERT_INPUT);
    expect(policiesToCreate([], desired)).toHaveLength(3);
    expect(policiesToCreate([{ displayName: POLICY_NAMES.fivexx }], desired).map((p: { displayName: string }) => p.displayName)).toEqual([
      POLICY_NAMES.backlog,
      POLICY_NAMES.shed,
    ]);
  });
});
