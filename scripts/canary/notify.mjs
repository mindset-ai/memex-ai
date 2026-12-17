#!/usr/bin/env node
// spec-243: canary → Slack notifier.
//
// The DECISION (whether this run's outcome warrants a message, and which one)
// is a pure function — `decideNotification` — so it's unit-testable. The Cloud
// Run job (run-job.mjs) feeds it a normalized `prevStatus` read from a GCS state
// object.
//
// Decision table (dec-4: alert on 2 consecutive failures; single blips silent):
//   this run RED   + prev RED/none/unknown → claxon
//   this run RED   + prev GREEN            → silent (the blip allowance)
//   this run GREEN + prev RED              → all-clear
//   this run GREEN + prev GREEN/none       → silent, unless verbose
//
// On the very first run (prev 'none') a red alerts immediately: better one
// early claxon than a silent broken start.

// spec-622 R6 (security N-3): Slack mrkdwn escaping. Slack reads `<…>` as a control
// sequence — `<!channel>` pings a channel, `<https://evil|label>` disguises a link — and
// the texts posted here carry server response bodies, partition names, Postgres errors
// and stderr tails this code does not control. Ampersand first, so the entities the
// other two produce are not escaped twice.
export function escapeSlackText(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function failureLines(results) {
  return Object.entries(results)
    .filter(([, r]) => !r.ok)
    .map(([name, r]) => `• *${name}*: ${r.detail}${r.body ? `\n  > ${r.body}` : ""}`)
    .join("\n");
}

function greenList(results) {
  return Object.keys(results)
    .map((name) => `${name} ✓`)
    .join(", ");
}

// prevStatus ∈ 'red' | 'green' | 'none' | 'unknown'
// returns { decision: 'claxon'|'all-clear'|'verbose'|'silent', text: string|null }
export function decideNotification({ summary, prevStatus, host, verbose, runUrl }) {
  // A plain URL, which Slack auto-links: every posted text is escaped (postToSlack), so
  // a `<url|label>` link written here would arrive as literal text.
  const logs = runUrl ? ` Run log: ${runUrl}` : "";
  if (!summary.ok) {
    const consecutive =
      prevStatus === "red" || prevStatus === "none" || prevStatus === "unknown";
    if (!consecutive) {
      return { decision: "silent", text: null };
    }
    return {
      decision: "claxon",
      text:
        `🚨 *CANARY RED — ${host}* 🚨\n` +
        `${failureLines(summary.results)}\n` +
        `Second consecutive failure (previous: ${prevStatus}).${logs}`,
    };
  }
  if (prevStatus === "red") {
    return {
      decision: "all-clear",
      text: `✅ *All clear — ${host}*: canary is green again.${logs}`,
    };
  }
  if (verbose) {
    return {
      decision: "verbose",
      text: `✅ canary green on ${host}: ${greenList(summary.results)}. _(verbose mode — disable CANARY_VERBOSE to silence)_`,
    };
  }
  return { decision: "silent", text: null };
}

// The status to persist for next time.
export function statusFromSummary(summary) {
  return summary.ok ? "green" : "red";
}

// The ONE function that posts to Slack, for the canary (run-job.mjs) and the
// partition-maintenance job alike. It escapes the whole text, so no caller
// can post an unescaped control sequence and none has to remember to.
export async function postToSlack(webhook, text) {
  if (!webhook) {
    console.error("[canary-notify] SLACK_WEBHOOK not set — cannot deliver:\n" + text);
    return false;
  }
  const res = await fetch(webhook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: escapeSlackText(text) }),
  });
  if (!res.ok) {
    console.error(`[canary-notify] Slack webhook returned ${res.status}`);
    return false;
  }
  console.error("[canary-notify] posted to Slack");
  return true;
}
