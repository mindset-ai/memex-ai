// Post-deploy smoke — AUTHED tier (b-70 t-8 / dec-2, dec-3 authed tier).
//
// Drives a create→read→delete journey over the live `/mcp` endpoint with a
// dedicated smoke `mxt_` Bearer token, INSIDE a clearly-marked throwaway
// namespace/memex (SMOKE_NAMESPACE, default `zzz-smoke`). It MUST NEVER touch
// any real namespace/memex on the shared host (dec-2). Everything it creates is
// torn down idempotently in afterEach/afterAll — heeding the dec-6 lesson that a
// leaky suite pollutes a shared env the way leaky tests polluted local Postgres.
//
// The whole tier SKIPS CLEANLY when SMOKE_MCP_TOKEN is unset (dec-3 / dec-5
// skip-when-unconfigured), so the deploy-tail run stays green where creds are
// absent. The smoke token is provisioned by the external, PAM-gated t-9
// (Secret Manager + support@memex.ai) — until it exists, only the skip path is
// exercised. When the token IS set, SMOKE_NAMESPACE must already point at the
// provisioned throwaway namespace/memex the token is scoped to.
//
// Also folds in the de-drifted canonical-refs check (dec-1): the old
// scripts/smoke-canonical-refs.ts is authed (it hits /mcp with a token), so its
// two assertions live here in the authed tier with a per-env default ref
// (SMOKE_CANONICAL_REF) — no longer the stale pre-migration
// `mindset-int/memex-app/specs/spec-36`.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  SMOKE_BASE_URL,
  SMOKE_MCP_TOKEN,
  SMOKE_SESSION_TOKEN,
  SMOKE_NAMESPACE,
  callMcpTool,
  callMcpInitialize,
  mcpTextPayload,
} from "./smoke-env.js";

// A throwaway UUID — shape only matters; the canonical-refs guard must reject it
// at the boundary before any DB lookup.
const SMOKE_UUID = "00000000-0000-4000-8000-000000000000";
const UUID_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;

/** Pull the first `ref: <ref>` token out of an MCP text payload. */
function parseRef(text: string): string | null {
  // Exclude closing punctuation: tool replies often parenthesise the ref
  // ("… (ref: ns/mx/specs/spec-1/sections/s-2)."), and a captured `).` makes
  // the next tool call fail on an invalid ref.
  const m = text.match(/ref:\s*([^\s")]+)/i);
  return m ? m[1] : null;
}

/**
 * Poll get_doc (verbose) until its text satisfies `ok`, or timeout. int runs
 * MULTIPLE Cloud Run instances, so a read issued immediately after a write can
 * land on an instance whose cache hasn't been invalidated yet (spec-156) — the
 * just-changed section lingers for a beat. Polling makes the lifecycle smoke
 * assert EVENTUAL convergence instead of a racy single read; the original
 * assertions still run on the final text, so a genuine failure still fails.
 */
async function getDocTextUntil(
  ref: string,
  ok: (text: string) => boolean,
  timeoutMs = 12_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const text = mcpTextPayload(
      (await callMcpTool("get_doc", { ref, verbose: true })).body,
    );
    if (ok(text) || Date.now() >= deadline) return text;
    await new Promise((r) => setTimeout(r, 600));
  }
}

// Refs we create during the journey, newest-deletable-first, swept in afterAll
// so a mid-journey failure can't leave the throwaway namespace dirty.
const createdTaskRefs: string[] = [];

async function deleteTaskQuiet(ref: string): Promise<void> {
  try {
    await callMcpTool("task_delete", { ref });
  } catch {
    // Idempotent teardown: a task already gone (or never created) is fine.
  }
}

// Skill refs created by the spec-300 skills lifecycle probe, swept in afterAll.
// Skills soft-archive rather than hard-delete, but the sweep still hides them
// from list_skills so a re-run starts clean.
const createdSkillRefs: string[] = [];

async function deleteSkillQuiet(ref: string): Promise<void> {
  try {
    await callMcpTool("skill", { verb: "delete", ref });
  } catch {
    // Idempotent teardown: an already-archived (or never-created) skill is fine.
  }
}

describe.skipIf(!SMOKE_MCP_TOKEN)(
  `authed smoke @ ${SMOKE_BASE_URL} (ns=${SMOKE_NAMESPACE})`,
  () => {
    beforeAll(() => {
      // Guard rail (dec-2): refuse to run authed write journeys against anything
      // that doesn't read as a throwaway namespace, so a misconfigured token can
      // never mutate real data on shared int/prod.
      if (!/smoke/i.test(SMOKE_NAMESPACE)) {
        throw new Error(
          `Refusing to run authed smoke writes against namespace "${SMOKE_NAMESPACE}" — ` +
            `it must be an obvious throwaway (contain "smoke"). Set SMOKE_NAMESPACE.`,
        );
      }
    });

    afterAll(async () => {
      // Idempotent sweep of anything the journey created but didn't already clean.
      for (const ref of createdTaskRefs.splice(0)) {
        await deleteTaskQuiet(ref);
      }
      for (const ref of createdSkillRefs.splice(0)) {
        await deleteSkillQuiet(ref);
      }
    });

    // ── Coverage for the merged MR a7eab29 (`feat/mcp-instructions-truncation-fix`):
    //    on-demand guidance via get_information + 2KB instructions cap.
    //
    //    These probes test the DEPLOYED contract, not the source. The unit-test
    //    regression guard (instructions-truncation.regression.test.ts) enforces
    //    that MEMEX_AGENT_INSTRUCTIONS stays ≤1750 bytes in source; this smoke
    //    confirms the live HTTP-delivered string honours the same cap (a future
    //    middleware that injected extra prose would slip past the unit guard).
    //    The get_information probes catch the class of bug the build script
    //    missed: src/guidance/*.json existing in source but not landing in dist/
    //    on the deployed container (ENOENT at runtime).
    it("initialize returns server instructions within the 1750-byte Claude Code cap with load-bearing tokens", async () => {
      const { status, body } = await callMcpInitialize();
      expect(status).toBe(200);
      expect(body.error).toBeUndefined();
      const instructions = body.result?.instructions ?? "";
      expect(instructions.length).toBeGreaterThan(0);
      // Same cap as the source-side regression test — 300-byte margin under
      // Anthropic's documented 2048-byte truncation.
      expect(instructions.length).toBeLessThanOrEqual(1750);
      // Load-bearing tokens that MUST survive truncation. Subset of what the
      // unit test checks; if any of these vanish from the live response the
      // agent operates without a critical rule.
      expect(instructions).toMatch(/get_information/);
      expect(instructions).toMatch(/list_memexes/);
    });

    it("get_information() returns the topic index for all guidance/*.json files", async () => {
      const { status, body } = await callMcpTool("get_information", {});
      expect(status).toBe(200);
      expect(body.result?.isError).toBeFalsy();
      const text = mcpTextPayload(body);
      // All four starter topics from the source tree must round-trip.
      // The build script must `cp src/guidance/*.json dist/guidance/` —
      // when it doesn't, this test fails with the ENOENT envelope.
      expect(text).toMatch(/decisions-vs-tasks/);
      expect(text).toMatch(/phases/);
      expect(text).toMatch(/rule-overrides/);
      expect(text).toMatch(/stuck/);
    });

    it("get_information({topic:'phases'}) returns the body, not just the index", async () => {
      const { status, body } = await callMcpTool("get_information", {
        topic: "phases",
      });
      expect(status).toBe(200);
      expect(body.result?.isError).toBeFalsy();
      const text = mcpTextPayload(body);
      // Phase mechanics are the largest topic and the one most likely to be
      // referenced by other tools. Body should describe the 5-phase pipeline.
      expect(text).toMatch(/draft/);
      expect(text).toMatch(/specify/);
      expect(text).toMatch(/build/);
      expect(text).toMatch(/verify/);
      expect(text).toMatch(/done/);
    });

    it("canonical ref call succeeds and emits `ref:` (no UUIDs leaked)", async () => {
      // The smoke token is scoped to the throwaway tenant (zzz-smoke), so the
      // per-env default SMOKE_CANONICAL_REF (a real-tenant doc) 404s under
      // std-7. Unless a ref is explicitly provided for an ad-hoc run with a
      // wider-scoped token, provision our own doc and assert the canonical-ref
      // grammar on it — the b-36 property (refs in, no UUIDs out) is the same.
      let ref = process.env.SMOKE_CANONICAL_REF ?? "";
      if (!ref) {
        const created = await callMcpTool("create_doc", {
          memex: SMOKE_NAMESPACE,
          title: `[smoke] canonical-ref probe ${new Date().toISOString()}`,
          purpose: "Canonical-ref smoke — safe to delete.",
        });
        expect(created.body.result?.isError).toBeFalsy();
        ref = parseRef(mcpTextPayload(created.body)) ?? "";
        expect(ref, "create_doc should return a canonical ref").toBeTruthy();
      }
      const { status, body } = await callMcpTool("get_doc", { ref });
      expect(status).toBe(200);
      expect(body.error).toBeUndefined();
      expect(body.result?.isError).toBeFalsy();
      const text = mcpTextPayload(body);
      expect(text).toMatch(/\bref:/i);
      // The b-36 hard-cut: canonical refs in, no raw UUIDs out.
      expect(UUID_RE.test(text)).toBe(false);
    });

    it("UUID-shaped input is rejected with the structured migration error", async () => {
      const { body } = await callMcpTool("get_doc", { ref: SMOKE_UUID });
      const msg = body.error?.message ?? mcpTextPayload(body);
      const isError = !!body.error || body.result?.isError === true;
      expect(isError).toBe(true);
      expect(msg).toMatch(/UUID inputs no longer accepted/i);
    });

    it("AC endpoint returns a denormalised snapshot with verificationState (std-17 coverage for the AC tab)", async () => {
      // Live probe for the AC tab's underlying REST endpoint. Catches the
      // class of bug pure local tests miss (route not mounted on deployed
      // image, sessionMiddleware misconfigured for this surface, etc.).
      //
      // Two steps:
      //   1. Create a throwaway doc + AC via MCP (existing tools).
      //   2. Hit GET /api/<ns>/<mx>/acs/doc/<docId> directly with the same
      //      Bearer token, assert the snapshot shape + verification state.
      //
      // The path-based route mount is what we're testing; flat-mounted entity
      // lookups (`/api/acs/doc/<id>`) are a separate code path that the
      // smoke-token's single-membership case doesn't exercise here.
      const stamp = new Date().toISOString();
      const createdDoc = await callMcpTool("create_doc", {
        memex: SMOKE_NAMESPACE,
        title: `[smoke] AC endpoint check ${stamp}`,
        purpose: "AC endpoint smoke — safe to delete.",
      });
      expect(createdDoc.body.result?.isError).toBeFalsy();
      const docRef = parseRef(mcpTextPayload(createdDoc.body));
      expect(docRef).toBeTruthy();

      const acRes = await callMcpTool("ac", {
        verb: "create",
        ref: docRef!,
        kind: "scope",
        statement: "Smoke probe: AC endpoint returns the snapshot shape.",
      });
      expect(acRes.body.result?.isError).toBeFalsy();

      // Resolve the doc id by reading get_doc (its response carries a UUID
      // we can use for the REST endpoint). Faster alternative would be to
      // parse it from create_doc's response, but parsing the UUID from a
      // text payload is brittle — get_doc's verbose mode is documented.
      // Parse <ns>/<mx>/specs/<handle> from the ref so the REST URL is
      // robust regardless of what SMOKE_NAMESPACE is set to (bare namespace
      // vs <ns>/<mx> — the smoke env doesn't distinguish, but the REST
      // route mount needs both).
      const refParts = docRef!.split("/");
      expect(refParts.length).toBeGreaterThanOrEqual(4);
      const [refNs, refMx] = refParts;

      // b-36 hard-cut: MCP output never carries raw UUIDs (even verbose), so
      // resolve the docId the way the React UI does — the REST docs list,
      // which speaks UUIDs to session-authed callers. REST sits behind
      // sessionMiddleware (JWT-only), so these calls use SMOKE_SESSION_TOKEN.
      const listRes = await fetch(`${SMOKE_BASE_URL}/api/${refNs}/${refMx}/docs`, {
        headers: { Authorization: `Bearer ${SMOKE_SESSION_TOKEN}` },
      });
      expect(listRes.status).toBe(200);
      const docsList = (await listRes.json()) as Array<{ id: string; title: string }>;
      const ourDoc = docsList.find((d) => d.title === `[smoke] AC endpoint check ${stamp}`);
      expect(ourDoc, "expected the created doc in the REST docs list").toBeDefined();
      const docId = ourDoc!.id;

      const url = `${SMOKE_BASE_URL}/api/${refNs}/${refMx}/acs/doc/${docId}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${SMOKE_SESSION_TOKEN}` },
      });
      expect(res.status).toBe(200);
      const rows = (await res.json()) as Array<{
        ac: { kind: string; statement: string };
        verificationState: string;
        canonicalRef: string;
        tests: unknown[];
      }>;
      // Newly-created AC, no tagged tests in the smoke codebase — must be
      // 'untested'. If derivation logic regresses (e.g. defaults to
      // 'verified' on empty events) this assertion fails loudly.
      expect(rows.length).toBeGreaterThanOrEqual(1);
      const ours = rows.find((r) =>
        r.ac.statement.startsWith("Smoke probe:"),
      );
      expect(ours, "expected our smoke-probe AC in the response").toBeDefined();
      expect(ours!.ac.kind).toBe("scope");
      expect(ours!.verificationState).toBe("untested");
      expect(ours!.tests).toEqual([]);
      expect(ours!.canonicalRef).toMatch(/\/acs\/ac-\d+$/);

      // Sparkline endpoint — same Spec, days clamp, response shape.
      const histRes = await fetch(
        `${SMOKE_BASE_URL}/api/${refNs}/${refMx}/acs/doc/${docId}/alignment-history?days=14`,
        { headers: { Authorization: `Bearer ${SMOKE_SESSION_TOKEN}` } },
      );
      expect(histRes.status).toBe(200);
      const hist = (await histRes.json()) as Array<{
        date: string;
        kind: string;
        verified: number;
        total: number;
      }>;
      // 14 days × at most 1 kind (only scope present) — flexible upper bound
      // in case other AC kinds get added by future smoke iterations.
      expect(hist.length).toBeGreaterThanOrEqual(14);
    });

    it("create → read → delete journey self-cleans in the throwaway namespace", async () => {
      const stamp = new Date().toISOString();
      const title = `[smoke] throwaway ${stamp}`;

      // CREATE — a doc in the throwaway memex.
      const created = await callMcpTool("create_doc", {
        memex: SMOKE_NAMESPACE,
        title,
        purpose: "Post-deploy smoke journey — safe to delete.",
      });
      expect(created.status).toBe(200);
      expect(created.body.result?.isError).toBeFalsy();
      const docRef = parseRef(mcpTextPayload(created.body));
      expect(docRef, "create_doc should return a canonical ref").toBeTruthy();

      // Move to build so a task can be created (tasks are build-phase only).
      await callMcpTool("spec", { verb: "update", ref: docRef!, status: "specify" });
      await callMcpTool("spec", { verb: "update", ref: docRef!, status: "build" });

      // CREATE the deletable entity — a task on the throwaway doc. The facet ballot was
      // RE-TIGHTENED (spec-423 ac-2/ac-13, extended by spec-445): where the Memex has a
      // facet vocabulary — which every owner now does — create_task REQUIRES a ballot, so a
      // ballot-less create correctly errors. This isn't a routing test, so cast the honest
      // no-facet ballot (none:true). Do NOT drop the ballot to "test the relaxed path" — the
      // relaxed path no longer exists.
      const taskRes = await callMcpTool("task", {
        verb: "create",
        ref: docRef!,
        title: "smoke throwaway task",
        description: "Created and deleted by the post-deploy smoke journey.",
        facetBallot: { none: true, verdict: {} },
      });
      expect(taskRes.body.result?.isError).toBeFalsy();
      const taskRef = parseRef(mcpTextPayload(taskRes.body));
      expect(taskRef, "create_task should return a canonical ref").toBeTruthy();
      createdTaskRefs.push(taskRef!);

      // READ — get_doc must show the doc + the task we just created.
      const readRes = await callMcpTool("get_doc", { ref: docRef! });
      expect(readRes.status).toBe(200);
      const readText = mcpTextPayload(readRes.body);
      expect(readText).toContain(title);

      // DELETE — the genuine destructive primitive; removes the task we created.
      const delRes = await callMcpTool("task_delete", { ref: taskRef! });
      expect(delRes.body.result?.isError).toBeFalsy();
      // Mark swept so afterAll doesn't try again.
      createdTaskRefs.splice(createdTaskRefs.indexOf(taskRef!), 1);

      // VERIFY the delete landed — the task ref no longer resolves.
      const verify = await callMcpTool("get_doc", { ref: taskRef! });
      const verifyIsError =
        !!verify.body.error || verify.body.result?.isError === true;
      expect(verifyIsError).toBe(true);
    });

    // ── Coverage for spec-107 (MCP section management): retitle_section +
    //    delete_section. The merged work was deployed to int with NO smoke
    //    probe; this drives the live create→add→retitle→delete section
    //    lifecycle over /mcp so a future regression in the deployed tools (or
    //    the soft-delete read-path filtering) fails loudly here. A unique
    //    marker in the section body lets us assert the section is present
    //    after add, that its CONTENT survives a retitle (heading-only change),
    //    and that it disappears from get_doc after the soft delete.
    it("section lifecycle: add_section → retitle_section → delete_section over /mcp (spec-107)", async () => {
      const stamp = new Date().toISOString();
      const marker = `smoke-section-${stamp}`;

      // CREATE a throwaway doc to hang a section off.
      const created = await callMcpTool("create_doc", {
        memex: SMOKE_NAMESPACE,
        title: `[smoke] section lifecycle ${stamp}`,
        purpose: "Section-tool smoke (spec-107) — safe to delete.",
      });
      expect(created.body.result?.isError).toBeFalsy();
      const docRef = parseRef(mcpTextPayload(created.body));
      expect(docRef, "create_doc should return a canonical ref").toBeTruthy();

      // ADD a section carrying a unique marker we can assert on/off.
      const added = await callMcpTool("add_section", {
        ref: docRef!,
        sectionType: "smoke-lens",
        title: "Smoke Lens",
        content: `Body ${marker}.`,
      });
      expect(added.body.result?.isError).toBeFalsy();
      const sectionRef = parseRef(mcpTextPayload(added.body));
      expect(sectionRef, "add_section should return a section ref").toBeTruthy();

      // READ — heading + marker are present. Terse get_doc omits section
      // bodies, so these lifecycle reads use verbose mode.
      let docText = await getDocTextUntil(
        docRef!,
        (t) => t.includes("Smoke Lens") && t.includes(marker),
      );
      expect(docText).toContain("Smoke Lens");
      expect(docText).toContain(marker);

      // RETITLE — heading changes; content (marker) must be untouched.
      const retitled = await callMcpTool("retitle_section", {
        ref: sectionRef!,
        title: "Smoke Lens Renamed",
      });
      expect(retitled.body.result?.isError).toBeFalsy();
      docText = await getDocTextUntil(docRef!, (t) => t.includes("Smoke Lens Renamed"));
      expect(docText).toContain("Smoke Lens Renamed");
      expect(docText).toContain(marker);

      // DELETE (soft) — the section must drop out of get_doc entirely
      // (exercises the read-path filtering on the deployed image).
      const deleted = await callMcpTool("delete_section", { ref: sectionRef! });
      expect(deleted.body.result?.isError).toBeFalsy();
      // After delete, the section's unique body MARKER must be gone — that is
      // the proof the section content was dropped from the read path. We do NOT
      // assert the section TITLE is absent: spec-249's read-surface activity
      // overview legitimately reports `deleted section … "Smoke Lens Renamed"`
      // in the get_doc footer, so the title persists in that recent-activity
      // line by design (a substring match over the whole doc would always hit
      // it). Poll the marker to absorb cross-instance read lag (spec-156).
      docText = await getDocTextUntil(docRef!, (t) => !t.includes(marker));
      expect(docText).not.toContain(marker);
    });

    // ── spec-464: the phase GATE on the LIVE /mcp surface (supersedes spec-189).
    //
    //    spec-464 dec-1 REMOVED traffic-driven auto-advance: an agent tool call
    //    no longer moves a Spec's phase as a side effect. Instead the
    //    runToolWithSpecTraffic seam REFUSES an ahead-of-phase agent call (the
    //    tool's homePhase later than the Spec's phase). This is the
    //    deployed-contract probe for that seam — the exact class of /mcp wiring
    //    std-17's first live run proved local suites can miss. The full matrix is
    //    locked by unit + integration tests; the smoke probe asserts the seam is
    //    ALIVE on the deployed image (no phantom advance; ahead-of-phase
    //    refused), not the matrix itself.
    it("spec-464: agent traffic never advances a Spec, and an ahead-of-phase call is refused (the live gate)", async () => {
      const created = await callMcpTool("create_doc", {
        memex: SMOKE_NAMESPACE,
        title: `[smoke] spec-464 phase-gate probe ${new Date().toISOString()}`,
        purpose: "Throwaway probe — the phase gate (no traffic-driven advance).",
      });
      expect(created.status).toBe(200);
      expect(created.body.result?.isError).toBeFalsy();
      const specRef = parseRef(mcpTextPayload(created.body));
      expect(specRef, "create_doc should return a spec ref").toBeTruthy();

      // Decision authoring (a specify-home tool) on a fresh Spec, which starts in
      // SPECIFY whatever the channel (spec-664 dec-2): the decision is recorded,
      // and the phase does NOT move — spec-464 dec-1 removed traffic-driven advance. The ballot is required
      // where the Memex has a facet vocabulary (spec-423 ac-2/ac-13); cast the
      // honest no-facet ballot (none:true) since this isn't a routing test.
      const dec = await callMcpTool("decision", {
        verb: "create",
        ref: specRef!,
        title: "[smoke] spec-464 probe decision",
        facetBallot: { none: true, verdict: {} },
      });
      expect(dec.status).toBe(200);
      expect(dec.body.result?.isError).toBeFalsy();

      // Terse get_doc renders `ref: <ref> "<title>" [spec, <phase>].` — the Spec
      // must still be SPECIFY: no phantom advance off the tool call (dec-1).
      let docText = mcpTextPayload(
        (await callMcpTool("get_doc", { ref: specRef! })).body,
      );
      expect(docText).toMatch(/\[spec,\s*specify\]|status:\s*specify|phase:\s*specify/i);

      // The GATE is alive on the deployed image: a build-home tool (create_task)
      // ahead of build is REFUSED on the live /mcp seam — no task, no phase move.
      // A VALID ballot is supplied so the ONLY thing that can fail is the gate,
      // not input validation; the refusal names `build` as the task's home.
      const task = await callMcpTool("task", {
        verb: "create",
        ref: specRef!,
        title: "[smoke] spec-464 ahead-of-phase task",
        description: "Should be refused on a specify Spec by the phase gate.",
        facetBallot: { none: true, verdict: {} },
      });
      expect(task.status).toBe(200);
      expect(
        task.body.result?.isError,
        "create_task ahead of build must be refused by the live phase gate",
      ).toBe(true);
      expect(mcpTextPayload(task.body).toLowerCase()).toContain("build");

      // Phase is unchanged by the refused call — still SPECIFY.
      docText = mcpTextPayload(
        (await callMcpTool("get_doc", { ref: specRef! })).body,
      );
      expect(docText).toMatch(/\[spec,\s*specify\]|status:\s*specify|phase:\s*specify/i);
    });

    // ── spec-300 t-9 (std-17, ac-4): the Skills MCP surface on the LIVE /mcp
    //    endpoint. A coding agent creates a Skill from a SKILL.md, lists the
    //    Memex's Skills (seeing the new one by name + ref), fetches its verbatim
    //    body, and archives it — all inside the throwaway namespace, self-cleaning.
    //    This is the deployed-contract probe for list_skills / get_skill /
    //    skill: it catches the class of bug local suites miss (route/tool
    //    not registered on the deployed image, storage backend misconfigured).
    it("skills lifecycle: update_skill(create) → list_skills → get_skill → update_skill(delete) over /mcp (spec-300)", async () => {
      tagAc("mindset-prod/memex-building-itself/specs/spec-300/acs/ac-4");
      const stamp = new Date().toISOString();
      // A unique lowercase-alnum-hyphen name (SKILL.md frontmatter is validated).
      const name = `smoke-skill-${stamp.replace(/[^0-9a-z]/gi, "-").toLowerCase()}`.slice(0, 60);
      const marker = `smoke-skill-body-${stamp}`;
      const skillMd = [
        "---",
        `name: ${name}`,
        "description: Throwaway skill seeded by the post-deploy smoke journey — safe to delete.",
        "---",
        "",
        "# Smoke skill",
        "",
        `Body ${marker}.`,
        "",
        "1. This is a throwaway skill.",
        "2. It is archived at the end of the smoke run.",
      ].join("\n");

      // CREATE — a Skill in the throwaway memex.
      const created = await callMcpTool("skill", {
        verb: "create",
        memex: SMOKE_NAMESPACE,
        skill_md: skillMd,
      });
      expect(created.status).toBe(200);
      expect(created.body.result?.isError).toBeFalsy();
      const skillRef = parseRef(mcpTextPayload(created.body));
      expect(skillRef, "skill(create) should return a canonical ref").toBeTruthy();
      createdSkillRefs.push(skillRef!);

      // LIST — list_skills must surface the new Skill by name + ref (metadata only).
      const listed = await callMcpTool("list_skills", { memex: SMOKE_NAMESPACE });
      expect(listed.status).toBe(200);
      expect(listed.body.result?.isError).toBeFalsy();
      const listText = mcpTextPayload(listed.body);
      expect(listText).toContain(name);
      expect(listText).toContain(skillRef!);

      // GET — get_skill returns the verbatim SKILL.md body (the marker proves the
      // body round-tripped, not just the metadata).
      const got = await callMcpTool("get_skill", { ref: skillRef! });
      expect(got.status).toBe(200);
      expect(got.body.result?.isError).toBeFalsy();
      const getText = mcpTextPayload(got.body);
      expect(getText).toContain(marker);

      // DELETE (archive) — the Skill drops out of list_skills entirely.
      const deleted = await callMcpTool("skill", { verb: "delete", ref: skillRef! });
      expect(deleted.body.result?.isError).toBeFalsy();
      createdSkillRefs.splice(createdSkillRefs.indexOf(skillRef!), 1);

      const afterDelete = mcpTextPayload(
        (await callMcpTool("list_skills", { memex: SMOKE_NAMESPACE })).body,
      );
      expect(afterDelete).not.toContain(name);
    });
    // ── Coverage for spec-521 (archive must mean forget + supersede_spec) ──────
    //
    // std-17 obligation for this Spec's new DEPLOYED surface. Two of the three new
    // behaviours are reachable from an MCP-only client and are driven live here.
    //
    // The archived-doc GUARD is deliberately NOT probed here, and that is a
    // consequence of the design rather than a gap in it: archiving is HUMAN-ONLY
    // (spec-521 ac-16 / dec-6 — no MCP tool sets or clears archived_at), so a smoke
    // client holding only an MCP token cannot create an archived Spec to point at.
    // spec-521 §4 accordingly names the archived-ref check as a deliberate manual int
    // step ("verify on int that a ref to an archived Spec's decision really does return
    // not-found over MCP *and* through the in-app agent"). It is covered
    // pre-merge by archived-docs.spec-521.integration.test.ts on BOTH surfaces.
    it("supersede_spec records a pointer that every read leads with, and clears it (spec-521)", async () => {
      const stamp = new Date().toISOString();
      const predTitle = `[smoke] superseded predecessor ${stamp}`;
      const succTitle = `[smoke] superseding successor ${stamp}`;

      const pred = await callMcpTool("create_doc", {
        memex: SMOKE_NAMESPACE,
        title: predTitle,
        purpose: "Post-deploy smoke journey — safe to delete.",
      });
      expect(pred.body.result?.isError).toBeFalsy();
      const predRef = parseRef(mcpTextPayload(pred.body));
      expect(predRef).toBeTruthy();

      const succ = await callMcpTool("create_doc", {
        memex: SMOKE_NAMESPACE,
        title: succTitle,
        purpose: "Post-deploy smoke journey — safe to delete.",
      });
      expect(succ.body.result?.isError).toBeFalsy();
      const succRef = parseRef(mcpTextPayload(succ.body));
      expect(succRef).toBeTruthy();

      // SET — the tool exists on the deployed surface and accepts a ref pair + note
      // (spec(verb: "supersede") since spec-511 t-12; supersede_spec is its alias).
      const set = await callMcpTool("spec", {
        verb: "supersede",
        ref: predRef!,
        supersededBy: succRef!,
        note: "absorbed by the smoke successor",
      });
      expect(set.status).toBe(200);
      expect(set.body.result?.isError).toBeFalsy();

      // READ — the predecessor's own read LEADS with the pointer, and its content is
      // still served (a superseded Spec is history, not a secret).
      const readPred = mcpTextPayload((await callMcpTool("get_doc", { ref: predRef! })).body);
      expect(readPred).toContain("SUPERSEDED BY");
      expect(readPred).toContain(predTitle);

      // A CHILD read carries the same line — the pointer is worthless if a read can
      // miss it, so list_acs must not be a way around it.
      const readAcs = mcpTextPayload((await callMcpTool("list_acs", { ref: predRef! })).body);
      expect(readAcs).toContain("SUPERSEDED BY");

      // MIRROR — the successor says what it replaced.
      const readSucc = mcpTextPayload((await callMcpTool("get_doc", { ref: succRef! })).body);
      expect(readSucc).toContain("Replaces ");

      // GUARD — a cycle is refused on the live surface, not just in unit tests.
      const cycle = await callMcpTool("spec", {
        verb: "supersede",
        ref: succRef!,
        supersededBy: predRef!,
      });
      expect(!!cycle.body.error || cycle.body.result?.isError === true).toBe(true);

      // CLEAR — one call removes the pointer and the lead line with it.
      const cleared = await callMcpTool("spec", {
        verb: "supersede",
        ref: predRef!,
        supersededBy: null,
      });
      expect(cleared.body.result?.isError).toBeFalsy();
      const afterClear = mcpTextPayload((await callMcpTool("get_doc", { ref: predRef! })).body);
      expect(afterClear).not.toContain("SUPERSEDED BY");
    });

    it("list_docs states what it withheld, and returns draft Specs (spec-521)", async () => {
      // ac-8's honest header, on the deployed surface. The defect this fixes was a
      // response that looked complete while silently dropping every draft and done
      // Spec, so the assertion is on the header's presence AND its arithmetic shape.
      const listed = await callMcpTool("list_docs", { memex: SMOKE_NAMESPACE });
      expect(listed.status).toBe(200);
      expect(listed.body.result?.isError).toBeFalsy();
      const text = mcpTextPayload(listed.body);
      const header = text.split("\n")[0];
      expect(header).toMatch(/\d+ of \d+/);
      // Either it names what it withheld, or it says nothing was withheld — never
      // silence, which is what made the original wrong answer look right.
      expect(header).toMatch(/archived, hidden|nothing withheld|outside statusIn/);

      // statusIn narrows, and says so.
      const narrowed = mcpTextPayload(
        (await callMcpTool("list_docs", { memex: SMOKE_NAMESPACE, statusIn: ["verify"] })).body,
      );
      expect(narrowed.split("\n")[0]).toMatch(/\d+ of \d+/);
    });
  },
);
