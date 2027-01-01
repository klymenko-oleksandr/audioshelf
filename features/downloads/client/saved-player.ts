import type { PlayerBook } from '@/features/player/core/types';
import { getDownloadsDb } from '../store/repo';

/** Tracks and chapters of a book that is on this device, for when the server cannot be asked. */
export async function savedPlayer(bookId: string): Promise<PlayerBook | undefined> {
  try {
    const row = await getDownloadsDb().downloads.get(bookId);
    return row?.removedAt === undefined ? row?.player : undefined;
  } catch {
    return undefined;
  }
}
