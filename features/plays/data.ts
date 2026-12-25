import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as schema from '@/db/schema';

export type PlaysDb = PgDatabase<PgQueryResultHKT, typeof schema>;

const { books, bookPlays, bookPlayLimits } = schema;

/**
 * Plays of one book counted per address and day. The browser reports once a day, so this only
 * leaves room for a household or an office behind one address, and stops a script from
 * pushing a book up the list.
 */
export const MAX_PLAYS_PER_ADDRESS = 5;

export type PlayOutcome = 'counted' | 'limited' | 'unknown_book';

/** Counts one play of a live book, unless the address has used up its share for today. */
export async function recordPlay(
  db: PlaysDb,
  { bookId, day, addressKey }: { bookId: string; day: string; addressKey: string },
): Promise<PlayOutcome> {
  return db.transaction(async (tx) => {
    const [book] = await tx
      .select({ id: books.id })
      .from(books)
      .where(and(eq(books.id, bookId), eq(books.status, 'published'), isNull(books.deletedAt)));
    if (!book) return 'unknown_book';

    // One statement checks and takes a place, so simultaneous requests cannot pass the limit.
    const taken = await tx
      .insert(bookPlayLimits)
      .values({ day, addressKey, bookId, plays: 1 })
      .onConflictDoUpdate({
        target: [bookPlayLimits.day, bookPlayLimits.addressKey, bookPlayLimits.bookId],
        set: { plays: sql`${bookPlayLimits.plays} + 1` },
        setWhere: lt(bookPlayLimits.plays, MAX_PLAYS_PER_ADDRESS),
      })
      .returning({ plays: bookPlayLimits.plays });
    if (taken.length === 0) return 'limited';

    await tx
      .insert(bookPlays)
      .values({ bookId, day, plays: 1 })
      .onConflictDoUpdate({
        target: [bookPlays.bookId, bookPlays.day],
        set: { plays: sql`${bookPlays.plays} + 1` },
      });
    // Limits only matter on their own day.
    await tx.delete(bookPlayLimits).where(lt(bookPlayLimits.day, day));
    return 'counted';
  });
}
