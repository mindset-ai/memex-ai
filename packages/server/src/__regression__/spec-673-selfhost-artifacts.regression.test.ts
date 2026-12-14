// spec-673: guards on the self-hosted Community edition's shipped artifacts. Lives in the
// server suite (run in CI with the emission key) so these checks emit on every PR.
//   ac-8   the image workflow publishes only on v* tags / manual dispatch, multi-arch, GHCR
//   ac-15  docker-compose.selfhost.yml wiring (and the dev compose file left alone)
//   ac-7   the guide's licensing note, Fair Source wording and dash hygiene

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-673/acs/ac-${n}`;
const ROOT = join(__dirname, "../../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

type Workflow = {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  env: Record<string, string>;
  jobs: Record<
    string,
    { environment?: string; steps: Array<{ uses?: string; with?: Record<string, unknown> }> }
  >;
};

describe("selfhost-image workflow (ac-8)", () => {
  const wf = load(read(".github/workflows/selfhost-image.yml")) as Workflow;

  it("triggers only on v* tag pushes and manual dispatch", () => {
    tagAc(AC(8));
    tagAc(AC(3));
    expect(Object.keys(wf.on).sort()).toEqual(["push", "workflow_dispatch"]);
    const push = wf.on.push as Record<string, unknown>;
    expect(Object.keys(push)).toEqual(["tags"]);
    expect(push.tags).toEqual(["v*"]);
    expect(wf.on).not.toHaveProperty("pull_request");
    expect(wf.on).not.toHaveProperty("pull_request_target");
  });

  it("only writes packages, and pushes a linux/amd64 + linux/arm64 image to ghcr.io/mindset-ai/memex", () => {
    tagAc(AC(8));
    tagAc(AC(3));
    expect(wf.permissions).toEqual({ contents: "read", packages: "write" });
    expect(wf.env.IMAGE).toBe("ghcr.io/mindset-ai/memex");
    const steps = Object.values(wf.jobs).flatMap((j) => j.steps);
    const build = steps.find((s) => s.uses?.startsWith("docker/build-push-action"));
    expect(build?.with?.file).toBe("Dockerfile.selfhost");
    expect(build?.with?.platforms).toBe("linux/amd64,linux/arm64");
    expect(build?.with?.push).toBe(true);
    const login = steps.find((s) => s.uses?.startsWith("docker/login-action"));
    expect(login?.with?.registry).toBe("ghcr.io");
  });

  it("publishes only through the release environment, with no free-text image tag on dispatch", () => {
    tagAc(AC(8));
    expect(wf.jobs.publish.environment).toBe("release");
    expect(wf.on.workflow_dispatch ?? {}).not.toHaveProperty("inputs");
    const steps = Object.values(wf.jobs).flatMap((j) => j.steps);
    const meta = steps.find((s) => s.uses?.startsWith("docker/metadata-action"));
    expect(String(meta?.with?.tags)).not.toContain("inputs.");
    expect(String(meta?.with?.labels)).toContain("org.opencontainers.image.licenses=LicenseRef-FSL-1.1-ALv2");
  });
});

type Compose = {
  services: Record<
    string,
    {
      image?: string;
      command?: unknown;
      depends_on?: Record<string, { condition: string }>;
      environment?: Record<string, string>;
    }
  >;
};

describe("docker-compose.selfhost.yml (ac-15)", () => {
  const compose = load(read("docker-compose.selfhost.yml")) as Compose;

  it("defines db (pgvector), migrate, memex and maintenance", () => {
    tagAc(AC(15));
    tagAc(AC(1));
    expect(Object.keys(compose.services).sort()).toEqual(["db", "maintenance", "memex", "migrate"]);
    expect(compose.services.db.image).toMatch(/^pgvector\/pgvector:pg1[6-9]/);
    expect(JSON.stringify(compose.services.migrate.command)).toContain("selfhost-migrate.mjs");
    expect(JSON.stringify(compose.services.maintenance.command)).toContain("maintain-test-events-partitions.mjs");
  });

  it("starts memex only after migrate succeeds, as memex_app, self-hosted, local storage, no analytics", () => {
    tagAc(AC(15));
    tagAc(AC(1));
    const memex = compose.services.memex;
    expect(memex.depends_on?.migrate?.condition).toBe("service_completed_successfully");
    const env = memex.environment ?? {};
    expect(env.DATABASE_URL).toMatch(/^postgresql:\/\/memex_app:/);
    expect(env.MEMEX_SELF_HOSTED).toBe("1");
    expect(env.MEMEX_RLS_GUARD_THROW).toBe("1");
    expect(env.STORAGE_PROVIDER).toBe("local");
    expect(env.MEMEX_UI_DIR).toBe("/app/ui");
    for (const key of ["MIXPANEL_TOKEN", "OTEL_EXPORTER_OTLP_ENDPOINT", "STRIPE_SECRET_KEY", "GOOGLE_ADS_CLIENT_ID", "LINKEDIN_ACCESS_TOKEN"]) {
      expect(env, key).not.toHaveProperty(key);
    }
    // Mindset agents default off: the four values only ever come from the operator's env.
    for (const key of ["MINDSET_HOST", "MINDSET_ORG", "MINDSET_ENV", "MINDSET_ORG_API_KEY"]) {
      expect(env[key], key).toBe(`\${${key}:-}`);
    }
  });

  it("leaves the developer docker-compose.yml as the database-only dev stack", () => {
    tagAc(AC(15));
    const dev = load(read("docker-compose.yml")) as Compose;
    expect(Object.keys(dev.services)).toEqual(["postgres"]);
  });
});

describe("docs/self-hosting.md (ac-7)", () => {
  const guide = read("docs/self-hosting.md");

  it("carries the licensing note", () => {
    tagAc(AC(7));
    tagAc(AC(4));
    expect(guide).toContain("FSL-1.1-ALv2");
    expect(guide).toContain("LICENSE_EE.md");
    expect(guide).toContain("$6,000");
    expect(guide).toContain("support@memex.ai");
    expect(guide).toMatch(/Fair Source/);
  });

  it("never calls Memex open source, and has no em or en dashes", () => {
    tagAc(AC(7));
    // "open source" is allowed only for the Apache 2.0 conversion of each release.
    // Split on sentence ends (". " / newline), so the "2.0" in "Apache 2.0" stays whole.
    const sentences = guide.split(/(?<=\.)\s+|\n/);
    const openSource = sentences.filter((s) => /open source/i.test(s));
    for (const sentence of openSource) {
      expect(sentence, sentence).toMatch(/Apache 2\.0/);
    }
    expect(guide).not.toMatch(/[–—]/);
  });

  it("says plainly that in-app agents need a Mindset org", () => {
    tagAc(AC(4));
    expect(guide).toMatch(/Mindset org/);
  });
});

describe("whitepapers describe self-hosted outbound calls honestly (ac-5)", () => {
  it("drop the 'no outbound dependencies' claims and name the configurable outbound calls", () => {
    tagAc(AC(5));
    for (const file of ["docs/whitepaper_v2.md", "docs/whitepaper_v3.md"]) {
      const text = read(file);
      expect(text, file).not.toMatch(/No outbound dependencies/i);
      expect(text, file).not.toMatch(/no outbound calls except the LLM provider/i);
      expect(text, file).not.toMatch(/One Docker container/);
      // The in-app agents' dependency on Mindset is stated, not hidden.
      expect(text, file).toMatch(/Mindset org/);
    }
  });
});
