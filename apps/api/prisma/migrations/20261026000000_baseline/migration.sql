-- Baseline migration for NOVA (M0).
--
-- M0 defines no domain tables yet. This migration establishes Prisma's migration
-- history (_prisma_migrations) so every later schema change is applied as a
-- versioned, reviewable migration on top of it.
SELECT 1;
