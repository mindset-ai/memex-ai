// spec-590 t-4 — a mention on a milestone's comment links to the milestone's page:
// the mention email's deep link is `<ns>/<mx>/milestones/ms-N?comment=c-M`, never the
// `docs/` fallback the comment-mentions path mapper uses for an unknown type (ac-36).

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents } from "../db/schema.js";
import { createDocDraft } from "./documents.js";
import { addComment } from "./comments.js";
import { upsertUserByEmail } from "./users.js";
import { makeTestMemex } from "./test-helpers.js";
import { addMentions } from "./comment-mentions.js";

const send = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("./email/sender.js", () => ({ getEmailSender: () => ({ send }) }));

const AC_36 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-36";

let memexId: string;
let docId: string;

beforeAll(async () => {
  memexId = await makeTestMemex();
});

afterAll(async () => {
  if (docId) await db.delete(documents).where(eq(documents.id, docId));
});

describe("mention email on a milestone comment (ac-36)", () => {
  it("deep-links to milestones/ms-N, not docs/ms-N", async () => {
    tagAc(AC_36);
    const milestone = await createDocDraft(memexId, "Quarterly launch", "The need.", "milestone");
    docId = milestone.id;
    const comment = await addComment(memexId, milestone.sections[0]!.id, "Author", "Who owns this?");
    const mentioned = await upsertUserByEmail("spec590-mention@example.com");
    const actor = await upsertUserByEmail("spec590-mention-actor@example.com");

    send.mockClear();
    await addMentions(memexId, comment.id, [mentioned.id], { actorUserId: actor.id, channel: "rest_ui" });

    expect(send).toHaveBeenCalledTimes(1);
    const message = send.mock.calls[0]![0] as { text: string; html?: string };
    const body = `${message.text}\n${message.html ?? ""}`;
    expect(body).toMatch(new RegExp(`/milestones/${milestone.handle}\\?comment=c-${comment.seq}`));
    expect(body).not.toMatch(/\/docs\/ms-\d/);
  });
});
