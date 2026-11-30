-- MCP connections: per-user servers whose tools NOVA can use. Tokens are
-- encrypted by the API (AES-256-GCM) and never returned or logged.

-- CreateTable
CREATE TABLE "mcp_servers" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" VARCHAR(40) NOT NULL,
    "url" VARCHAR(2048) NOT NULL,
    "host" VARCHAR(255) NOT NULL,
    "token_secret" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "allow_in_local" BOOLEAN NOT NULL DEFAULT false,
    "tool_count" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(200),
    "checked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "mcp_servers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mcp_servers_id_user_id_key" ON "mcp_servers"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "mcp_servers_user_id_name_key" ON "mcp_servers"("user_id", "name");

-- AddForeignKey
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
