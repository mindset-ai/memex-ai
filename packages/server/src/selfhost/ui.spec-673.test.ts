// spec-673 ac-14: the server serves the UI bundle when MEMEX_UI_DIR is set, and the API
// keeps every server path.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { isServerPath, serveUi, withUi } from "./ui.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-673/acs/ac-${n}`;

let dir: string;
const req = (path: string, method = "GET") => new Request(`http://memex.local${path}`, { method });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "memex-ui-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><div id=root></div>");
  writeFileSync(join(dir, "assets", "index-abc123.js"), "console.log(1)");
  writeFileSync(join(dir, "favicon.svg"), "<svg/>");
  writeFileSync(join(tmpdir(), "memex-ui-secret.txt"), "secret");
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(join(tmpdir(), "memex-ui-secret.txt"), { force: true });
});

describe("serveUi", () => {
  it("serves hashed assets as immutable files with the right content type", async () => {
    tagAc(AC(14));
    const res = await serveUi(req("/assets/index-abc123.js"), dir);
    expect(res?.status).toBe(200);
    expect(res?.headers.get("content-type")).toMatch(/javascript/);
    expect(res?.headers.get("cache-control")).toMatch(/immutable/);
    expect(await res?.text()).toBe("console.log(1)");
  });

  it("serves other top-level files", async () => {
    tagAc(AC(14));
    const res = await serveUi(req("/favicon.svg"), dir);
    expect(res?.status).toBe(200);
    expect(res?.headers.get("content-type")).toBe("image/svg+xml");
  });

  it("falls back to index.html (no-cache) for client-side routes", async () => {
    tagAc(AC(14));
    for (const path of ["/", "/login", "/acme/handbook/specs/spec-1", "/settings/profile"]) {
      const res = await serveUi(req(path), dir);
      expect(res?.status, path).toBe(200);
      expect(res?.headers.get("content-type")).toMatch(/text\/html/);
      expect(res?.headers.get("cache-control")).toMatch(/no-cache/);
      expect(await res?.text()).toContain('id=root');
    }
  });

  it("HEAD returns headers without a body", async () => {
    tagAc(AC(14));
    const res = await serveUi(req("/login", "HEAD"), dir);
    expect(res?.status).toBe(200);
    expect(await res?.text()).toBe("");
  });

  it("404s a missing file with an extension rather than returning HTML", async () => {
    tagAc(AC(14));
    const res = await serveUi(req("/assets/gone-999.js"), dir);
    expect(res?.status).toBe(404);
  });

  it("never reads outside the bundle directory", async () => {
    tagAc(AC(14));
    const res = await serveUi(req("/%2e%2e/memex-ui-secret.txt"), dir);
    expect(res?.status).toBe(404);
    expect(await res?.text()).not.toContain("secret");
  });

  it("leaves server paths and non-GET methods to the API", async () => {
    tagAc(AC(14));
    for (const path of ["/api/health", "/api", "/mcp", "/.well-known/oauth-authorization-server", "/install.sh", "/install.ps1"]) {
      expect(isServerPath(path), path).toBe(true);
      expect(await serveUi(req(path), dir), path).toBeNull();
    }
    expect(isServerPath("/apiary")).toBe(false);
    expect(await serveUi(req("/login", "POST"), dir)).toBeNull();
  });
});

describe("withUi", () => {
  it("routes UI requests to the bundle and everything else to the app", async () => {
    tagAc(AC(14));
    const app = async (r: Request) => new Response(`api:${new URL(r.url).pathname}`);
    const fetch = withUi(app, dir);
    expect(await (await fetch(req("/api/health"))).text()).toBe("api:/api/health");
    expect(await (await fetch(req("/mcp", "POST"))).text()).toBe("api:/mcp");
    expect(await (await fetch(req("/login"))).text()).toContain("id=root");
  });
});
