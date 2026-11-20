import { createHash, randomUUID } from "node:crypto";
import { parseSignupSource, type SignupSource } from "@memex/shared";
import { db } from "../db/connection.js";
import { userAttributions } from "../db/schema.js";
import { recordLifecycleLinkFollowed, recordSignupSourceCaptured } from "./funnel-events.js";
import { mutate, type RequestCtx } from "./mutate.js";

export interface AttributionData {
  gclid?: string;
  li_fat_id?: string;
  oppref?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
}

export function parseAttributionCookie(cookieHeader: string | null | undefined): AttributionData | null {
  if (!cookieHeader) return null;
  try {
    const m = cookieHeader.match(/(?:^|; )_memex_attribution=([^;]*)/);
    if (!m) return null;
    const parsed = JSON.parse(decodeURIComponent(m[1]));
    if (typeof parsed !== "object" || parsed === null) return null;
    return parsed as AttributionData;
  } catch {
    return null;
  }
}

export function hashEmail(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

// Persists attribution data for a new account. Generates a server-side event_id
// used to deduplicate server-to-server conversion API calls.
// Returns the event_id so callers can pass it to conversion-api fire calls.
export async function saveAttribution(
  userId: string,
  data: AttributionData,
  ctx: RequestCtx = {},
): Promise<string> {
  const eventId = randomUUID();
  await mutate(
    ctx,
    { memexId: "", userId, entity: "user_attribution", action: "created" },
    async () => {
      await db.insert(userAttributions).values({
        userId,
        eventId,
        gclid: data.gclid ?? null,
        liFatId: data.li_fat_id ?? null,
        oppref: data.oppref ?? null,
        utmSource: data.utm_source ?? null,
        utmMedium: data.utm_medium ?? null,
        utmCampaign: data.utm_campaign ?? null,
        utmContent: data.utm_content ?? null,
        utmTerm: data.utm_term ?? null,
      });
    },
    { silent: true },
  );
  return eventId;
}

// spec-632 dec-3: stores the approved source a signup link carried, for a new account.
// One row per user. This deliberately fires no conversion API: those calls stay on the
// cookie path above until a separate consent review says otherwise. Advisory, because
// the account already exists when this runs [per std-53]: a failure is logged in full
// and the signup carries on.
export async function saveSignupSource(userId: string, raw: unknown): Promise<void> {
  const source: SignupSource | null = parseSignupSource(raw);
  if (!source) return;
  try {
    const saved = await mutate(
      {},
      { memexId: "", userId, entity: "user_attribution", action: "created" },
      async () =>
        db
          .insert(userAttributions)
          .values({
            userId,
            eventId: randomUUID(),
            capturedVia: "signup_link",
            utmSource: source.utm_source ?? null,
            utmMedium: source.utm_medium ?? null,
            utmCampaign: source.utm_campaign ?? null,
            utmContent: source.utm_content ?? null,
            utmTerm: source.utm_term ?? null,
          })
          .onConflictDoNothing()
          .returning({ id: userAttributions.id }),
      { silent: true },
    );
    if (saved.length > 0) void recordSignupSourceCaptured(userId, Boolean(source.utm_campaign));
  } catch (err) {
    console.error("[spec-632] failed to save signup source:", err);
  }
}

// spec-635 dec-6: an EXISTING user signed in from a link that carried utm_campaign, such
// as a lifecycle email. Records one lifecycle.link_followed usage event with the three utm
// values and nothing else; no attribution row. New accounts take saveSignupSource
// instead. Advisory [per std-53]: the sign-in has already succeeded, so a failure is
// logged and swallowed.
export async function recordCampaignReturn(userId: string, raw: unknown): Promise<void> {
  const source = parseSignupSource(raw);
  if (!source?.utm_campaign) return;
  try {
    await recordLifecycleLinkFollowed(userId, {
      utm_source: source.utm_source,
      utm_medium: source.utm_medium,
      utm_campaign: source.utm_campaign,
    });
  } catch (err) {
    console.error("[spec-635] failed to record lifecycle.link_followed:", err);
  }
}
