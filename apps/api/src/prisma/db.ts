import type { Prisma } from '../generated/prisma/client.js';

/**
 * A Prisma client or an interactive transaction. Service functions that take a
 * `Db` can run on their own or inside a caller's transaction (e.g. approving
 * an action), so the write and the caller's bookkeeping commit together.
 */
export type Db = Prisma.TransactionClient;
