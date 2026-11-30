-- CreateEnum
CREATE TYPE "memory_category" AS ENUM ('fact', 'preference', 'goal', 'context');

-- CreateEnum
CREATE TYPE "memory_status" AS ENUM ('pending', 'approved', 'rejected');

-- CreateEnum
CREATE TYPE "memory_source" AS ENUM ('suggestion', 'manual');

-- CreateEnum
CREATE TYPE "memory_scope" AS ENUM ('local_only', 'any');

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "use_memories" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "memories" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "content" VARCHAR(300) NOT NULL,
    "normalized_content" VARCHAR(300) NOT NULL,
    "category" "memory_category" NOT NULL,
    "status" "memory_status" NOT NULL,
    "source" "memory_source" NOT NULL,
    "scope" "memory_scope" NOT NULL,
    "source_conversation_id" UUID,
    "source_title" VARCHAR(120),
    "conflicts_with_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "decided_at" TIMESTAMPTZ(3),

    CONSTRAINT "memories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "memory_usages" (
    "message_id" UUID NOT NULL,
    "memory_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memory_usages_pkey" PRIMARY KEY ("message_id","memory_id")
);

-- CreateIndex
CREATE INDEX "memories_user_id_status_updated_at_idx" ON "memories"("user_id", "status", "updated_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "memories_id_user_id_key" ON "memories"("id", "user_id");

-- CreateIndex
CREATE INDEX "memory_usages_memory_id_idx" ON "memory_usages"("memory_id");

-- CreateIndex
CREATE UNIQUE INDEX "messages_id_user_id_key" ON "messages"("id", "user_id");

-- AddForeignKey
ALTER TABLE "memories" ADD CONSTRAINT "memories_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memory_usages" ADD CONSTRAINT "memory_usages_message_id_user_id_fkey" FOREIGN KEY ("message_id", "user_id") REFERENCES "messages"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memory_usages" ADD CONSTRAINT "memory_usages_memory_id_user_id_fkey" FOREIGN KEY ("memory_id", "user_id") REFERENCES "memories"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- No two live memories (pending or approved) of a user may say the same thing.
-- Rejected ones are kept separately so the same suggestion is not proposed again.
CREATE UNIQUE INDEX "memories_user_live_content_key"
  ON "memories" ("user_id", "normalized_content") WHERE "status" IN ('pending', 'approved');

-- Memories are single short lines (they are embedded in prompts as list items).
ALTER TABLE "memories" ADD CONSTRAINT "memories_content_chk"
  CHECK (char_length(btrim("content")) >= 3 AND "content" !~ '[\r\n]' AND "normalized_content" <> '');

-- Provenance and conflict references may only point at the same user's rows.
CREATE FUNCTION "memories_enforce_owner"() RETURNS trigger AS $$
BEGIN
  IF NEW."source_conversation_id" IS NOT NULL AND TG_OP = 'INSERT' AND NOT EXISTS (
    SELECT 1 FROM "conversations" c
    WHERE c."id" = NEW."source_conversation_id" AND c."user_id" = NEW."user_id"
  ) THEN
    RAISE EXCEPTION 'source conversation does not belong to the memory owner'
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW."conflicts_with_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "memories" m
    WHERE m."id" = NEW."conflicts_with_id" AND m."user_id" = NEW."user_id"
  ) THEN
    RAISE EXCEPTION 'conflicting memory does not belong to the memory owner'
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "memories_enforce_owner"
  BEFORE INSERT OR UPDATE OF "source_conversation_id", "conflicts_with_id", "user_id" ON "memories"
  FOR EACH ROW EXECUTE FUNCTION "memories_enforce_owner"();
