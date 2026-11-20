// Server-to-server conversion API calls for spec-21 t-5 (Google Ads, LinkedIn).
// All calls are non-blocking — callers fire-and-forget. Silently skips when
// required env vars are absent so dev/staging environments don't error.

import type { AttributionData } from "./attribution.js";
import { classifyRecipient } from "./external-users.js";

// Pinned Google Ads API major version. Google sunsets versions on a rolling
// ~14-month cadence — bump this when the current one nears its date on
// https://developers.google.com/google-ads/api/docs/sunset-dates. v17 sunset
// 2025-06-04 and v20 on 2026-06-10; v21–v23 are supported as of 2026-07, so
// this targets the newest for maximum runway (spec-505 issue-3).
const GOOGLE_ADS_API_VERSION = "v23";

export interface ConversionParams {
  email: string;
  hashedEmail: string;
  eventId: string;
  attribution: AttributionData;
  conversionDateTime: string; // ISO 8601, e.g. "2026-06-27T12:00:00+00:00"
}

// Exchanges a Google OAuth2 refresh token for a short-lived access token.
async function getGoogleAccessToken(clientId: string, clientSecret: string, refreshToken: string): Promise<string> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Google token refresh failed (${res.status}): ${body.slice(0, 200)}`);
  }
  const data = await res.json() as { access_token: string };
  return data.access_token;
}

// Google Ads Enhanced Conversions (offline click conversion upload).
// Required env vars: GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET,
//   GOOGLE_ADS_REFRESH_TOKEN, GOOGLE_ADS_DEVELOPER_TOKEN,
//   GOOGLE_ADS_CUSTOMER_ID, GOOGLE_ADS_CONVERSION_ACTION_ID
export async function fireGoogleAdsConversion(params: ConversionParams): Promise<void> {
  const clientId = process.env.GOOGLE_ADS_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_ADS_CLIENT_SECRET;
  const refreshToken = process.env.GOOGLE_ADS_REFRESH_TOKEN;
  const devToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
  const customerId = process.env.GOOGLE_ADS_CUSTOMER_ID;
  const actionId = process.env.GOOGLE_ADS_CONVERSION_ACTION_ID;
  if (!clientId || !clientSecret || !refreshToken || !devToken || !customerId || !actionId) return;
  if (!params.attribution.gclid) return;

  let accessToken: string;
  try {
    accessToken = await getGoogleAccessToken(clientId, clientSecret, refreshToken);
  } catch (err) {
    console.error("[spec-21] Google Ads token refresh error:", err instanceof Error ? err.message : String(err));
    return;
  }

  const url = `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}/customers/${customerId}:uploadClickConversions`;
  await fetch(url, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "developer-token": devToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      conversions: [{
        gclid: params.attribution.gclid,
        conversionAction: `customers/${customerId}/conversionActions/${actionId}`,
        conversionDateTime: params.conversionDateTime,
        // Enhanced Conversions: the hashed email is a first-party UserIdentifier,
        // not a top-level field. `hashedEmailAddress` is not a valid ClickConversion
        // member and is silently ignored by the API (spec-505 issue-3).
        userIdentifiers: [{
          hashedEmail: params.hashedEmail,
          userIdentifierSource: "FIRST_PARTY",
        }],
      }],
      partialFailure: true,
    }),
  }).then(async (res) => {
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error(`[spec-21] Google Ads conversion upload failed (${res.status}):`, body.slice(0, 200));
    }
  }).catch((err) => {
    console.error("[spec-21] Google Ads conversion upload error:", err instanceof Error ? err.message : String(err));
  });
}

// LinkedIn Conversions API (server-side event).
// Required env vars: LINKEDIN_ACCESS_TOKEN, LINKEDIN_AD_ACCOUNT_ID, LINKEDIN_CONVERSION_ID
export async function fireLinkedInConversion(params: ConversionParams): Promise<void> {
  const token = process.env.LINKEDIN_ACCESS_TOKEN;
  const adAccountId = process.env.LINKEDIN_AD_ACCOUNT_ID;
  const conversionId = process.env.LINKEDIN_CONVERSION_ID;
  if (!token || !adAccountId || !conversionId) return;

  const userIds: { idType: string; idValue: string }[] = [
    { idType: "SHA256_EMAIL", idValue: params.hashedEmail },
  ];
  if (params.attribution.li_fat_id) {
    userIds.push({ idType: "LINKEDIN_FIRST_PARTY_ADS_TRACKING_UUID", idValue: params.attribution.li_fat_id });
  }

  await fetch("https://api.linkedin.com/rest/conversionEvents", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-Restli-Protocol-Version": "2.0.0",
      "LinkedIn-Version": "202409",
    },
    body: JSON.stringify({
      conversion: `urn:lla:llaPartnerConversion:${conversionId}`,
      conversionHappenedAt: Date.now(),
      eventId: params.eventId,
      user: { userIds },
    }),
  }).then(async (res) => {
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error(`[spec-21] LinkedIn conversion upload failed (${res.status}):`, body.slice(0, 200));
    }
  }).catch((err) => {
    console.error("[spec-21] LinkedIn conversion upload error:", err instanceof Error ? err.message : String(err));
  });
}

// Fires both conversion APIs (Google Ads, LinkedIn) for a new account. Non-blocking —
// does NOT await individual calls; errors are logged but never surfaced to the caller.
// OpenAI conversions were removed (spec-38 dec-1): OpenAI ads are out of scope.
// Skips entirely unless the address is external, by the one recipient rule
// (classifyRecipient, spec-632 dec-6 / spec-635 dec-5): internal (mindset.ai,
// memex.ai) and test (example.*, .test, .invalid, …) sign-ups never inflate
// ad-platform conversion counts (spec-505 ac-4, widened by spec-38).
export function fireAllConversions(params: ConversionParams): void {
  if (classifyRecipient(params.email) !== "external") return;
  fireGoogleAdsConversion(params).catch(() => {});
  fireLinkedInConversion(params).catch(() => {});
}
