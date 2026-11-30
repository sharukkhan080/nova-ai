-- Long-term recall: local embeddings of what the user said, conversation summaries
-- and approved memories; plus the "idea" memory category.

-- CreateEnum
CREATE TYPE "recall_kind" AS ENUM ('message', 'summary', 'memory');

-- AlterEnum
ALTER TYPE "memory_category" ADD VALUE 'idea';

-- CreateTable
CREATE TABLE "recall_items" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "recall_kind" NOT NULL,
    "source_id" UUID NOT NULL,
    "conversation_id" UUID,
    "local_only" BOOLEAN NOT NULL,
    "text" VARCHAR(2000) NOT NULL,
    "embedding" DOUBLE PRECISION[],
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recall_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "recall_items_user_id_created_at_idx" ON "recall_items"("user_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "recall_items_kind_source_id_key" ON "recall_items"("kind", "source_id");

-- AddForeignKey
ALTER TABLE "recall_items" ADD CONSTRAINT "recall_items_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recall_items" ADD CONSTRAINT "recall_items_conversation_id_user_id_fkey" FOREIGN KEY ("conversation_id", "user_id") REFERENCES "conversations"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A memory that is deleted, edited, rejected or re-scoped stops being recallable at
-- once; the indexer re-adds it (with its new text and scope) only while it is approved.
CREATE FUNCTION "recall_forget_memory"() RETURNS trigger AS $$
BEGIN
  DELETE FROM "recall_items" WHERE "kind" = 'memory' AND "source_id" = OLD."id";
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "memories_recall_forget_delete" AFTER DELETE ON "memories"
  FOR EACH ROW EXECUTE FUNCTION "recall_forget_memory"();
CREATE TRIGGER "memories_recall_forget_update" AFTER UPDATE OF "content", "status", "scope" ON "memories"
  FOR EACH ROW EXECUTE FUNCTION "recall_forget_memory"();
