-- Wipes application data in the E2E test database. The guard runs on the
-- database server itself, so this script cannot empty a non-test database even
-- if it were pointed at one by mistake.
DO $$
BEGIN
  IF current_database() NOT LIKE '%\_test' THEN
    RAISE EXCEPTION 'Refusing to reset database "%": not a test database', current_database();
  END IF;
END
$$;

TRUNCATE TABLE "action_events", "actions", "notifications", "reminders", "tasks", "goals", "memory_usages", "memories", "messages", "conversations", "sessions", "users" RESTART IDENTITY CASCADE;
