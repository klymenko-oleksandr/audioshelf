import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDownloadsDb } from '@/features/downloads/store/repo';
import { forgetLoadedBooks, loadPlayerBook } from './load-book';
import { TEST_BOOK } from './test-book';

const book = { ...TEST_BOOK, id: 'b1' };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => forgetLoadedBooks());

describe('loadPlayerBook', () => {
  it('fetches a book once and remembers it', async () => {
    const fetcher = vi.fn(async () => json(book));
    expect(await loadPlayerBook('b1', fetcher)).toEqual(book);
    expect(await loadPlayerBook('b1', fetcher)).toEqual(book);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith('/api/player/books/b1');
  });

  it('shares one request between callers that ask at the same time', async () => {
    const fetcher = vi.fn(async () => json(book));
    await Promise.all([loadPlayerBook('b1', fetcher), loadPlayerBook('b1', fetcher)]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('returns undefined for a book that is gone', async () => {
    expect(await loadPlayerBook('gone', async () => json({ error: 'not_found' }, 404))).toBe(
      undefined,
    );
  });

  it('throws on a failure and tries again next time', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(json({}, 500))
      .mockResolvedValueOnce(json(book));
    await expect(loadPlayerBook('b1', fetcher)).rejects.toThrow('offline');
    await expect(loadPlayerBook('b1', fetcher)).rejects.toThrow('500');
    expect(await loadPlayerBook('b1', fetcher)).toEqual(book);
  });

  it('plays a downloaded book when the server cannot be reached, and asks again next time', async () => {
    const downloads = getDownloadsDb().downloads;
    const row = { bookId: 'b1', addedAt: 1, book: {} as never, files: {}, player: book };
    await downloads.put(row);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(json({ ...book, title: 'Newer' }));
    expect(await loadPlayerBook('b1', fetcher)).toEqual(book);
    expect(await loadPlayerBook('b1', fetcher)).toMatchObject({ title: 'Newer' });

    // Removed: its files are about to go, so it is not an answer any more.
    forgetLoadedBooks();
    await downloads.put({ ...row, removedAt: 2 });
    const offline = async () => Promise.reject(new TypeError('offline'));
    await expect(loadPlayerBook('b1', offline)).rejects.toThrow('offline');
    await downloads.clear();
  });

  it('knows the built-in test book without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    expect(await loadPlayerBook(TEST_BOOK.id, fetcher)).toBe(TEST_BOOK);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
