-- CreateEnum
CREATE TYPE "goal_status" AS ENUM ('active', 'completed', 'archived');

-- CreateEnum
CREATE TYPE "task_status" AS ENUM ('todo', 'in_progress', 'done');

-- CreateEnum
CREATE TYPE "priority" AS ENUM ('low', 'medium', 'high');

-- CreateEnum
CREATE TYPE "task_source" AS ENUM ('manual', 'suggestion');

-- CreateEnum
CREATE TYPE "reminder_status" AS ENUM ('active', 'completed', 'cancelled');

-- CreateEnum
CREATE TYPE "recurrence" AS ENUM ('none', 'daily', 'weekdays', 'weekly', 'monthly');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "timezone" VARCHAR(64) NOT NULL DEFAULT 'UTC';

-- CreateTable
CREATE TABLE "goals" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" VARCHAR(2000) NOT NULL DEFAULT '',
    "status" "goal_status" NOT NULL DEFAULT 'active',
    "priority" "priority" NOT NULL DEFAULT 'medium',
    "target_date" DATE,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "goals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tasks" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "goal_id" UUID,
    "title" VARCHAR(200) NOT NULL,
    "notes" VARCHAR(2000) NOT NULL DEFAULT '',
    "status" "task_status" NOT NULL DEFAULT 'todo',
    "priority" "priority" NOT NULL DEFAULT 'medium',
    "due_date" DATE,
    "source" "task_source" NOT NULL DEFAULT 'manual',
    "source_conversation_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reminders" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "notes" VARCHAR(2000) NOT NULL DEFAULT '',
    "status" "reminder_status" NOT NULL DEFAULT 'active',
    "recurrence" "recurrence" NOT NULL DEFAULT 'none',
    "anchor_date" DATE NOT NULL,
    "local_time" CHAR(5) NOT NULL,
    "timezone" VARCHAR(64) NOT NULL,
    "next_due_at" TIMESTAMPTZ(3),
    "last_fired_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "reminders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "reminder_id" UUID NOT NULL,
    "occurrence_at" TIMESTAMPTZ(3) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "late" BOOLEAN NOT NULL DEFAULT false,
    "skipped_occurrences" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMPTZ(3),

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "goals_user_id_status_idx" ON "goals"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "goals_id_user_id_key" ON "goals"("id", "user_id");

-- CreateIndex
CREATE INDEX "tasks_user_id_status_due_date_idx" ON "tasks"("user_id", "status", "due_date");

-- CreateIndex
CREATE INDEX "tasks_goal_id_idx" ON "tasks"("goal_id");

-- CreateIndex
CREATE INDEX "reminders_user_id_status_idx" ON "reminders"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "reminders_id_user_id_key" ON "reminders"("id", "user_id");

-- CreateIndex
CREATE INDEX "notifications_user_id_read_at_created_at_idx" ON "notifications"("user_id", "read_at", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "notifications_reminder_id_occurrence_at_key" ON "notifications"("reminder_id", "occurrence_at");

-- AddForeignKey
ALTER TABLE "goals" ADD CONSTRAINT "goals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_goal_id_user_id_fkey" FOREIGN KEY ("goal_id", "user_id") REFERENCES "goals"("id", "user_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_reminder_id_user_id_fkey" FOREIGN KEY ("reminder_id", "user_id") REFERENCES "reminders"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Completion timestamps are consistent with status.
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_completed_chk"
  CHECK (("status" = 'done') = ("completed_at" IS NOT NULL));
ALTER TABLE "goals" ADD CONSTRAINT "goals_completed_chk"
  CHECK (("status" = 'completed') = ("completed_at" IS NOT NULL));
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_title_chk" CHECK (char_length(btrim("title")) > 0);
ALTER TABLE "goals" ADD CONSTRAINT "goals_title_chk" CHECK (char_length(btrim("title")) > 0);

-- Reminders: well-formed wall-clock time, and only active reminders can be scheduled.
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_local_time_chk"
  CHECK ("local_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_schedule_chk"
  CHECK ("status" = 'active' OR "next_due_at" IS NULL);
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_title_chk" CHECK (char_length(btrim("title")) > 0);

-- The scheduler's work queue: active reminders ordered by due time.
CREATE INDEX "reminders_due_idx" ON "reminders" ("next_due_at")
  WHERE "status" = 'active' AND "next_due_at" IS NOT NULL;

-- Task provenance may only point at the owner's own conversation.
CREATE FUNCTION "tasks_enforce_source_owner"() RETURNS trigger AS $$
BEGIN
  IF NEW."source_conversation_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "conversations" c
    WHERE c."id" = NEW."source_conversation_id" AND c."user_id" = NEW."user_id"
  ) THEN
    RAISE EXCEPTION 'source conversation does not belong to the task owner'
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "tasks_enforce_source_owner"
  BEFORE INSERT ON "tasks"
  FOR EACH ROW EXECUTE FUNCTION "tasks_enforce_source_owner"();
