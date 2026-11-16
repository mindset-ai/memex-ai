// spec-622 review round 2, R6 (security N-3) — every text scripts/canary/notify.mjs posts
// is Slack-mrkdwn escaped: `&` → `&amp;`, `<` → `&lt;`, `>` → `&gt;`.
//
// WHY. Slack reads `<…>` as a control sequence: `<!channel>` pings a whole channel and
// `<https://evil|Run log>` renders a disguised link. The texts the canary and the
// partition-maintenance job post carry server response bodies, partition names, Postgres
// error lines and stderr tails — none of which this code controls. One escape at the single
// posting function covers both callers, so neither can forget it.
//
// Exercised for real: postToSlack posts to a local HTTP server standing in for the webhook,
// and the test reads the JSON that arrives — the same bytes Slack would receive.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  decideNotification,
  escapeSlackText,
  postToSlack,
  // @ts-expect-error - untyped canary build script (no .d.ts)
} from "../../../../scripts/canary/notify.mjs";
// @ts-expect-error - untyped job entrypoint script (no .d.ts)
import { runJob } from "../../../../scripts/partition-maintenance/run-job.mjs";

const AC15 = "mindset-prod/memex-building-itself/specs/spec-622/acs/ac-15";
const HOSTILE = "boom <!channel> see <https://x|y> & more";
const ESCAPED = "boom &lt;!channel&gt; see &lt;https://x|y&gt; &amp; more";

let webhook: Server;
let webhookUrl = "";
let posts: Array<{ text: string }> = [];

beforeAll(async () => {
  webhook = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      posts.push(JSON.parse(body));
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((r) => webhook.listen(0, "127.0.0.1", () => r()));
  webhookUrl = `http://127.0.0.1:${(webhook.address() as AddressInfo).port}/hook`;
});
afterAll(async () => {
  await new Promise<void>((r) => webhook.close(() => r()));
});
beforeEach(() => {
  posts = [];
});

/** No unescaped control-sequence character survives anywhere in a posted text. */
function expectNoControlSequences(text: string) {
  expect(text).not.toMatch(/[<>]/);
  // Every `&` is the start of one of the three entities, never a bare ampersand.
  expect(text.replace(/&(amp|lt|gt);/g, "")).not.toContain("&");
}

describe("spec-622 R6: Slack mrkdwn escaping in notify.mjs", () => {
  it("escapes &, < and > (ampersand first, so nothing is double-escaped)", () => {
    tagAc(AC15);
    expect(escapeSlackText(HOSTILE)).toBe(ESCAPED);
    expect(escapeSlackText("a && b <= c >> d")).toBe("a &amp;&amp; b &lt;= c &gt;&gt; d");
    expect(escapeSlackText("plain *bold* `code` _it_")).toBe("plain *bold* `code` _it_");
  });

  it("postToSlack sends the escaped text — a <!channel> in a payload cannot ping anyone", async () => {
    tagAc(AC15);
    expect(await postToSlack(webhookUrl, HOSTILE)).toBe(true);
    expect(posts).toHaveLength(1);
    expect(posts[0].text).toBe(ESCAPED);
    expectNoControlSequences(posts[0].text);
  });

  it("the canary's claxon escapes a hostile probe detail and body, and still carries the run log URL", async () => {
    tagAc(AC15);
    const summary = {
      env: "prod",
      ok: false,
      results: {
        partitions: { ok: false, detail: "GET /api/ops → 500 <!channel>", body: '<https://x|y> {"error":"a&b"}' },
      },
    };
    const { decision, text } = decideNotification({
      summary,
      prevStatus: "red",
      host: "memex.ai",
      verbose: false,
      runUrl: "https://console.cloud.google.com/run/jobs?project=p&x=1",
    });
    expect(decision).toBe("claxon");
    await postToSlack(webhookUrl, text);
    const posted = posts[0].text;
    expectNoControlSequences(posted);
    expect(posted).toContain("&lt;!channel&gt;");
    expect(posted).toContain("&lt;https://x|y&gt;");
    // The run log stays reachable as a plain URL Slack auto-links; its `&` is escaped too.
    expect(posted).toContain("https://console.cloud.google.com/run/jobs?project=p&amp;x=1");
  });

  it("the partition-maintenance job's final-failure alert goes through the same escape", async () => {
    tagAc(AC15);
    const out = await runJob({
      env: {
        MAINT_ENV: "prod",
        MAX_RETRIES: "2",
        CLOUD_RUN_TASK_ATTEMPT: "2",
        CLOUD_RUN_EXECUTION: "memex-partition-maintenance-esc01",
        DB_IAM_USER: "partition-maint-job@memex-ai-prod.iam",
        CLOUDSQL_CONNECTION_NAME: "memex-ai-prod:us-east4:memex-prod",
        SLACK_WEBHOOK_PROD: webhookUrl,
        SLACK_WEBHOOK_INT: "http://127.0.0.1:1/never",
      },
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ access_token: "tok", expires_in: 3599 }) }),
      spawnScript: async () => ({
        code: 1,
        stdout: '{"ok":false,"skipped":[{"name":"test_events_20261108","reason":"<!channel>"}]}\n',
        stderr: "Error: relation <https://x|y> & friends\n",
      }),
      log: () => {},
    });
    expect(out.posted).toBe(true);
    expect(posts).toHaveLength(1);
    const posted = posts[0].text;
    expectNoControlSequences(posted);
    expect(posted).toContain("&lt;!channel&gt;");
    expect(posted).toContain("&lt;https://x|y&gt; &amp; friends");
  });
});
