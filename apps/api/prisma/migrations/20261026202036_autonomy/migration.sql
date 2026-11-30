-- Autonomy: per-user settings to auto-save learned memories and auto-create new
-- tasks/reminders (recorded as approved by the system, `auto_approved`), and the
-- user's Undo of such a change (status `undone`, event `undone`).

-- AlterEnum
ALTER TYPE "action_event_type" ADD VALUE 'undone';

-- AlterEnum
ALTER TYPE "action_status" ADD VALUE 'undone';

-- AlterTable
ALTER TABLE "actions" ADD COLUMN     "auto_approved" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "auto_create_plans" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "auto_save_memories" BOOLEAN NOT NULL DEFAULT true;

-- Finished actions stay immutable, with one exception: an automatically applied
-- change may be undone by its owner (succeeded -> undone, nothing else changes).
CREATE OR REPLACE FUNCTION "actions_guard_update"() RETURNS trigger AS $$
BEGIN
  IF OLD."status" <> 'pending_approval' THEN
    IF OLD."status" = 'succeeded' AND NEW."status"::text = 'undone' AND OLD."auto_approved"
       AND ROW(NEW."id", NEW."user_id", NEW."tool", NEW."tool_version", NEW."risk", NEW."args_hash",
               NEW."resource_hash", NEW."conversation_id", NEW."message_id", NEW."effects",
               NEW."result", NEW."error_code", NEW."auto_approved", NEW."created_at",
               NEW."expires_at", NEW."decided_at", NEW."executed_at")
           IS NOT DISTINCT FROM
           ROW(OLD."id", OLD."user_id", OLD."tool", OLD."tool_version", OLD."risk", OLD."args_hash",
               OLD."resource_hash", OLD."conversation_id", OLD."message_id", OLD."effects",
               OLD."result", OLD."error_code", OLD."auto_approved", OLD."created_at",
               OLD."expires_at", OLD."decided_at", OLD."executed_at") THEN
      RETURN NEW;
    END IF;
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
