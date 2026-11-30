-- Consent given once in Settings (or from the chat's confirmation): new cloud
-- conversations start with tools on. Off by default; per-conversation consent
-- still applies when it is off.

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "cloud_tools" BOOLEAN NOT NULL DEFAULT false;
