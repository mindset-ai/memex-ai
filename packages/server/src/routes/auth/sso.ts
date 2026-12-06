import { safeDestination } from "../../services/new-experience.js";
import { signupExperience } from "../../services/workspace-setup.js";
import { Hono } from "hono";
import {
  handleSsoLogin,
  MemexAccessError,
  DisabledUserError,
  type SsoTokenPayload,
} from "../../services/auth.js";
import { markEmailVerified } from "../../services/users.js";
import { parseAttributionCookie, saveAttribution, hashEmail } from "../../services/attribution.js";
import { fireAllConversions } from "../../services/conversion-apis.js";
import type { MemexResolverEnv } from "../../middleware/memex-resolver.js";
import type { SessionEnv } from "../../middleware/session.js";
import { isDevMode } from "../../middleware/session.js";
import { readJsonBody, requireString } from "../validation.js";
import {
  oauthClient,
  googleClientId,
  DEV_USER_EMAIL,
  setKnownCookie,
  withToken,
} from "./helpers.js";
import { applyVisitorMerge } from "../../middleware/visitor.js";

export const sso = new Hono<MemexResolverEnv & SessionEnv>();

// POST /api/auth/sso/google
// Body: { idToken: string, memexId?: string }
// Public (no session middleware) — this is the entry point that creates the session.
sso.post("/google", async (c) => {
  const body = await readJsonBody<{
    idToken?: unknown;
    destination?: unknown;
    memexId?: string;
    source?: unknown;
  }>(c);
  const requestedAccountId: string | null = body?.memexId ?? null;

  let payload: SsoTokenPayload;

  if (!oauthClient) {
    // spec-673 (dec-3): no Google client. Only local dev may fall back to the dev user;
    // anywhere else (a self-hosted instance) Google sign-in simply is not configured, and
    // minting a dev@memex.ai session here would let anyone in.
    if (!isDevMode()) {
      return c.json({ error: "Google sign-in is not configured on this instance" }, 404);
    }
    payload = { email: DEV_USER_EMAIL };
  } else {
    const idToken = requireString(body?.idToken, "idToken");
    try {
      const ticket = await oauthClient.verifyIdToken({
        idToken,
        audience: googleClientId!,
      });
      const tokenPayload = ticket.getPayload();
      if (!tokenPayload?.email) {
        return c.json({ error: "Invalid token payload" }, 401);
      }
      // Per dec-13, SSO is the source of email-verification truth. Reject tokens where
      // Google explicitly says the email isn't verified (rare for Workspace, possible for
      // some Gmail flows). Treats `undefined` as verified to avoid blocking legitimate logins
      // when the claim is omitted by the IDP.
      if (tokenPayload.email_verified === false) {
        return c.json(
          {
            error: "Email not verified",
            message: "Verify your email with your identity provider before signing in.",
          },
          403
        );
      }
      payload = {
        email: tokenPayload.email,
        hd: tokenPayload.hd,
      };
    } catch {
      return c.json({ error: "Invalid or expired token" }, 401);
    }
  }

  try {
    // spec-629: real Google sign-ins only; the dev-mode user stays an existing user.
    const experience = oauthClient
      ? await signupExperience(safeDestination(body?.destination))
      : null;
    const signIn = { ...payload, signupSource: body?.source };
    let session = experience
      ? await handleSsoLogin(signIn, requestedAccountId, { experience })
      : await handleSsoLogin(signIn, requestedAccountId);

    // If Google asserts the email is verified AND we haven't already stamped it, mirror
    // that into users.email_verified_at so the user skips our verification gate.
    const isNewAccount = !session.user.emailVerified;
    if (isNewAccount) {
      await markEmailVerified(session.user.id, "google");
      session = { ...session, user: { ...session.user, emailVerified: true } };
    }

    let conversionEventId: string | null = null;
    if (isNewAccount) {
      const attribution = parseAttributionCookie(c.req.header("cookie"));
      if (attribution) {
        const eventId = await saveAttribution(session.user.id, attribution).catch((err) => {
          console.error("[spec-21] failed to save attribution:", err instanceof Error ? err.message : String(err));
          return null;
        });
        if (eventId) {
          conversionEventId = eventId;
          fireAllConversions({
            email: session.user.email,
            hashedEmail: hashEmail(session.user.email),
            eventId,
            attribution,
            conversionDateTime: new Date().toISOString(),
          });
        }
      }
    }

    // Tenant override (t-7): if the request hostname resolves to an account the user is a
    // member of, surface that as currentMemexId so the bootstrap reflects "where they are".
    // Skipped silently when the user isn't a member — the client will detect and redirect.
    if (!requestedAccountId) {
      const tenantMemex = c.get("memex");
      if (tenantMemex) {
        const match = session.memberships.find((m) => m.memexId === tenantMemex.id);
        if (match) {
          session = { ...session, currentMemexId: match.memexId, currentRole: match.role };
        }
      }
    }
    setKnownCookie(c);
    await applyVisitorMerge(c, session.user.id); // spec-254 — identify merge (SSO)
    return c.json({ ...withToken(session), isNewAccount, conversionEventId });
  } catch (err) {
    if (err instanceof DisabledUserError) {
      return c.json({ error: "User is disabled" }, 403);
    }
    if (err instanceof MemexAccessError) {
      return c.json({ error: "Forbidden", message: err.message }, 403);
    }
    throw err;
  }
});
