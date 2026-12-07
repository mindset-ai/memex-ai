// spec-366 (sol-1): per-domain tool handlers extracted from agent/tool-specs.ts.
// Each module owns one domain's ToolSpec entries (schema + handler);
// agent/tool-specs.ts composes them into the single `toolSpecs` catalogue.
// Infra (ToolCtx, helpers, guidance envelope) lives in ./shared.js (std-12).

import {
  z,
} from "zod";
import {
  eq,
  and,
  inArray,
} from "drizzle-orm";
import {
  db,
} from "../../db/connection.js";
import {
  documents,
} from "../../db/schema.js";
import {
  memexSlugsById,
} from "../../mcp/refs.js";
import {
  getDoc,
} from "../../services/documents.js";
import {
  ValidationError,
} from "../../types/errors.js";
import {
  getDiscordWebhook,
  postToDiscord,
} from "../../services/.ee/discord/webhook.js";
import {
  getSlackClientForUser,
  SlackClientError,
} from "../../services/.ee/slack/client.js";
import {
  resolveSlackUser,
  SlackUserResolutionError,
} from "../../services/.ee/slack/users.js";
import {
  getSlackBotUserId,
} from "../../services/.ee/slack/oauth.js";
import {
  getOrgIdForMemex,
} from "../../services/memexes.js";
import {
  markdownToMrkdwn,
} from "../../services/slack-markdown.js";
import {
  buildTenantUrl,
} from "../../services/shared/tenant-url.js";
import {
  MEMEX_DESC,
  VERBOSE_FIELD,
  resolveRefArg,
  type ResolvedRef,
  type ToolCtx,
  type ToolSpec,
} from "./tool-contract.js";

type DestinationHandler = ToolSpec["handler"];

/** The Spec a message's footer links to, or null when the ref names no Spec this
 *  caller may read. Resolved through resolveRefArg like every other ref, so a
 *  switched-off milestone reads as absent (spec-590 ac-10), and held to docType
 *  'spec' because the footer always builds a /specs/ URL (t-12 review L2). An
 *  unusable ref drops the footer, as it always has, rather than failing the send. */
async function footerSpec(ctx: ToolCtx, specRef: string | undefined): Promise<ResolvedRef | null> {
  if (!specRef) return null;
  const resolved = await resolveRefArg(ctx, specRef, "specRef").catch(() => null);
  return resolved?.doc.docType === "spec" ? resolved : null;
}

// spec-511 t-11: one function per destination of the folded `notify` tool, so each
// body runs straight through to its single external call.
const discordDestination: DestinationHandler = async (input, ctx) => {
  const text = input.text as string;
  const specRef = input.specRef as string | undefined;

  const memexId = await ctx.resolveMemex(input.memex as string | undefined);
  let orgId = await getOrgIdForMemex(memexId);

  // Personal Memex has no org — auto-discover an org the user belongs to
  // that has a Discord webhook configured (common case: one org, one webhook).
  if (!orgId) {
    const { orgMemberships, orgDiscordWebhooks } = await import("../../db/schema.js");
    const memberships = await db
      .select({ orgId: orgMemberships.orgId })
      .from(orgMemberships)
      .where(
        and(
          eq(orgMemberships.userId, ctx.userId),
          eq(orgMemberships.status, "active"),
        ),
      );
    const orgIds = memberships.map((m) => m.orgId);
    if (orgIds.length > 0) {
      const webhooks = await db
        .select({ orgId: orgDiscordWebhooks.orgId })
        .from(orgDiscordWebhooks)
        .where(inArray(orgDiscordWebhooks.orgId, orgIds));
      if (webhooks.length === 1) {
        orgId = webhooks[0].orgId;
      } else if (webhooks.length > 1) {
        throw new ValidationError(
          "Multiple orgs have Discord webhooks configured. Pass the `memex` parameter to specify which org to use.",
        );
      }
    }
  }

  if (!orgId) {
    throw new ValidationError(
      "No Discord webhook configured. Ask an org admin to add one at /settings/integrations.",
    );
  }

  const webhook = await getDiscordWebhook(orgId);
  if (!webhook) {
    throw new ValidationError(
      "No Discord webhook configured for this org. Ask an admin to add one at /settings/integrations.",
    );
  }

  const explicitSpec = await footerSpec(ctx, specRef);

  // Auto-build the footer from the current doc when specRef is omitted.
  // The /chat route always passes currentDocId when the agent is bound to a
  // Spec — fall back to it so the footer is consistent without requiring the
  // agent to remember to pass the parameter.
  // Format mirrors the Slack context block: **Spec:** [title](url) _(handle)_  ·  Sent via Memex
  const embedFooter = await (async () => {
    const buildDescription = (title: string, _handle: string, url: string) =>
      `**Spec:** [${title}](${url})`;

    if (explicitSpec) {
      const url = `${buildTenantUrl(explicitSpec.slugs)}/specs/${explicitSpec.doc.handle}`;
      return { description: buildDescription(explicitSpec.doc.title, explicitSpec.doc.handle, url) };
    }
    if (!ctx.currentDocId) return undefined;
    const [doc, slugs] = await Promise.all([
      db.query.documents.findFirst({ where: eq(documents.id, ctx.currentDocId) }),
      memexSlugsById(memexId),
    ]);
    // Only a Spec gets a /specs/ footer; a bound milestone (or any other doc) gets none.
    if (!doc || !slugs || doc.docType !== "spec") return undefined;
    const url = `${buildTenantUrl(slugs)}/specs/${doc.handle}`;
    return { description: buildDescription(doc.title, doc.handle, url) };
  })();

  await postToDiscord(webhook.webhookUrl, text, embedFooter);

  return embedFooter
    ? `sent to Discord channel ${webhook.channelName ?? webhook.webhookUrl} with Spec footer`
    : `sent to Discord channel ${webhook.channelName ?? webhook.webhookUrl}`;
};

// ── Slack integration (doc-23 T-6) ────────────────────────
const slackDestination: DestinationHandler = async (input, ctx) => {
  const channelOrUser = input.channelOrUser as string;
  const text = markdownToMrkdwn(input.text as string);
  const specRef = input.specRef as string | undefined;

  // Resolve org from active memex — null for personal memexes (uses personal Slack token).
  const memexId = await ctx.resolveMemex(input.memex as string | undefined);
  const orgId = await getOrgIdForMemex(memexId);

  const slackClient = await getSlackClientForUser(ctx.userId, orgId).catch((err) => {
    if (err instanceof SlackClientError && err.code === "not_connected") {
      throw new ValidationError(
        "Slack not connected for this org. Ask the user to visit /settings/integrations to connect their Slack account.",
      );
    }
    throw err;
  });

  // Resolve the target:
  //   - Slack IDs (U…, W…, C…, G…, D…) → pass through directly
  //   - #channel-name → pass through directly (Slack API accepts this natively)
  //   - display name (@christine, "Christine Lee") → directory lookup
  let channel: string;
  if (/^[UCGWDB][A-Z0-9]{6,}$/i.test(channelOrUser.trim()) || channelOrUser.trim().startsWith('#')) {
    channel = channelOrUser.trim();
  } else {
    const resolved = await resolveSlackUser(ctx.userId, orgId, channelOrUser).catch((err) => {
      if (err instanceof SlackUserResolutionError) {
        if (err.code === "ambiguous") {
          const names = err.candidates?.map((c) => c.displayName).join(", ") ?? "";
          throw new ValidationError(
            `Ambiguous Slack target "${channelOrUser}". Matching users: ${names}. Please be more specific.`,
          );
        }
        if (err.code === "not_found") {
          throw new ValidationError(
            `No Slack user matching "${channelOrUser}". Try the exact display name or use a channel name like #general.`,
          );
        }
        throw new ValidationError(`Slack directory error: ${err.message}`);
      }
      throw err;
    });
    channel = resolved.slackUserId;
  }

  const [botUserId, specDoc, explicitSpec] = await Promise.all([
    getSlackBotUserId(ctx.userId, orgId),
    ctx.currentDocId
      ? getDoc(memexId, ctx.currentDocId).catch(() => null)
      : Promise.resolve(null),
    footerSpec(ctx, specRef),
  ]);

  const sentBy = botUserId ? `<@${botUserId}>` : "Memex";

  let footerText: string;
  if (explicitSpec) {
    const specUrl = `${buildTenantUrl(explicitSpec.slugs)}/specs/${explicitSpec.doc.handle}`;
    footerText = `📄 From: <${specUrl}|${explicitSpec.doc.handle}>  ·  Sent via ${sentBy}`;
  } else {
    const specLine = specDoc?.docType === "spec" ? `*Spec:* ${specDoc.title} _(${specDoc.handle})_` : null;
    footerText = specLine ? `${specLine}  ·  Sent via ${sentBy}` : `Sent via ${sentBy}`;
  }

  const blocks = [
    { type: "section", text: { type: "mrkdwn", text } },
    { type: "context", elements: [{ type: "mrkdwn", text: footerText }] },
  ];
  const result = await slackClient.postMessage({ channel, text, blocks }).catch((err) => {
    if (err instanceof SlackClientError) {
      if (err.code === "reconnect_required") {
        throw new ValidationError(
          "Slack token revoked. Ask the user to reconnect at /settings/integrations.",
        );
      }
      throw new ValidationError(`Slack error (${err.code}): ${err.message}`);
    }
    throw err;
  });

  return `sent: ts=${result.ts} channel=${result.channel}`;
};

export const integrationsTools: ToolSpec[] = [
  {
    // spec-511 t-11: folded from memex__send_slack_message / memex__send_discord_message,
    // which stay reachable over MCP as aliases. The operation is chosen by
    // `destination` (the manifest's verbArg) — `channel` already names the agent
    // surface in this codebase (spec-511 c-1).
    name: "notify",
    annotations: { title: "Notify a human", readOnlyHint: false, destructiveHint: false },
    description:
      "Message a human — the AI → human handoff: pinging a teammate for input, a status update, or flagging " +
      "a decision without leaving the agent workflow (destination one of slack, discord).\n" +
      "- slack: sent as the current user via their connected Slack identity — attributed to the user, not a " +
      "bot. Requires the user to have connected Slack at /settings/integrations. `channelOrUser` is " +
      "required: a channel (`#general`, `C0123456`), a DM user ID (`U0123456`), or a display name " +
      "(`@christine` / `Christine Lee`) resolved via the workspace directory. Markdown is converted to Slack " +
      "mrkdwn; `<@U0123456>` mentions work inline. e.g. notify({ destination: 'slack', channelOrUser: " +
      "'#general', text }).\n" +
      "- discord: posted to the org's configured Discord webhook channel. Requires an org admin to have " +
      "configured a webhook at /settings/integrations. `channelOrUser` is ignored (the webhook already " +
      "encodes the channel). Standard Markdown is rendered natively. e.g. notify({ destination: " +
      "'discord', text }).\n" +
      "Pass `specRef` when sending from inside a Spec, so the message carries a link back to it.",
    schema: {
      destination: z
        .enum(["slack", "discord"])
        .describe("slack | discord — where the message goes."),
      memex: z.string().optional().describe(MEMEX_DESC),
      channelOrUser: z
        .string()
        .optional()
        .describe(
          "slack (required): a channel name (`#general`), channel ID (`C0123456`), user ID (`U0123456`), " +
            "or display name (`@christine` / `Christine Lee`). discord: ignored — the webhook encodes the channel.",
        ),
      text: z
        .string()
        .describe(
          "Message text. Markdown — **bold**, *italic*, `code`, [text](url), # headings. Converted to " +
            "mrkdwn for Slack; rendered natively by Discord.",
        ),
      specRef: z
        .string()
        .optional()
        .describe(
          "Canonical ref of the originating Spec (e.g. `mindset/main/specs/spec-N`). When provided, the " +
            "message carries a clickable link to the Spec. Always pass this when sending from inside a Spec context.",
        ),
      verbose: VERBOSE_FIELD,
    },
    // Dispatch explicitly, so no fall-through branch is a send. Both surfaces run
    // the zod schema first (spec-511 issue-5); this is the second line.
    handler: async (input, ctx) => {
      if (input.destination === "slack") {
        if (typeof input.channelOrUser !== "string" || input.channelOrUser.trim().length === 0) {
          throw new ValidationError(
            "`channelOrUser` is required for destination `slack` — a channel (#general), a user ID, or a display name.",
          );
        }
        return slackDestination(input, ctx);
      }
      if (input.destination === "discord") return discordDestination(input, ctx);
      throw new ValidationError(
        `Unknown destination ${JSON.stringify(input.destination)} for \`notify\` — use "slack" or "discord".`,
      );
    },
  },
];

