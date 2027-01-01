import Dexie, { type EntityTable } from 'dexie';
import { DEFAULT_DOWNLOAD_SETTINGS, type DownloadRecord, type DownloadSettings } from '../types';

/**
 * A database of its own, apart from `audioshelf` (progress, likes, history): downloads belong to
 * the device, not to the account, and changes here can never put listening progress at risk.
 */
export class DownloadsDb extends Dexie {
  downloads!: EntityTable<DownloadRecord, 'bookId'>;
  settings!: EntityTable<{ key: string; value: unknown }, 'key'>;

  constructor(name = 'audioshelf-downloads') {
    super(name);
    this.version(1).stores({ downloads: 'bookId', settings: 'key' });
  }
}

let shared: DownloadsDb | null = null;

export function getDownloadsDb(): DownloadsDb {
  shared ??= new DownloadsDb();
  return shared;
}

export interface DownloadsRepo {
  all(): Promise<DownloadRecord[]>;
  /**
   * Read, change and write one row as a single step, so two tabs cannot undo each other's
   * changes. The callback gets the current row and returns the new one, or `undefined` to leave
   * it as it is. Resolves to the row as stored afterwards.
   */
  change(
    bookId: string,
    next: (row: DownloadRecord | undefined) => DownloadRecord | undefined,
  ): Promise<DownloadRecord | undefined>;
  delete(bookId: string): Promise<void>;
  settings(): Promise<DownloadSettings>;
  saveSetting<K extends keyof DownloadSettings>(key: K, value: DownloadSettings[K]): Promise<void>;
}

export function createDownloadsRepo(db: DownloadsDb): DownloadsRepo {
  return {
    all: () => db.downloads.toArray(),
    change: (bookId, next) =>
      db.transaction('rw', db.downloads, async () => {
        const current = await db.downloads.get(bookId);
        const row = next(current);
        if (!row) return current;
        await db.downloads.put(row);
        return row;
      }),
    delete: (bookId) => db.downloads.delete(bookId),
    async settings() {
      const settings = { ...DEFAULT_DOWNLOAD_SETTINGS };
      for (const { key, value } of await db.settings.toArray()) {
        if (Object.hasOwn(settings, key) && typeof value === 'boolean') {
          settings[key as keyof DownloadSettings] = value;
        }
      }
      return settings;
    },
    async saveSetting(key, value) {
      await db.settings.put({ key, value });
    },
  };
}
