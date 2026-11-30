// b-31 W5 t-10 — provision the Anthropic Connectors Directory reviewer account.
//
// Idempotent: re-running is safe. The script ensures:
//   1. User `mcp-review@memex.ai` exists (named "Directory Reviewer"), with a
//      personal namespace + Memex, and a password that is reset and printed.
//   2. Org `Memex Reviewer Sandbox` exists with `memex-reviewer` namespace,
//      `main` Memex, and the reviewer enrolled as administrator.
//   3. The org Memex holds the sandbox content (seed-reviewer-sandbox.ts): three
//      Specs in specify (one flagged draft), specify and build, with decisions, acceptance criteria,
//      tasks, an issue and a comment, plus a Standard, a milestone and a Skill.
//      A rerun keeps existing content. RESET_SANDBOX=1 archives everything in
//      that Memex but the milestone first (a soft delete) and seeds it fresh.
//
// Run BEFORE the directory submission. The reviewer connects over OAuth, signing
// in with the printed email + password, so no MCP token is minted.
//
//   DATABASE_URL=... REVIEWER_PASSWORD=... RESET_SANDBOX=1 tsx src/db/seed-reviewer.ts

import "dotenv/config";
import { randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eq, and } from "drizzle-orm";
import * as schema from "./schema.js";
import { namespaces, orgs, memexes, orgMemberships, users } from "./schema.js";
import { archiveSandbox, sandboxIsSeeded, seedSandboxContent } from "./seed-reviewer-sandbox.js";
import { hashPassword, validatePasswordStrength } from "../services/passwords.js";

const REVIEWER_EMAIL = "mcp-review@memex.ai";
const REVIEWER_NAME = "Directory Reviewer";
const ORG_NAMESPACE_SLUG = "memex-reviewer";
const ORG_MEMEX_SLUG = "main";

// The Anthropic reviewer signs in with email + password to complete the OAuth
// consent flow (the authorize endpoint is session-gated — a PAT alone can't
// drive the "Connect" flow the directory tests). Memex has no 2FA and the
// account's email is pre-verified, so this password is all the reviewer needs;
// it goes in the submission form's "Testing Account Credentials" field. Take it
// from REVIEWER_PASSWORD if provided (so reruns can pin a known value),
// otherwise generate a fresh strong one and print it.
function makeReviewerPassword(): string {
  const fromEnv = process.env.REVIEWER_PASSWORD;
  if (fromEnv) {
    validatePasswordStrength(fromEnv); // fail loudly rather than seed an unloggable account
    return fromEnv;
  }
  // 24 url-safe chars — well over the 10-char minimum, no shell-hostile glyphs.
  return `Rev-${randomBytes(18).toString("base64url")}`;
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required");
  const client = postgres(connectionString);
  const db = drizzle(client, { schema });

  console.log("Seeding reviewer account…");

  // ── 1. User ─────────────────────────────────────────────────────────
  const reviewerPassword = makeReviewerPassword();
  const reviewerPasswordHash = await hashPassword(reviewerPassword);
  let user = await db.query.users.findFirst({ where: eq(users.email, REVIEWER_EMAIL) });
  if (!user) {
    [user] = await db
      .insert(users)
      .values({
        email: REVIEWER_EMAIL,
        name: REVIEWER_NAME,
        emailVerifiedAt: new Date(),
        passwordHash: reviewerPasswordHash,
      } as typeof users.$inferInsert)
      .returning();
    console.log(`  Created user ${user.id} <${REVIEWER_EMAIL}>`);
  } else {
    // Idempotent rerun: (re)set the password to the value we're about to print,
    // and ensure the email stays verified, so the printed credential always
    // works regardless of prior state.
    [user] = await db
      .update(users)
      .set({ name: user.name ?? REVIEWER_NAME, passwordHash: reviewerPasswordHash, emailVerifiedAt: user.emailVerifiedAt ?? new Date() })
      .where(eq(users.id, user.id))
      .returning();
    console.log(`  User exists: ${user.id} <${REVIEWER_EMAIL}> — password reset to printed value`);
  }

  // ── 1a. Personal namespace + Memex ───────────────────────────────────
  const personalSlug = "mcp-review";
  let personalNs = await db.query.namespaces.findFirst({
    where: eq(namespaces.slug, personalSlug),
  });
  if (!personalNs) {
    [personalNs] = await db
      .insert(namespaces)
      .values({ slug: personalSlug, kind: "user", ownerUserId: user.id })
      .returning();
    await db
      .insert(memexes)
      .values({ namespaceId: personalNs.id, slug: "main", name: "Personal" });
    console.log(`  Created personal namespace ${personalSlug}`);
  }

  // ── 2. Org + org Memex ──────────────────────────────────────────────
  let orgNs = await db.query.namespaces.findFirst({
    where: eq(namespaces.slug, ORG_NAMESPACE_SLUG),
  });
  let orgRow: typeof orgs.$inferSelect | undefined;
  if (!orgNs) {
    [orgNs] = await db
      .insert(namespaces)
      .values({ slug: ORG_NAMESPACE_SLUG, kind: "org" })
      .returning();
    [orgRow] = await db
      .insert(orgs)
      .values({ namespaceId: orgNs.id, name: "Memex Reviewer Sandbox" })
      .returning();
    await db
      .update(namespaces)
      .set({ ownerOrgId: orgRow.id })
      .where(eq(namespaces.id, orgNs.id));
    console.log(`  Created org namespace ${ORG_NAMESPACE_SLUG}`);
  } else {
    orgRow = await db.query.orgs.findFirst({ where: eq(orgs.namespaceId, orgNs.id) });
    if (!orgRow) throw new Error("org namespace without org row — manual cleanup needed");
  }

  let orgMemex = await db.query.memexes.findFirst({
    where: and(eq(memexes.namespaceId, orgNs.id), eq(memexes.slug, ORG_MEMEX_SLUG)),
  });
  if (!orgMemex) {
    [orgMemex] = await db
      .insert(memexes)
      .values({ namespaceId: orgNs.id, slug: ORG_MEMEX_SLUG, name: "Main" })
      .returning();
  }

  // Enrol reviewer as administrator (idempotent).
  const existingMembership = await db.query.orgMemberships.findFirst({
    where: and(
      eq(orgMemberships.userId, user.id),
      eq(orgMemberships.orgId, orgRow.id),
    ),
  });
  if (!existingMembership) {
    await db.insert(orgMemberships).values({
      userId: user.id,
      orgId: orgRow.id,
      role: "administrator",
      status: "active",
    } as typeof orgMemberships.$inferInsert);
    console.log(`  Enrolled reviewer as administrator of ${ORG_NAMESPACE_SLUG}`);
  }

  // ── 3. The sandbox content (seed-reviewer-sandbox.ts) ─────────────
  // Seeded once; a rerun leaves it alone unless RESET_SANDBOX=1, which archives
  // everything in the sandbox Memex first and seeds it fresh.
  const memexLabel = `${ORG_NAMESPACE_SLUG}/${ORG_MEMEX_SLUG}`;
  const reset = process.env.RESET_SANDBOX === "1";
  if (reset) {
    const archived = await archiveSandbox(orgMemex.id, user.id);
    console.log(`  Archived ${archived} document(s) in ${memexLabel}`);
  }
  if (await sandboxIsSeeded(orgMemex.id)) {
    console.log(`  Sandbox content already present in ${memexLabel} (RESET_SANDBOX=1 rebuilds it)`);
  } else {
    await seedSandboxContent(orgMemex.id, memexLabel, user.id, REVIEWER_EMAIL);
    console.log(`  Seeded sandbox content into ${memexLabel}`);
  }

  console.log("");
  console.log("──────────────────────────────────────────────────────────");
  console.log(`Reviewer account:   ${REVIEWER_EMAIL}`);
  console.log(`Password:           ${reviewerPassword}`);
  console.log(`Sandbox Memex:      ${memexLabel} (https://memex.ai/${memexLabel})`);
  console.log("");
  console.log("Email + password go in the directory portal's Test & launch step");
  console.log("(no 2FA, email pre-verified): the reviewer signs in during the");
  console.log("connector's OAuth flow.");
  console.log("──────────────────────────────────────────────────────────");

  await client.end();
}

main().catch((err) => {
  console.error("seed-reviewer failed:", err);
  process.exit(1);
});
