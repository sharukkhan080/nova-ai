-- Calendar subscriptions (iCal/ICS addresses) and their synced event occurrences.
-- The address is a secret: the API returns only its host and never logs it.

-- CreateTable
CREATE TABLE "calendar_sources" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "label" VARCHAR(80) NOT NULL,
    "url" VARCHAR(2048) NOT NULL,
    "host" VARCHAR(255) NOT NULL,
    "last_synced_at" TIMESTAMPTZ(3),
    "last_error" VARCHAR(200),
    "event_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "calendar_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_events" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "uid" VARCHAR(255) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "location" VARCHAR(200),
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "all_day" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "calendar_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "calendar_sources_user_id_idx" ON "calendar_sources"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_sources_id_user_id_key" ON "calendar_sources"("id", "user_id");

-- CreateIndex
CREATE INDEX "calendar_events_user_id_starts_at_idx" ON "calendar_events"("user_id", "starts_at");

-- CreateIndex
CREATE INDEX "calendar_events_source_id_idx" ON "calendar_events"("source_id");

-- AddForeignKey
ALTER TABLE "calendar_sources" ADD CONSTRAINT "calendar_sources_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_source_id_user_id_fkey" FOREIGN KEY ("source_id", "user_id") REFERENCES "calendar_sources"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- An event never ends before it starts.
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_time_order" CHECK ("ends_at" >= "starts_at");
