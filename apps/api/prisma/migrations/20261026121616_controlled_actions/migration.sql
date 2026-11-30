-- CreateEnum
CREATE TYPE "action_status" AS ENUM ('pending_approval', 'succeeded', 'failed', 'rejected', 'expired');

-- CreateEnum
CREATE TYPE "action_risk" AS ENUM ('read', 'write', 'bulk');

-- CreateEnum
CREATE TYPE "action_event_type" AS ENUM ('requested', 'approved', 'rejected', 'expired', 'succeeded', 'failed', 'attempt_failed');

-- CreateEnum
CREATE TYPE "action_actor" AS ENUM ('user', 'model', 'system');

-- CreateTable
CREATE TABLE "actions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "conversation_id" UUID,
    "message_id" UUID,
    "tool" VARCHAR(64) NOT NULL,
    "tool_version" INTEGER NOT NULL,
    "risk" "action_risk" NOT NULL,
    "status" "action_status" NOT NULL,
    "args" JSONB,
    "args_hash" CHAR(64) NOT NULL,
    "resource_hash" CHAR(64),
    "effects" JSONB NOT NULL,
    "result" JSONB,
    "error_code" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3),
    "decided_at" TIMESTAMPTZ(3),
    "executed_at" TIMESTAMPTZ(3),

    CONSTRAINT "actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "action_events" (
    "id" UUID NOT NULL,
    "action_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" "action_event_type" NOT NULL,
    "actor" "action_actor" NOT NULL,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "action_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "actions_user_id_created_at_idx" ON "actions"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "actions_conversation_id_idx" ON "actions"("conversation_id");

-- CreateIndex
CREATE UNIQUE INDEX "actions_id_user_id_key" ON "actions"("id", "user_id");

-- CreateIndex
CREATE INDEX "action_events_action_id_at_idx" ON "action_events"("action_id", "at");

-- AddForeignKey
ALTER TABLE "actions" ADD CONSTRAINT "actions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "action_events" ADD CONSTRAINT "action_events_action_id_user_id_fkey" FOREIGN KEY ("action_id", "user_id") REFERENCES "actions"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Arguments exist exactly while an action awaits approval: they are cleared in the
-- same statement that finishes it. There is no intermediate status, so every
-- committed row and every statement satisfies this.
ALTER TABLE "actions" ADD CONSTRAINT "actions_args_only_while_pending_chk"
  CHECK (("status" = 'pending_approval') = ("args" IS NOT NULL));

-- Only writes wait for approval; reads are recorded already finished.
ALTER TABLE "actions" ADD CONSTRAINT "actions_pending_risk_chk"
  CHECK ("status" <> 'pending_approval' OR "risk" IN ('write', 'bulk'));

ALTER TABLE "actions" ADD CONSTRAINT "actions_pending_expiry_chk"
  CHECK ("status" <> 'pending_approval' OR "expires_at" IS NOT NULL);

-- State machine: only pending -> finished, and a finished action never changes.
-- Identity and approval-binding columns are immutable.
CREATE FUNCTION "actions_guard_update"() RETURNS trigger AS $$
BEGIN
  IF OLD."status" <> 'pending_approval' THEN
    RAISE EXCEPTION 'action % is finished and cannot change', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" = 'pending_approval' THEN
    RAISE EXCEPTION 'a pending action can only be finished' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."user_id" <> OLD."user_id" OR NEW."tool" <> OLD."tool"
     OR NEW."tool_version" <> OLD."tool_version" OR NEW."risk" <> OLD."risk"
     OR NEW."args_hash" <> OLD."args_hash"
     OR NEW."resource_hash" IS DISTINCT FROM OLD."resource_hash"
     OR NEW."conversation_id" IS DISTINCT FROM OLD."conversation_id"
     OR NEW."message_id" IS DISTINCT FROM OLD."message_id"
     OR NEW."effects" <> OLD."effects" OR NEW."created_at" <> OLD."created_at"
     OR NEW."expires_at" IS DISTINCT FROM OLD."expires_at" THEN
    RAISE EXCEPTION 'action identity and approval binding are immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "actions_guard_update" BEFORE UPDATE ON "actions"
  FOR EACH ROW EXECUTE FUNCTION "actions_guard_update"();

-- Append-only audit. Rows may only disappear through the cascade from deleting the
-- user (foreign-key cascade actions run at pg_trigger_depth() = 2; a direct DELETE
-- runs at depth 1 — verified on this PostgreSQL version). A refused direct delete of
-- an action aborts the statement before its events are cascaded.
CREATE FUNCTION "audit_forbid_direct_delete"() RETURNS trigger AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION '% rows are part of the audit trail and cannot be deleted', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION "audit_forbid_update"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "actions_forbid_direct_delete" BEFORE DELETE ON "actions"
  FOR EACH ROW EXECUTE FUNCTION "audit_forbid_direct_delete"();
CREATE TRIGGER "action_events_forbid_direct_delete" BEFORE DELETE ON "action_events"
  FOR EACH ROW EXECUTE FUNCTION "audit_forbid_direct_delete"();
CREATE TRIGGER "action_events_forbid_update" BEFORE UPDATE ON "action_events"
  FOR EACH ROW EXECUTE FUNCTION "audit_forbid_update"();

-- The requesting conversation/message must be the owner's (checked when recorded;
-- no FK so the audit survives deleting the conversation).
CREATE FUNCTION "actions_enforce_owner"() RETURNS trigger AS $$
BEGIN
  IF NEW."conversation_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "conversations" c WHERE c."id" = NEW."conversation_id" AND c."user_id" = NEW."user_id"
  ) THEN
    RAISE EXCEPTION 'conversation does not belong to the action owner' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW."message_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "messages" m WHERE m."id" = NEW."message_id" AND m."user_id" = NEW."user_id"
  ) THEN
    RAISE EXCEPTION 'message does not belong to the action owner' USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "actions_enforce_owner" BEFORE INSERT ON "actions"
  FOR EACH ROW EXECUTE FUNCTION "actions_enforce_owner"();

-- The expiry sweep's queue.
CREATE INDEX "actions_pending_expiry_idx" ON "actions" ("expires_at") WHERE "status" = 'pending_approval';
