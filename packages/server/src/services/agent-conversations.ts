// spec-585 t-5 (dec-5): the Mindset agent conversation pointer — which Mindset
// conversation a user resumes with an agent about a subject.
//
// Every call is keyed on the signed-in user: no function here can read or write
// another user's pointer, whatever the caller passes (per-user isolation; RLS adds
// the tenant boundary [per std-36]). Writes go through mutate(), silent — no UI
// subscriber refetches a pointer [per std-8 silent-allowed].
import { and, eq } from "drizzle-orm";
import { db } from "../db/connection.js";
import { agentConversations } from "../db/schema.js";
import { mutate, type RequestCtx } from "./mutate.js";

export interface PointerKey {
  memexId: string;
  userId: string;
  agentHandle: string;
  subjectRef: string;
}

const where = (k: PointerKey) =>
  and(
    eq(agentConversations.memexId, k.memexId),
    eq(agentConversations.userId, k.userId),
    eq(agentConversations.agentHandle, k.agentHandle),
    eq(agentConversations.subjectRef, k.subjectRef),
  );

export async function getAgentConversation(k: PointerKey): Promise<string | null> {
  const [row] = await db
    .select({ conversationId: agentConversations.conversationId })
    .from(agentConversations)
    .where(where(k))
    .limit(1);
  return row?.conversationId ?? null;
}

/** Store the id the element announced — including a replacement (the supplied id was
 *  discarded, or the user switched) — in one atomic upsert [per std-39]. */
export async function setAgentConversation(ctx: RequestCtx, k: PointerKey, conversationId: string): Promise<void> {
  await mutate(
    ctx,
    { memexId: k.memexId, entity: "agent_conversation", action: "updated" },
    () =>
      db
        .insert(agentConversations)
        .values({ ...k, conversationId })
        .onConflictDoUpdate({
          target: [
            agentConversations.memexId,
            agentConversations.userId,
            agentConversations.agentHandle,
            agentConversations.subjectRef,
          ],
          set: { conversationId, at: new Date() },
        }),
    { silent: true },
  );
}

/** Clear: forget the pointer, so the next mount starts a fresh conversation. */
export async function clearAgentConversation(ctx: RequestCtx, k: PointerKey): Promise<void> {
  await mutate(
    ctx,
    { memexId: k.memexId, entity: "agent_conversation", action: "deleted" },
    () => db.delete(agentConversations).where(where(k)),
    { silent: true },
  );
}
