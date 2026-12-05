/**
 * Pending conflicts (Phase 6d-1), kept in `meta` per account:
 *
 * - `syncConflict:<account>:<book>`: the place that was here and the one another device wrote,
 *   until the listener chooses or a newer write makes the pair stale.
 * - `syncPlace:<account>:<book>`: when the last place of the book that this device pushed, or
 *   chose in a prompt, was written.
 * - `syncDevices:<account>`: the account's devices as the last pull named them.
 */
import type { ProgressRecord } from '@/features/player/storage/progress-store';
import type { LocalDb } from '@/lib/local-db/db';
import { progressChange, queueChange, readOwner, trackedTables } from './outbox';

export interface OtherPlace {
  position: number;
  duration: number;
  speed: number;
  finished: boolean;
  /** This device's time. */
  updatedAt: number;
  deviceId: string;
}

export interface PendingConflict {
  bookId: string;
  local: ProgressRecord;
  other: OtherPlace;
}

export interface DeviceInfo {
  id: string;
  name: string;
}

export type Side = 'local' | 'other';

const conflictPrefix = (owner: string) => `syncConflict:${owner}:`;
const placePrefix = (owner: string) => `syncPlace:${owner}:`;
export const conflictKey = (owner: string, bookId: string) => conflictPrefix(owner) + bookId;
export const placeKey = (owner: string, bookId: string) => placePrefix(owner) + bookId;
export const devicesKey = (owner: string) => `syncDevices:${owner}`;

export async function readConflict(
  db: LocalDb,
  owner: string,
  bookId: string,
): Promise<PendingConflict | undefined> {
  return (await db.meta.get(conflictKey(owner, bookId)))?.value as PendingConflict | undefined;
}

/** The pending conflict of the account whose data is in the tables. */
export async function currentConflict(
  db: LocalDb,
  bookId: string,
): Promise<PendingConflict | undefined> {
  const owner = await readOwner(db);
  return owner ? readConflict(db, owner, bookId) : undefined;
}

export const saveConflict = (db: LocalDb, owner: string, conflict: PendingConflict) =>
  db.meta.put({ key: conflictKey(owner, conflict.bookId), value: conflict });

export const clearConflict = (db: LocalDb, owner: string, bookId: string) =>
  db.meta.delete(conflictKey(owner, bookId));

export async function readPushedAt(db: LocalDb, owner: string, bookId: string) {
  return (await db.meta.get(placeKey(owner, bookId)))?.value as number | undefined;
}

export async function notePushedAt(db: LocalDb, owner: string, bookId: string, at: number) {
  const known = await readPushedAt(db, owner, bookId);
  if (known === undefined || at > known)
    await db.meta.put({ key: placeKey(owner, bookId), value: at });
}

export async function readDevices(db: LocalDb): Promise<DeviceInfo[]> {
  const owner = await readOwner(db);
  if (!owner) return [];
  return ((await db.meta.get(devicesKey(owner)))?.value as DeviceInfo[] | undefined) ?? [];
}

/** Everything above for one account: it leaves with the account's data at sign-out. */
export async function forgetConflicts(db: LocalDb, owner: string): Promise<void> {
  await db.meta.where('key').startsWith(conflictPrefix(owner)).delete();
  await db.meta.where('key').startsWith(placePrefix(owner)).delete();
  await db.meta.delete(devicesKey(owner));
}

const samePair = (a: PendingConflict, b: PendingConflict) =>
  a.other.deviceId === b.other.deviceId && a.other.updatedAt === b.other.updatedAt;

/**
 * The listener chose (closing the prompt is choosing this device). The chosen place becomes the
 * saved one with a fresh time, is queued for the server, and the pair is not asked about again.
 * `null`, and nothing written, when it is no longer pending (answered in another tab, or stale).
 */
export function resolveConflict(
  db: LocalDb,
  shown: PendingConflict,
  side: Side,
  now: number,
): Promise<ProgressRecord | null> {
  return db.transaction('rw', trackedTables(db, db.progress), async () => {
    const owner = await readOwner(db);
    if (!owner) return null;
    const pending = await readConflict(db, owner, shown.bookId);
    if (!pending || !samePair(pending, shown)) return null;
    const { local, other } = pending;
    // Later than both, even if the other device's clock ran ahead.
    const updatedAt = Math.max(now, other.updatedAt + 1, local.updatedAt + 1);
    const record: ProgressRecord =
      side === 'local'
        ? { ...local, updatedAt }
        : {
            bookId: pending.bookId,
            position: other.position,
            duration: other.duration,
            speed: other.speed,
            finished: other.finished,
            updatedAt,
          };
    delete record.deletedAt;
    delete record.pausedAt;
    await db.progress.put(record);
    await queueChange(db, progressChange(record));
    await clearConflict(db, owner, pending.bookId);
    await notePushedAt(db, owner, pending.bookId, updatedAt);
    return record;
  });
}
