-- MCP connections that sign in through the browser (OAuth 2.1 with PKCE and
-- dynamic client registration, e.g. a company's SSO), instead of a pasted token.
-- The client registration, tokens and in-flight PKCE state are stored encrypted.

-- AlterTable
ALTER TABLE "mcp_servers" ADD COLUMN     "oauth" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "oauth_secret" TEXT;
