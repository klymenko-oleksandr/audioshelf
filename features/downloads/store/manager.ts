import type { BookSummary } from '@/features/catalogue/data/queries';
import type { PlayerBook, PlayerTrack } from '@/features/player/core/types';
import type { SettingsChannel } from '@/features/settings/channel';
import {
  DEFAULT_DOWNLOAD_SETTINGS,
  type DownloadItem,
  type DownloadRecord,
  type DownloadSettings,
} from '../types';
import type { FileStore } from './files';
import type { DownloadsRepo } from './repo';

/** Waits before the second, third and fourth try of a file (PRD: a failed track retries 3 times). */
export const RETRY_DELAYS_MS = [1_000, 4_000, 10_000] as const;
export const AUTO_REMOVE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** 64 kbps, for tracks whose size the server does not know. */
const BYTES_PER_SECOND = 8_000;

const DOWNLOAD_LOCK = 'audioshelf-downloads';
const removalLock = (bookId: string) => `audioshelf-download-removal:${bookId}`;

export interface Locks {
  /**
   * Runs `work` while no other tab holds `name`. With `ifFree` it does not wait: if the lock is
   * taken, `work` is skipped.
   */
  run(name: string, work: () => Promise<void>, options?: { ifFree?: boolean }): Promise<void>;
}

export type DownloadEvent =
  | { type: 'done'; title: string }
  | { type: 'failed'; bookId: string; title: string; failure: DownloadRecord['failure'] }
  /** The browser deleted files behind our back; these books are "Not downloaded" again. */
  | { type: 'evicted'; titles: string[] }
  /** Storage is blocked or missing in this browser. */
  | { type: 'unavailable' };

export interface DownloadManagerDeps {
  repo: DownloadsRepo;
  files: FileStore;
  /** Fresh tracks and chapters from the server; `undefined` when the book is gone. */
  loadBook(bookId: string): Promise<PlayerBook | undefined>;
  isOnline(): boolean;
  /** True only when the browser says the connection is mobile data. */
  isCellular(): boolean;
  /** Free space for this site in bytes, or `undefined` when the browser does not say. */
  freeSpace(): Promise<number | undefined>;
  /** Ask the browser not to clear our storage. */
  persist(): Promise<unknown>;
  locks: Locks;
  channel?: SettingsChannel;
  now?(): number;
  sleep?(ms: number, signal: AbortSignal): Promise<void>;
}

export interface DownloadsSnapshot {
  /** False until storage has been read. */
  ready: boolean;
  /** Newest first. Books being removed are not here. */
  items: readonly DownloadItem[];
  settings: DownloadSettings;
}

const EMPTY: DownloadsSnapshot = { ready: false, items: [], settings: DEFAULT_DOWNLOAD_SETTINGS };

export const trackBytes = (track: PlayerTrack) =>
  track.size ?? Math.round(track.duration * BYTES_PER_SECOND);

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

const sleepFor = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });

/** Thrown inside a download that must stop without counting as failed. */
class Stopped extends Error {}
class NoSpace extends Error {
  constructor(
    readonly needBytes?: number,
    readonly freeBytes?: number,
  ) {
    super('Not enough space');
  }
}

/**
 * Downloads whole books, one file at a time and in order, so the first chapters are playable
 * early. Framework-free: everything from the browser comes in through `deps`.
 *
 * Storage is the truth (`DownloadsRepo`): each finished file is written down, so a download goes
 * on where it stopped after a reload. Only one tab downloads at a time; the others follow it
 * through the channel.
 */
export class DownloadManager {
  private snapshot: DownloadsSnapshot = EMPTY;
  private records = new Map<string, DownloadRecord>();
  private settings: DownloadSettings = DEFAULT_DOWNLOAD_SETTINGS;
  private ready = false;
  private active: { bookId: string; stop: AbortController; bytes: number } | null = null;
  private pumping: Promise<void> | null = null;
  private pumpAgain = false;
  /** Storage work runs one after another, so a read cannot overtake a write. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly eventListeners = new Set<(event: DownloadEvent) => void>();
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;

  constructor(private readonly deps: DownloadManagerDeps) {
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? sleepFor;
    deps.channel?.subscribe(() => void this.load().catch(() => {}));
  }

  getSnapshot = (): DownloadsSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  onEvent(listener: (event: DownloadEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => void this.eventListeners.delete(listener);
  }

  /** Re-read storage. */
  load(): Promise<void> {
    return this.serial(async () => {
      try {
        const [rows, settings] = await Promise.all([
          this.deps.repo.all(),
          this.deps.repo.settings(),
        ]);
        this.records = new Map(rows.map((row) => [row.bookId, row]));
        this.settings = settings;
      } finally {
        this.ready = true;
        // Another tab removed the book this one is downloading.
        if (this.active && !this.isWanted(this.active.bookId)) this.active.stop.abort();
        this.publish();
      }
    });
  }

  /**
   * Once per app open: finish removals, check that the files are still there, look for new parts
   * of ongoing books, then go on with unfinished downloads.
   */
  async open(): Promise<void> {
    await this.load();
    await this.finishRemovals();
    await this.verify();
    void this.pump();
    if (this.deps.isOnline()) {
      await this.refreshOngoing();
      await this.savePages();
    }
  }

  /** Start downloading a book, try a failed one again, or bring back one just removed. */
  async start(book: BookSummary): Promise<void> {
    try {
      if (this.records.size === 0) void this.deps.persist().catch(() => {});
      await this.change(book.id, (row) =>
        row
          ? { ...row, removedAt: undefined, failure: undefined }
          : { bookId: book.id, addedAt: this.now(), book, files: {} },
      );
    } catch (error) {
      console.warn('Downloads are unavailable.', error);
      this.emit({ type: 'unavailable' });
      return;
    }
    void this.pump();
  }

  /**
   * Hides a book at once and stops its download. The files stay until `finish()`; `undo()`
   * brings everything back. `undefined` when there was nothing to remove.
   */
  async remove(
    bookId: string,
  ): Promise<{ freesBytes: number; undo(): Promise<void>; finish(): Promise<void> } | undefined> {
    const removedAt = this.now();
    const row = await this.change(bookId, (current) =>
      current && current.removedAt === undefined ? { ...current, removedAt } : undefined,
    );
    if (row?.removedAt !== removedAt) return undefined;
    if (this.active?.bookId === bookId) this.active.stop.abort();

    // Held until the toast is gone, so an app opened in another tab leaves the files alone.
    let release = () => {};
    const settled = new Promise<void>((resolve) => (release = resolve));
    void this.deps.locks.run(removalLock(bookId), () => settled);
    return {
      freesBytes: sum(Object.values(row.files)),
      undo: async () => {
        await this.change(bookId, (current) =>
          current?.removedAt === removedAt ? { ...current, removedAt: undefined } : undefined,
        );
        release();
        void this.pump();
      },
      finish: async () => {
        await this.finishRemoval(bookId, removedAt);
        release();
      },
    };
  }

  /** Removes books finished more than 7 days ago, if the listener asked for that. */
  async removeFinished(finishedAt: (bookId: string) => number | undefined): Promise<void> {
    if (!this.settings.autoRemove) return;
    for (const row of [...this.records.values()]) {
      const finished = finishedAt(row.bookId);
      // Downloaded again after finishing: the 7 days start from the download.
      if (row.completedAt === undefined || row.removedAt !== undefined || !finished) continue;
      if (this.now() - Math.max(finished, row.completedAt) < AUTO_REMOVE_AFTER_MS) continue;
      await (await this.remove(row.bookId))?.finish();
    }
  }

  async setSetting<K extends keyof DownloadSettings>(
    key: K,
    value: DownloadSettings[K],
  ): Promise<void> {
    this.settings = { ...this.settings, [key]: value };
    this.publish();
    await this.serial(() => this.deps.repo.saveSetting(key, value));
    this.deps.channel?.post();
    this.connectionChanged();
  }

  /** The connection came, went or changed its kind. */
  connectionChanged(): void {
    if (this.blockedBy()) this.active?.stop.abort();
    this.publish();
    void this.pump();
  }

  /** Save the pages of downloaded books that are not saved (a new app version empties them). */
  async savePages(): Promise<void> {
    for (const row of this.records.values()) {
      if (row.completedAt === undefined || row.removedAt !== undefined) continue;
      await this.deps.files.savePage(`/book/${row.book.slug}`).catch(() => {});
    }
  }

  // -- downloading ------------------------------------------------------------------------------

  /** Works through the queue. Resolves when nothing is left to do for now. */
  pump(): Promise<void> {
    this.pumpAgain = true;
    this.pumping ??= (async () => {
      while (this.pumpAgain) {
        this.pumpAgain = false;
        if (this.blockedBy() || !this.nextInLine()) continue;
        await this.deps.locks.run(DOWNLOAD_LOCK, async () => {
          await this.load(); // another tab may have done some of it
          for (;;) {
            const next = this.nextInLine();
            if (!next || this.blockedBy()) return;
            await this.download(next);
          }
        });
      }
    })()
      .catch((error: unknown) => console.warn('Downloading stopped.', error))
      .finally(() => {
        this.pumping = null;
        if (this.pumpAgain) void this.pump();
      });
    return this.pumping;
  }

  private nextInLine(): DownloadRecord | undefined {
    return [...this.records.values()]
      .filter((row) => !row.completedAt && !row.failure && row.removedAt === undefined)
      .sort((a, b) => a.addedAt - b.addedAt)[0];
  }

  private blockedBy(): 'network' | 'wifi' | null {
    if (!this.deps.isOnline()) return 'network';
    return this.settings.wifiOnly && this.deps.isCellular() ? 'wifi' : null;
  }

  private isWanted(bookId: string): boolean {
    const row = this.records.get(bookId);
    return row !== undefined && row.removedAt === undefined;
  }

  private async download({ bookId, book }: DownloadRecord): Promise<void> {
    const stop = new AbortController();
    const active = { bookId, stop, bytes: 0 };
    this.active = active;
    this.publish();
    try {
      const player = await this.playerOf(bookId, stop.signal);
      await this.checkSpace(bookId, player);

      for (const { url } of player.tracks) {
        if (this.records.get(bookId)?.files[url] !== undefined) continue;
        const bytes =
          // Saved just before the tab closed, but not written down.
          (await this.deps.files.size(url)) ??
          (await this.withRetries(stop.signal, () =>
            this.deps.files.save(url, {
              signal: stop.signal,
              onBytes: (total) => this.reportBytes(active, total),
            }),
          ));
        active.bytes = 0;
        const row = await this.change(bookId, (current) =>
          current ? { ...current, files: { ...current.files, [url]: bytes } } : undefined,
        );
        if (!row) {
          // Removed for good in another tab while this file was being saved.
          await this.deleteUnused([url]);
          throw new Stopped();
        }
        if (stop.signal.aborted || row.removedAt !== undefined) throw new Stopped();
      }

      const row = await this.change(bookId, (current) =>
        current && current.removedAt === undefined
          ? { ...current, completedAt: this.now() }
          : undefined,
      );
      if (row?.completedAt) this.emit({ type: 'done', title: book.title });
      await this.deps.files.savePage(`/book/${book.slug}`).catch(() => {});
    } catch (error) {
      if (stop.signal.aborted || error instanceof Stopped) return;
      const failure: NonNullable<DownloadRecord['failure']> =
        error instanceof NoSpace
          ? { reason: 'space', needBytes: error.needBytes, freeBytes: error.freeBytes }
          : { reason: 'network' };
      console.warn(`Could not download ${bookId}.`, error);
      const row = await this.change(bookId, (current) =>
        current ? { ...current, failure } : undefined,
      );
      if (row && row.removedAt === undefined) {
        this.emit({ type: 'failed', bookId, title: book.title, failure });
      }
    } finally {
      this.active = null;
      this.publish();
    }
  }

  private async playerOf(bookId: string, signal: AbortSignal): Promise<PlayerBook> {
    const known = this.records.get(bookId)?.player;
    if (known) return known;
    const player = await this.withRetries(signal, () => this.deps.loadBook(bookId));
    if (!player) throw new Error('The book is not available');
    await this.change(bookId, (row) => (row ? { ...row, player } : undefined));
    return player;
  }

  private async checkSpace(bookId: string, player: PlayerBook): Promise<void> {
    const files = this.records.get(bookId)?.files ?? {};
    const need = sum(player.tracks.filter(({ url }) => files[url] === undefined).map(trackBytes));
    const free = await this.deps.freeSpace().catch(() => undefined);
    if (free !== undefined && need > free) throw new NoSpace(need, free);
  }

  private async withRetries<T>(signal: AbortSignal, attempt: () => Promise<T>): Promise<T> {
    for (let failures = 0; ; failures++) {
      if (signal.aborted || this.blockedBy()) throw new Stopped();
      try {
        return await attempt();
      } catch (error) {
        if ((error as { name?: string } | null)?.name === 'QuotaExceededError') throw new NoSpace();
        const delay = RETRY_DELAYS_MS[failures];
        // Losing the connection is not the file's fault: the download waits, it does not fail.
        if (signal.aborted || this.blockedBy()) throw new Stopped();
        if (delay === undefined) throw error;
        await this.sleep(delay, signal);
      }
    }
  }

  private reportBytes(active: { bookId: string; bytes: number }, total: number): void {
    active.bytes = total;
    const shown = this.snapshot.items.find((item) => item.bookId === active.bookId);
    const row = this.records.get(active.bookId);
    // Chunks arrive many times a second; the UI only cares about whole percents.
    if (row && shown?.pct !== this.toItem(row).pct) this.publish();
  }

  // -- upkeep -----------------------------------------------------------------------------------

  /** Removals whose tab was closed before the toast went away. */
  private async finishRemovals(): Promise<void> {
    for (const { bookId, removedAt } of [...this.records.values()]) {
      if (removedAt === undefined) continue;
      await this.deps.locks.run(removalLock(bookId), () => this.finishRemoval(bookId, removedAt), {
        ifFree: true,
      });
    }
  }

  private async finishRemoval(bookId: string, removedAt: number): Promise<void> {
    const row = this.records.get(bookId);
    // Brought back, or removed a second time (that removal has a toast of its own).
    if (row?.removedAt !== removedAt) return;
    // Files first: if this stops halfway, the row is still there to finish the job.
    await this.deleteUnused(row.player?.tracks.map(({ url }) => url) ?? [], bookId);
    await this.serial(async () => {
      await this.deps.repo.delete(bookId);
      this.records.delete(bookId);
      this.publish();
    });
    this.deps.channel?.post();
  }

  /** Deletes files, except those another downloaded book uses. */
  private async deleteUnused(urls: readonly string[], exceptBook?: string): Promise<void> {
    const used = new Set(
      [...this.records.values()]
        .filter((row) => row.bookId !== exceptBook)
        .flatMap((row) => row.player?.tracks.map(({ url }) => url) ?? []),
    );
    await this.deps.files.delete(urls.filter((url) => !used.has(url)));
  }

  /** The browser may clear storage. A book with missing files is not downloaded any more. */
  private async verify(): Promise<void> {
    const titles: string[] = [];
    for (const row of [...this.records.values()]) {
      if (row.removedAt !== undefined) continue;
      const missing = await this.deps.files.missing(Object.keys(row.files));
      if (missing.length === 0) continue;
      const removedAt = this.now();
      const changed = await this.change(row.bookId, (current) => {
        if (!current || current.removedAt !== undefined) return undefined;
        if (current.completedAt !== undefined) return { ...current, removedAt };
        const files = { ...current.files };
        for (const url of missing) delete files[url];
        return { ...current, files };
      });
      if (changed?.removedAt !== removedAt) continue; // still downloading: it just goes on
      await this.finishRemoval(row.bookId, removedAt);
      titles.push(row.book.title);
    }
    if (titles.length > 0) this.emit({ type: 'evicted', titles });
  }

  /** Ongoing books get new parts: download them too, so "Downloaded" stays true. */
  private async refreshOngoing(): Promise<void> {
    for (const row of [...this.records.values()]) {
      if (!row.completedAt || row.removedAt !== undefined || !row.player?.ongoing) continue;
      const fresh = await this.deps.loadBook(row.bookId).catch(() => undefined);
      if (!fresh) continue;
      const urls = new Set(fresh.tracks.map(({ url }) => url));
      const old = Object.keys(row.files).filter((url) => !urls.has(url));
      await this.change(row.bookId, (current) => {
        if (!current?.completedAt || current.removedAt !== undefined) return undefined;
        const files = Object.fromEntries(
          Object.entries(current.files).filter(([url]) => urls.has(url)),
        );
        const complete = fresh.tracks.every(({ url }) => files[url] !== undefined);
        return {
          ...current,
          player: fresh,
          files,
          completedAt: complete ? current.completedAt : undefined,
        };
      });
      await this.deleteUnused(old);
    }
    void this.pump();
  }

  // -- state ------------------------------------------------------------------------------------

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => {});
    return run;
  }

  private async change(
    bookId: string,
    next: (row: DownloadRecord | undefined) => DownloadRecord | undefined,
  ): Promise<DownloadRecord | undefined> {
    const row = await this.serial(async () => {
      const stored = await this.deps.repo.change(bookId, next);
      if (stored) this.records.set(bookId, stored);
      else this.records.delete(bookId);
      this.publish();
      return stored;
    });
    this.deps.channel?.post();
    return row;
  }

  private emit(event: DownloadEvent): void {
    for (const listener of this.eventListeners) listener(event);
  }

  private toItem(row: DownloadRecord): DownloadItem {
    const active = this.active?.bookId === row.bookId ? this.active : null;
    const done = row.completedAt !== undefined;
    const saved = sum(Object.values(row.files)) + (active?.bytes ?? 0);
    const total = done
      ? saved
      : sum(row.player?.tracks.map((track) => row.files[track.url] ?? trackBytes(track)) ?? []);
    const blocked = this.blockedBy();
    return {
      bookId: row.bookId,
      book: row.book,
      failure: row.failure,
      addedAt: row.addedAt,
      savedBytes: saved,
      totalBytes: Math.max(total, saved),
      pct: done ? 100 : total > 0 ? Math.min(99, Math.floor((saved / total) * 100)) : 0,
      status: done
        ? 'done'
        : row.failure
          ? 'failed'
          : active
            ? 'downloading'
            : blocked === 'network'
              ? 'waiting-network'
              : blocked === 'wifi'
                ? 'waiting-wifi'
                : 'queued',
    };
  }

  private publish(): void {
    this.snapshot = {
      ready: this.ready,
      settings: this.settings,
      items: [...this.records.values()]
        .filter((row) => row.removedAt === undefined)
        .sort((a, b) => b.addedAt - a.addedAt)
        .map((row) => this.toItem(row)),
    };
    for (const listener of this.listeners) listener();
  }
}
