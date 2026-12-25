import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookSummary } from '@/features/catalogue/data/queries';
import type { PlayerBook } from '@/features/player/core/types';
import type { FileStore } from './files';
import { AUTO_REMOVE_AFTER_MS, DownloadManager, type DownloadEvent, type Locks } from './manager';
import { createDownloadsRepo, DownloadsDb } from './repo';

const summary = (id: string): BookSummary => ({
  id,
  slug: `slug-${id}`,
  title: `Book ${id}`,
  author: null,
  durationSeconds: 30,
  language: 'uk',
  ongoing: false,
});
const url = (book: string, n: number) => `https://cdn.test/${book}/${n}.mp3`;
const player = (id: string, parts = 3, ongoing = false): PlayerBook => ({
  id,
  slug: `slug-${id}`,
  title: `Book ${id}`,
  author: '',
  chapters: [],
  ongoing,
  tracks: Array.from({ length: parts }, (_, i) => ({
    id: `${id}-${i + 1}`,
    url: url(id, i + 1),
    duration: 10,
    size: 100,
  })),
});

/** Locks shared by all "tabs" of a test. */
function memoryLocks(): Locks {
  const tails = new Map<string, Promise<void>>();
  return {
    async run(name, work, { ifFree } = {}) {
      const before = tails.get(name);
      if (before && ifFree) return;
      const mine = (async () => {
        await before;
        await work();
      })();
      tails.set(name, mine);
      try {
        await mine;
      } finally {
        if (tails.get(name) === mine) tails.delete(name);
      }
    },
  };
}

/** The device: shared by all tabs of a test. */
function device() {
  const saved = new Set<string>();
  const pages: string[] = [];
  const log: string[] = [];
  const world = {
    saved,
    pages,
    log,
    online: true,
    cellular: false,
    free: undefined as number | undefined,
    time: 1_000,
    books: new Map([
      ['a', player('a')],
      ['b', player('b')],
    ]),
    /** Files that wait until released; the rest arrive at once. */
    held: new Map<string, () => void>(),
    hold: new Set<string>(),
    /** How many times each file still fails. */
    failing: new Map<string, number>(),
    failWith: () => new Error('network') as Error,
    db: new DownloadsDb(`downloads-${Math.random()}`),
    locks: memoryLocks(),
    tabs: new Set<() => void>(),
    persist: vi.fn(async () => true),
  };
  const files: FileStore = {
    async save(address, { signal, onBytes }) {
      log.push(address);
      const failures = world.failing.get(address) ?? 0;
      if (failures > 0) {
        world.failing.set(address, failures - 1);
        throw world.failWith();
      }
      onBytes(50);
      if (world.hold.has(address)) {
        await new Promise<void>((resolve, reject) => {
          world.held.set(address, resolve);
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      saved.add(address);
      return 100;
    },
    size: async (address) => (saved.has(address) ? 100 : undefined),
    missing: async (urls) => urls.filter((address) => !saved.has(address)),
    delete: async (urls) => urls.forEach((address) => saved.delete(address)),
    savePage: async (path) => void pages.push(path),
  };
  return Object.assign(world, { files });
}

type Device = ReturnType<typeof device>;

function tab(world: Device) {
  const events: DownloadEvent[] = [];
  let listener = () => {};
  const mine = () => listener();
  world.tabs.add(mine);
  const manager = new DownloadManager({
    repo: createDownloadsRepo(world.db),
    files: world.files,
    loadBook: async (id) => world.books.get(id),
    isOnline: () => world.online,
    isCellular: () => world.cellular,
    freeSpace: async () => world.free,
    persist: world.persist,
    locks: world.locks,
    channel: {
      post: () => world.tabs.forEach((other) => other !== mine && other()),
      subscribe: (next) => ((listener = next), () => {}),
      close() {},
    },
    now: () => world.time++,
    sleep: async () => {},
  });
  manager.onEvent((event) => events.push(event));
  const item = (id: string) => manager.getSnapshot().items.find(({ bookId }) => bookId === id);
  const until = (id: string, status: string | undefined) =>
    vi.waitFor(() => expect(item(id)?.status).toBe(status));
  return { manager, events, item, until };
}

describe('DownloadManager', () => {
  let world: Device;
  beforeEach(() => {
    world = device();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  const downloaded = async (...ids: string[]) => {
    const t = tab(world);
    await t.manager.open();
    for (const id of ids) await t.manager.start(summary(id));
    for (const id of ids) await t.until(id, 'done');
    return t;
  };

  describe('downloading', () => {
    it('saves the files in order, then the page, and says the book is ready', async () => {
      const t = await downloaded('a');
      expect(world.log).toEqual([url('a', 1), url('a', 2), url('a', 3)]);
      await vi.waitFor(() => expect(world.pages).toEqual(['/book/slug-a']));
      expect(t.events).toEqual([{ type: 'done', title: 'Book a' }]);
      expect(t.item('a')).toMatchObject({ pct: 100, savedBytes: 300, totalBytes: 300 });
    });

    it('shows progress in whole percents while a file is on its way', async () => {
      world.hold.add(url('a', 2));
      const t = tab(world);
      await t.manager.start(summary('a'));
      await vi.waitFor(() => expect(t.item('a')?.pct).toBe(50)); // 100 + 50 of 300
      expect(t.item('a')?.status).toBe('downloading');
    });

    it('takes one book at a time, oldest request first', async () => {
      world.hold.add(url('a', 1));
      const t = tab(world);
      await t.manager.start(summary('a'));
      await t.manager.start(summary('b'));
      await t.until('a', 'downloading');
      expect(t.item('b')?.status).toBe('queued');
      await vi.waitFor(() => world.held.get(url('a', 1))!());
      await t.until('b', 'done');
      expect(world.log.map((address) => address.at(-7))).toEqual(['a', 'a', 'a', 'b', 'b', 'b']);
    });

    it('asks for lasting storage on the first download only', async () => {
      await downloaded('a', 'b');
      expect(world.persist).toHaveBeenCalledTimes(1);
    });

    it('goes on after a reload without fetching finished files again', async () => {
      world.hold.add(url('a', 2));
      const first = tab(world);
      await first.manager.start(summary('a'));
      await vi.waitFor(() => expect(world.held.has(url('a', 2))).toBe(true));
      world.saved.add(url('a', 2)); // saved, but the tab closed before writing it down

      world.locks = memoryLocks(); // a closed tab holds nothing
      world.tabs.clear();
      const second = tab(world);
      await second.manager.open();
      await second.until('a', 'done');
      expect(world.log.filter((address) => address === url('a', 1))).toHaveLength(1);
      expect(world.log.filter((address) => address === url('a', 2))).toHaveLength(1);
    });
  });

  describe('trouble', () => {
    it('tries a file three more times before the book fails; Retry goes on from there', async () => {
      world.failing.set(url('a', 2), 4);
      const t = tab(world);
      await t.manager.start(summary('a'));
      await t.until('a', 'failed');
      expect(world.log.filter((address) => address === url('a', 2))).toHaveLength(4);
      expect(t.events).toMatchObject([{ type: 'failed', failure: { reason: 'network' } }]);

      await t.manager.start(summary('a'));
      await t.until('a', 'done');
      expect(world.log.filter((address) => address === url('a', 1))).toHaveLength(1);
    });

    it('a file that works on the fourth try is fine', async () => {
      world.failing.set(url('a', 2), 3);
      const t = await downloaded('a');
      expect(t.events).toMatchObject([{ type: 'done' }]);
    });

    it('a failed book does not hold up the next one', async () => {
      world.failing.set(url('a', 1), 4);
      const t = tab(world);
      await t.manager.start(summary('a'));
      await t.manager.start(summary('b'));
      await t.until('b', 'done');
      expect(t.item('a')?.status).toBe('failed');
    });

    it('waits while offline and goes on after reconnecting; it is not a failure', async () => {
      world.hold.add(url('a', 2));
      const t = tab(world);
      await t.manager.start(summary('a'));
      await vi.waitFor(() => expect(world.held.has(url('a', 2))).toBe(true));
      world.online = false;
      t.manager.connectionChanged();
      await t.until('a', 'waiting-network');
      world.hold.clear();
      world.online = true;
      t.manager.connectionChanged();
      await t.until('a', 'done');
      expect(t.events).toEqual([{ type: 'done', title: 'Book a' }]);
    });

    it('waits for Wi-Fi on mobile data, unless the listener turned that off', async () => {
      world.cellular = true;
      const t = tab(world);
      await t.manager.start(summary('a'));
      await t.until('a', 'waiting-wifi');
      expect(world.log).toEqual([]);
      await t.manager.setSetting('wifiOnly', false);
      await t.until('a', 'done');
    });

    it('does not start a book that would not fit, and says how much is needed', async () => {
      world.free = 250;
      const t = tab(world);
      await t.manager.start(summary('a'));
      await t.until('a', 'failed');
      expect(world.log).toEqual([]);
      expect(t.item('a')?.failure).toEqual({ reason: 'space', needBytes: 300, freeBytes: 250 });
    });

    it('a full disk halfway is "no space", without retries', async () => {
      world.failing.set(url('a', 2), 9);
      world.failWith = () => new DOMException('full', 'QuotaExceededError') as unknown as Error;
      const t = tab(world);
      await t.manager.start(summary('a'));
      await t.until('a', 'failed');
      expect(t.item('a')?.failure?.reason).toBe('space');
      expect(world.log).toHaveLength(2);
    });
  });

  describe('removing', () => {
    it('hides the book at once and keeps the files until the toast is gone', async () => {
      const t = await downloaded('a');
      const removal = await t.manager.remove('a');
      expect(removal?.freesBytes).toBe(300);
      expect(t.item('a')).toBeUndefined();
      expect(world.saved.size).toBe(3);
      await removal!.finish();
      expect(world.saved.size).toBe(0);
      expect(await world.db.downloads.count()).toBe(0);
    });

    it('Undo brings it back without downloading, and a late finish does nothing', async () => {
      const t = await downloaded('a');
      const removal = await t.manager.remove('a');
      await removal!.undo();
      await removal!.finish();
      expect(t.item('a')?.status).toBe('done');
      expect(world.saved.size).toBe(3);
      expect(world.log).toHaveLength(3);
    });

    it('an old toast closing leaves a second removal alone', async () => {
      const t = await downloaded('a');
      const first = await t.manager.remove('a');
      await t.manager.start(summary('a'));
      const second = await t.manager.remove('a');
      await first!.finish();
      expect(world.saved.size).toBe(3);
      await second!.undo();
      expect(t.item('a')?.status).toBe('done');
    });

    it('stops a download in progress; Undo lets it go on', async () => {
      world.hold.add(url('a', 2));
      const t = tab(world);
      await t.manager.start(summary('a'));
      await vi.waitFor(() => expect(world.held.has(url('a', 2))).toBe(true));
      const removal = await t.manager.remove('a');
      await t.manager.pump();
      expect(t.item('a')).toBeUndefined();
      world.hold.clear();
      await removal!.undo();
      await t.until('a', 'done');
    });

    it('is finished on the next open if the tab closed first', async () => {
      const t = await downloaded('a');
      await t.manager.remove('a');
      world.locks = memoryLocks();
      const next = tab(world);
      await next.manager.open();
      expect(world.saved.size).toBe(0);
      expect(next.events).toEqual([]);
    });

    it('is left alone by another tab while the toast is still open', async () => {
      const t = await downloaded('a');
      const removal = await t.manager.remove('a');
      const other = tab(world);
      await other.manager.open();
      expect(world.saved.size).toBe(3);
      await removal!.undo();
      await other.until('a', 'done');
    });

    it('keeps a file that another downloaded book uses', async () => {
      world.books.set('b', { ...player('b'), tracks: player('a').tracks.slice(0, 1) });
      const t = await downloaded('a', 'b');
      await (await t.manager.remove('a'))!.finish();
      expect([...world.saved]).toEqual([url('a', 1)]);
    });

    it('removes finished books after 7 days, only when asked to', async () => {
      const t = await downloaded('a', 'b');
      const finishedAt = (id: string) => (id === 'a' ? 1 : undefined);
      world.time += AUTO_REMOVE_AFTER_MS + 1000;
      await t.manager.removeFinished(finishedAt);
      expect(t.manager.getSnapshot().items).toHaveLength(2);
      await t.manager.setSetting('autoRemove', true);
      await t.manager.removeFinished(finishedAt);
      expect(t.manager.getSnapshot().items.map(({ bookId }) => bookId)).toEqual(['b']);
      expect(world.saved.size).toBe(3);
    });

    it('a finished book downloaded again gets its own 7 days', async () => {
      world.time = 10 * AUTO_REMOVE_AFTER_MS;
      const t = await downloaded('a');
      await t.manager.setSetting('autoRemove', true);
      await t.manager.removeFinished(() => 1);
      expect(t.item('a')?.status).toBe('done');
    });
  });

  describe('on app open', () => {
    it('a book whose files the browser deleted is "Not downloaded", with one notice', async () => {
      await downloaded('a', 'b');
      world.saved.delete(url('a', 2));
      const t = tab(world);
      await t.manager.open();
      expect(t.events).toEqual([{ type: 'evicted', titles: ['Book a'] }]);
      expect(t.manager.getSnapshot().items.map(({ bookId }) => bookId)).toEqual(['b']);
      expect(world.saved.size).toBe(3);
      const again = tab(world);
      await again.manager.open();
      expect(again.events).toEqual([]);
    });

    it('deletes nothing when the files cannot be checked', async () => {
      await downloaded('a');
      const t = tab(world);
      world.files.missing = async () => Promise.reject(new Error('blocked'));
      await expect(t.manager.open()).rejects.toThrow('blocked');
      expect(t.item('a')?.status).toBe('done');
      expect(world.saved.size).toBe(3);
    });

    it('downloads the new parts of an ongoing book', async () => {
      world.books.set('a', player('a', 2, true));
      await downloaded('a');
      world.books.set('a', player('a', 3, true));
      const t = tab(world);
      await t.manager.open();
      await vi.waitFor(() =>
        expect(t.item('a')).toMatchObject({ status: 'done', savedBytes: 300 }),
      );
      expect(world.log).toHaveLength(3);
    });
  });

  describe('two tabs', () => {
    it('only one downloads, the other follows', async () => {
      const one = tab(world);
      const two = tab(world);
      await Promise.all([one.manager.open(), two.manager.open()]);
      await one.manager.start(summary('a'));
      await two.manager.start(summary('b'));
      await one.until('b', 'done');
      await two.until('a', 'done');
      await one.until('a', 'done');
      expect(world.log).toHaveLength(6);
    });

    it('removing in one stops the download in the other and leaves no files', async () => {
      world.hold.add(url('a', 2));
      const one = tab(world);
      const two = tab(world);
      await one.manager.start(summary('a'));
      await vi.waitFor(() => expect(world.held.has(url('a', 2))).toBe(true));
      await two.until('a', 'queued');
      await (await two.manager.remove('a'))!.finish();
      await one.until('a', undefined);
      await one.manager.pump();
      expect(world.saved.size).toBe(0);
    });
  });
});
