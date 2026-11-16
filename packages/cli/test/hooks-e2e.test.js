import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  existsSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// spec-371 t-5/t-6 — end-to-end of the planted hook SCRIPTS: real `node` runs of
// the two hooks, stdin in, behaviour out, against a throwaway HOME so nothing
// touches the real ~/.memex.
const NS = "mindset-prod/memex-building-itself/specs/spec-371/acs";
const AC_7 = `${NS}/ac-7`; // non-blocking, advisory only
const AC_9 = `${NS}/ac-9`; // claim_spec + phase-advance write the local marker
const AC_10 = `${NS}/ac-10`; // edit hook: outbound only when claimed; else no call
const AC_12 = `${NS}/ac-12`; // unclaim clears the marker
const AC_15 = `${NS}/ac-15`; // a single Claude Code plugin; no Cursor/Copilot adapter
const AC_16 = `${NS}/ac-16`; // no first-edit nudge; unchecked-out thread is silent
void AC_7; // (ac-7 now covered server-side by the gate test)

const HOOKS = resolve(dirname(fileURLToPath(import.meta.url)), "../plugin/hooks");
const PLUGIN = resolve(dirname(fileURLToPath(import.meta.url)), "../plugin");

function run(script, payload, home) {
  return execFileSync("node", [join(HOOKS, script)], {
    input: JSON.stringify(payload),
    env: { ...process.env, HOME: home },
    encoding: "utf8",
  });
}
function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), "memex-e2e-"));
  try {
    return fn(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
const markerOf = (home, sid) =>
  JSON.parse(readFileSync(join(home, ".memex", "checkouts", `${sid}.json`), "utf8"));
const markerExists = (home, sid) =>
  existsSync(join(home, ".memex", "checkouts", `${sid}.json`));

// spec-511: the edit phone-home reports the plugin's own version, read from the
// installed manifest, so the server can count users still on a plugin that predates
// the checkout signal. Run the REAL hook against a local endpoint and read the body
// it sends. Async spawn, not execFileSync: a blocked event loop could not answer
// the hook's request.
describe("spec-511: the edit phone-home carries the plugin version", () => {
  it("sends plugin_version equal to the installed plugin manifest's version", async () => {
    const manifest = JSON.parse(readFileSync(join(PLUGIN, ".claude-plugin", "plugin.json"), "utf8"));
    const received = [];
    const server = createServer((req, res) => {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => {
        received.push({ url: req.url, body: JSON.parse(data) });
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end('{"recorded":true}');
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();
    const home = mkdtempSync(join(tmpdir(), "memex-e2e-"));
    try {
      run("marker-write.mjs", {
        session_id: "v",
        tool_name: "mcp__memex__claim_spec",
        tool_input: { ref: "ns/m/specs/spec-511" },
      }, home);
      await new Promise((resolveRun, rejectRun) => {
        const child = spawn("node", [join(HOOKS, "edit-phonehome.mjs")], {
          env: {
            ...process.env,
            HOME: home,
            MEMEX_CHECKOUT_API_BASE: `http://127.0.0.1:${port}`,
            MEMEX_CHECKOUT_HOOK_KEY: "mxh_test",
          },
        });
        child.on("error", rejectRun);
        child.on("exit", () => resolveRun());
        child.stdin.end(
          JSON.stringify({ session_id: "v", tool_name: "Edit", tool_input: { file_path: "/x/y.ts" }, cwd: home }),
        );
      });
      expect(received).toHaveLength(1);
      expect(received[0].url).toBe("/api/spec-checkout");
      expect(received[0].body.plugin_version).toBe(manifest.version);
      expect(received[0].body.ref).toBe("ns/m/specs/spec-511");
    } finally {
      server.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("spec-371 hooks e2e (ac-7, ac-9, ac-10, ac-12, ac-15)", () => {
  it("marker-write: claim_spec + any successful spec mutation arm the marker; a collision-fail does not (ac-9)", () => {
    tagAc(AC_9);
    withHome((home) => {
      run("marker-write.mjs", {
        session_id: "claim",
        tool_name: "mcp__memex__claim_spec",
        tool_input: { ref: "ns/m/specs/spec-371" },
      }, home);
      expect(markerOf(home, "claim")).toMatchObject({ memex: "ns/m", spec: "spec-371" });

      // ANY successful spec mutation arms the thread — incl. a sub-entity edit
      // (resolves to its parent spec) and any update_doc (not just build-ward).
      run("marker-write.mjs", {
        session_id: "edit",
        tool_name: "mcp__memex__update_section",
        tool_input: { ref: "ns/m/specs/spec-9/sections/s-2" },
      }, home);
      expect(markerOf(home, "edit")).toMatchObject({ spec: "spec-9" });

      // A FAILED mutation (the gate's collision takeover) must NOT arm the thread.
      run("marker-write.mjs", {
        session_id: "blocked",
        tool_name: "mcp__memex__update_section",
        tool_input: { ref: "ns/m/specs/spec-9/sections/s-2" },
        tool_response: { isError: true },
      }, home);
      expect(markerExists(home, "blocked")).toBe(false);
    });
  });

  it("marker-write: unclaim_spec clears the marker (ac-12)", () => {
    tagAc(AC_12);
    withHome((home) => {
      run("marker-write.mjs", {
        session_id: "s",
        tool_name: "mcp__memex__claim_spec",
        tool_input: { ref: "ns/m/specs/spec-371" },
      }, home);
      expect(markerExists(home, "s")).toBe(true);
      run("marker-write.mjs", {
        session_id: "s",
        tool_name: "mcp__memex__unclaim_spec",
        tool_input: { ref: "ns/m/specs/spec-371" },
      }, home);
      expect(markerExists(home, "s")).toBe(false);
    });
  });

  it("marker-write: arms the thread when the MCP tool is plugin-namespaced — the real install shape (ac-9)", () => {
    tagAc(AC_9);
    withHome((home) => {
      // When the Memex server ships inside the plugin, Claude Code names the tool
      // `mcp__plugin_memex-checkout_memex__claim_spec` — the exact name a real
      // install fires the hook with. The marker must still be written.
      run("marker-write.mjs", {
        session_id: "plug",
        tool_name: "mcp__plugin_memex-checkout_memex__claim_spec",
        tool_input: { ref: "ns/m/specs/spec-371" },
      }, home);
      expect(markerOf(home, "plug")).toMatchObject({ memex: "ns/m", spec: "spec-371" });
    });
  });

  it("edit hook: no checkout → SILENT — no steer, no network, nothing leaves (ac-10, ac-16)", () => {
    tagAc(AC_10);
    tagAc(AC_16);
    withHome((home) => {
      // An unchecked-out thread editing files emits NOTHING — the steer is gated off
      // by the same checkout marker, so there's no nudge and no network.
      const out = run("edit-phonehome.mjs", {
        session_id: "u",
        tool_name: "Edit",
        tool_input: { file_path: "/x/y.ts" },
      }, home);
      expect(out.trim()).toBe("");
      // and it never blocks/denies the edit.
      expect(out).not.toMatch(/"decision"\s*:\s*"block"/);
      expect(out).not.toMatch(/"permissionDecision"\s*:\s*"deny"/);
    });
  });

  it("edit hook: a CHECKED-OUT edit emits the task-sync STEER (additionalContext), non-blocking, even with no key (the steer is local, key-independent) (ac-10)", () => {
    tagAc(AC_10);
    withHome((home) => {
      run("marker-write.mjs", {
        session_id: "c",
        tool_name: "mcp__memex__claim_spec",
        tool_input: { ref: "ns/m/specs/spec-371" },
      }, home);
      // No ~/.memex/checkout.json + no env key → the phone-home (network) is skipped,
      // but the STEER is emitted locally on stdout — it does not depend on the key.
      const out = run("edit-phonehome.mjs", {
        session_id: "c",
        tool_name: "Edit",
        tool_input: { file_path: "/x/y.ts" },
        cwd: home,
      }, home);
      const parsed = JSON.parse(out);
      expect(parsed.hookSpecificOutput.hookEventName).toBe("PostToolUse");
      const ctx = parsed.hookSpecificOutput.additionalContext;
      expect(ctx).toContain("spec-371");
      expect(ctx).toContain("update_task");
      expect(ctx).toContain("create_task");
      expect(ctx).toMatch(/no update is needed/i); // never forces a premature update
      // non-blocking: it never denies/blocks the edit.
      expect(out).not.toMatch(/"decision"\s*:\s*"block"/);
      expect(out).not.toMatch(/"permissionDecision"\s*:\s*"deny"/);
    });
  });

  it("the plugin is a single Claude Code bundle — no Cursor/Windsurf/Copilot adapter (ac-15)", () => {
    tagAc(AC_15);
    const hooks = JSON.parse(readFileSync(join(PLUGIN, "hooks", "hooks.json"), "utf8"));
    // Claude Code shape: PostToolUse matchers, no PreToolUse block path (non-blocking).
    expect(Array.isArray(hooks.hooks.PostToolUse)).toBe(true);
    expect(hooks.hooks.PreToolUse).toBeUndefined();
    // No per-vendor adapter files for other agents in v1.
    const names = readdirSync(PLUGIN).join(" ").toLowerCase();
    expect(names).not.toMatch(/cursor|windsurf|copilot/);
  });
});

// spec-430 dec-4 — the SessionStart self-heal guide.
const AC_9_430 = "mindset-prod/memex-building-itself/specs/spec-430/acs/ac-9";
// spec-300 dec-26 — the SessionStart skills attunement.
const AC_69 = "mindset-prod/memex-building-itself/specs/spec-300/acs/ac-69";

function runSessionStart(home) {
  // Controlled env: clear the CI override so the file-state path is what's exercised.
  const env = { ...process.env, HOME: home };
  delete env.MEMEX_CHECKOUT_HOOK_KEY;
  delete env.MEMEX_CHECKOUT_API_BASE;
  return execFileSync("node", [join(HOOKS, "session-start-guide.mjs")], {
    input: JSON.stringify({ session_id: "s", hook_event_name: "SessionStart" }),
    env,
    encoding: "utf8",
  });
}

describe("spec-430 SessionStart self-heal guide (ac-9)", () => {
  it("no checkout key → emits an additionalContext steer offering to finish setup", () => {
    tagAc(AC_9_430);
    withHome((home) => {
      const out = runSessionStart(home); // empty HOME, no ~/.memex/checkout.json
      const parsed = JSON.parse(out);
      expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
      // spec-626 dec-1: the plugin brings the MCP, so the offer is the key-only
      // `checkout-setup`, never `install` (which would plant a second Memex MCP).
      expect(parsed.hookSpecificOutput.additionalContext).toMatch(/memex-ai checkout-setup/);
      expect(parsed.hookSpecificOutput.additionalContext).not.toMatch(/memex-ai install/);
      // non-blocking: never denies/blocks.
      expect(out).not.toMatch(/"decision"\s*:\s*"block"/);
      expect(out).not.toMatch(/"permissionDecision"\s*:\s*"deny"/);
    });
  });

  it("a stored hook_key → the self-heal setup steer is silent (no setup offer)", () => {
    tagAc(AC_9_430);
    withHome((home) => {
      mkdirSync(join(home, ".memex"), { recursive: true });
      writeFileSync(
        join(home, ".memex", "checkout.json"),
        JSON.stringify({ api_base: "https://memex.ai", hook_key: "mxh_present" }),
      );
      const out = runSessionStart(home);
      // spec-300 dec-26 changed this from fully-silent to "self-heal silent": the
      // install offer is gone once set up, but the skills attunement still rides.
      expect(out).not.toMatch(/memex-ai (install|checkout-setup)/);
    });
  });
});

describe("spec-300 SessionStart skills attunement (ac-69)", () => {
  it("emits the cross-Memex skills guidance every session — set up OR not", () => {
    tagAc(AC_69);
    // Not set up: skills guidance rides alongside the setup steer.
    withHome((home) => {
      const parsed = JSON.parse(runSessionStart(home));
      const ctx = parsed.hookSpecificOutput.additionalContext;
      expect(ctx).toMatch(/all_memexes:true/);
      expect(ctx).toMatch(/list_skills/);
      expect(ctx).toMatch(/get_skill/);
      expect(ctx).toMatch(/memex-ai checkout-setup/); // both concerns present when not set up
    });
    // Set up: skills guidance still present, self-heal steer gone.
    withHome((home) => {
      mkdirSync(join(home, ".memex"), { recursive: true });
      writeFileSync(
        join(home, ".memex", "checkout.json"),
        JSON.stringify({ hook_key: "mxh_present" }),
      );
      const parsed = JSON.parse(runSessionStart(home));
      const ctx = parsed.hookSpecificOutput.additionalContext;
      expect(ctx).toMatch(/all_memexes:true/);
      expect(ctx).toMatch(/list_skills/);
      expect(ctx).not.toMatch(/memex-ai checkout-setup/);
    });
  });
});
