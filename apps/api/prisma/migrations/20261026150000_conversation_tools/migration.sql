-- M5: per-conversation tools switch (off by default; existing conversations keep tools off).
-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "tools_enabled" BOOLEAN NOT NULL DEFAULT false;

