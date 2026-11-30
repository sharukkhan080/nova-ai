-- CreateEnum
CREATE TYPE "privacy_mode" AS ENUM ('local_only', 'cloud_allowed');

-- CreateEnum
CREATE TYPE "message_role" AS ENUM ('user', 'assistant');

-- CreateEnum
CREATE TYPE "message_status" AS ENUM ('streaming', 'complete', 'cancelled', 'error', 'interrupted');

-- CreateTable
CREATE TABLE "conversations" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "privacy_mode" "privacy_mode" NOT NULL,
    "provider" VARCHAR(32) NOT NULL,
    "model" VARCHAR(128) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" UUID NOT NULL,
    "seq" SERIAL NOT NULL,
    "conversation_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "message_role" NOT NULL,
    "content" TEXT NOT NULL,
    "status" "message_status" NOT NULL,
    "provider" VARCHAR(32),
    "model" VARCHAR(128),
    "served_model" VARCHAR(128),
    "stop_reason" VARCHAR(32),
    "error_code" VARCHAR(64),
    "client_message_id" UUID,
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "conversations_user_id_updated_at_idx" ON "conversations"("user_id", "updated_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "conversations_id_user_id_key" ON "conversations"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "messages_seq_key" ON "messages"("seq");

-- CreateIndex
CREATE INDEX "messages_conversation_id_seq_idx" ON "messages"("conversation_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "messages_conversation_id_client_message_id_key" ON "messages"("conversation_id", "client_message_id");

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_user_id_fkey" FOREIGN KEY ("conversation_id", "user_id") REFERENCES "conversations"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Privacy boundary, enforced by the database as well as the API: a local-only
-- conversation can only reference a local provider. Adding a new local provider
-- requires a migration that extends this list (a deliberate, reviewable step).
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_local_only_provider_chk"
  CHECK ("privacy_mode" <> 'local_only' OR "provider" IN ('ollama'));

-- Assistant messages record the provider that generated them; for a local-only
-- conversation that provider must also be local.
CREATE FUNCTION "messages_enforce_privacy"() RETURNS trigger AS $$
BEGIN
  IF NEW."provider" IS NOT NULL AND NEW."provider" NOT IN ('ollama') AND EXISTS (
    SELECT 1 FROM "conversations" c
    WHERE c."id" = NEW."conversation_id" AND c."privacy_mode" = 'local_only'
  ) THEN
    RAISE EXCEPTION 'cloud provider "%" not allowed in a local-only conversation', NEW."provider"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "messages_enforce_privacy"
  BEFORE INSERT OR UPDATE OF "provider" ON "messages"
  FOR EACH ROW EXECUTE FUNCTION "messages_enforce_privacy"();

-- At most one reply may be generating per conversation, even under concurrent requests.
CREATE UNIQUE INDEX "messages_one_streaming_per_conversation"
  ON "messages" ("conversation_id") WHERE "status" = 'streaming';

-- User messages never carry provider details; content is bounded.
ALTER TABLE "messages" ADD CONSTRAINT "messages_user_role_no_provider_chk"
  CHECK ("role" = 'assistant' OR ("provider" IS NULL AND "model" IS NULL));
