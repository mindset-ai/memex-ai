// spec-428 t-3 — fire the day-one welcome on the email-verified transition.
//
// Called from markEmailVerified (the single chokepoint all three auth paths hit:
// SSO, magic-link, email+password) on the FIRST verification. Advisory + idempotent
// so it can never break verification and never sends twice.

import { gettingStartedUrl } from "./lifecycle-send.js";
import type { User } from "../../db/schema.js";
import { getEmailSender } from "./sender.js";
import { buildWelcomeEmail } from "./templates.js";
import { sendOnce } from "./lifecycle-sends.js";
import { isSelfHosted } from "../../selfhost/mode.js";

const WELCOME_KEY = "welcome";

/**
 * Send the welcome to a freshly email-verified user.
 *  - Advisory (spec-428 dec-1): any failure is swallowed — a welcome must never
 *    break or delay the verification flow.
 *  - Idempotent (dec-7): skips when the user already has a `welcome` comms_log row.
 *  - Transactional / always-sends: NOT gated by ACTIVATION_EMAILS_ENABLED (that
 *    flag governs the spec-427 drip only).
 * The CTA url derives from APP_BASE_URL (int → int.memex.ai, prod → memex.ai); the
 * named-human From + monitored Reply-To come from config (dec-1 / std-31), absent →
 * the transport's default From and no Reply-To.
 */
export async function sendWelcomeEmail(
  user: Pick<User, "id" | "email" | "name">,
): Promise<void> {
  try {
    if (!user.email) return;
    // spec-673: the welcome is hosted-product marketing (memex.ai links, community links,
    // Mindset-hosted images), so a self-hosted Community instance never sends it.
    if (isSelfHosted()) return;
    const email = user.email;
    // spec-635 dec-1: once-only via lifecycle_sends, which survives comms_log retention.
    await sendOnce(user.id, WELCOME_KEY, () => sendWelcome({ ...user, email }));
  } catch (err) {
    console.error(
      "[welcome-send] failed (swallowed):",
      err instanceof Error ? err.message : err,
    );
  }
}

async function sendWelcome(user: Pick<User, "id" | "name"> & { email: string }): Promise<boolean> {
  const appUrl = gettingStartedUrl(); // spec-635 dec-7
  const firstName = user.name?.trim().split(/\s+/)[0] || undefined;

  const message = buildWelcomeEmail({
    to: user.email,
    appUrl,
    firstName,
    senderName: process.env.EMAIL_SENDER_NAME,
  });

  await getEmailSender().send({
    ...message,
    userId: user.id,
    from: process.env.EMAIL_ACTIVATION_FROM,
    replyTo: process.env.EMAIL_ACTIVATION_REPLY_TO,
  });
  return true;
}
