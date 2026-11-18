-- spec-585 t-5 (dec-5, std-11 cl-9): the Mindset agent conversation pointer.
--
-- WHAT IT HOLDS. The only conversation state Memex keeps for its in-app agents now
-- that they run on Mindset: one row per (memex, user, agent handle, subject) naming
-- the Mindset conversation id the `<mindset-agent>` element announced, so the user
-- resumes that thread next visit. Mindset holds the conversation itself. The id is a
-- correlation key, not a credential — Mindset refuses another user's id.
--
-- TENANCY [per std-36]. RLS ENABLE (never FORCE) with the standard memex_id policy;
-- runWithMemexId sets the GUC. Per-USER isolation inside a Memex is the service's:
-- every read and write is keyed on the signed-in user (services/agent-conversations.ts).
--
-- GROWTH AND COST [per std-39]. Bounded: at most one row per user per agent per
-- subject. Every write is a single INSERT … ON CONFLICT DO UPDATE on the unique key,
-- and only when the element announces a NEW id (first completed turn, a discard, a
-- switch) — never per message. Clear deletes the row. Reads are one index lookup on
-- the unique key. Users and Memexes cascade.
--
-- The legacy `conversations` / `messages` tables are retired by spec-585 t-8 and
-- dropped in a later migration after their retention window.
CREATE TABLE IF NOT EXISTS "agent_conversations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "memex_id" uuid NOT NULL REFERENCES "memexes"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "agent_handle" text NOT NULL,
  "subject_ref" text NOT NULL,
  "conversation_id" text NOT NULL,
  "at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "agent_conversations_subject_unique" UNIQUE ("memex_id", "user_id", "agent_handle", "subject_ref")
);
--> statement-breakpoint
ALTER TABLE "agent_conversations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'agent_conversations' AND policyname = 'agent_conversations_memex_isolation'
  ) THEN
    CREATE POLICY agent_conversations_memex_isolation ON agent_conversations
      USING (
        nullif(current_setting('app.memex_id', true), '') IS NOT NULL
        AND memex_id = current_setting('app.memex_id', true)::uuid
      )
      WITH CHECK (
        nullif(current_setting('app.memex_id', true), '') IS NOT NULL
        AND memex_id = current_setting('app.memex_id', true)::uuid
      );
  END IF;
END $$;
--> statement-breakpoint
-- 0081's ALTER DEFAULT PRIVILEGES already covers tables created afterwards; grant
-- explicitly anyway, mirroring 0100 / 0105 / 0152, so the runtime role's access never
-- depends on which role ran the migration.
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_conversations TO memex_app;
