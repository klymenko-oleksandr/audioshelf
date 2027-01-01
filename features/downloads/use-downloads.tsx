'use client';

import { RiDeleteBinLine } from '@remixicon/react';
import { useTranslations } from 'next-intl';
import { useCallback, useSyncExternalStore } from 'react';
import { toast } from '@/components/ui/toast';
import type { BookSummary } from '@/features/catalogue/data/queries';
import type { PlayerBook } from '@/features/player/core/types';
import { createBrowserChannel } from '@/features/settings/channel';
import { browserLocks, freeSpace, isCellular, persist } from './client/browser';
import { createFileStore } from './store/files';
import { DownloadManager, type DownloadsSnapshot } from './store/manager';
import { createDownloadsRepo, getDownloadsDb } from './store/repo';
import { DEFAULT_DOWNLOAD_SETTINGS, type DownloadStatus } from './types';
import { useSizeLabel } from './use-size-label';

let manager: DownloadManager | null = null;

/** Past the HTTP cache: an ongoing book may have got a new part a moment ago. */
async function loadBook(bookId: string): Promise<PlayerBook | undefined> {
  const response = await fetch(`/api/player/books/${encodeURIComponent(bookId)}`, {
    cache: 'no-cache',
  });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`Loading book ${bookId} failed: ${response.status}`);
  return (await response.json()) as PlayerBook;
}

/** This tab's downloads. Created on first use in the browser; reads storage at once. */
export function getDownloads(): DownloadManager {
  if (typeof window === 'undefined') throw new Error('Downloads only exist in the browser.');
  if (manager) return manager;
  manager = new DownloadManager({
    repo: createDownloadsRepo(getDownloadsDb()),
    files: createFileStore({
      // Read when used: `caches` does not exist on an insecure address, and that must not break
      // the cards.
      caches: { open: (name) => caches.open(name) },
      fetch: (input, init) => fetch(input, init),
      origin: window.location.origin,
    }),
    loadBook,
    isOnline: () => navigator.onLine,
    isCellular,
    freeSpace,
    persist,
    locks: browserLocks,
    channel: createBrowserChannel('audioshelf-downloads', 'audioshelf:downloads-ping'),
  });
  manager.load().catch((error: unknown) => console.warn('Downloads are unavailable.', error));
  return manager;
}

const subscribe = (listener: () => void) => getDownloads().subscribe(listener);

const SERVER_SNAPSHOT: DownloadsSnapshot = {
  ready: false,
  items: [],
  settings: DEFAULT_DOWNLOAD_SETTINGS,
};

/** Everything on this device and on its way here. */
export function useDownloads(): DownloadsSnapshot {
  return useSyncExternalStore(
    subscribe,
    () => getDownloads().getSnapshot(),
    () => SERVER_SNAPSHOT,
  );
}

export interface BookDownload {
  status: DownloadStatus | 'none';
  pct: number;
}

/** One book's download. The component re-renders only when this book's state changes. */
export function useBookDownload(bookId: string): BookDownload {
  // One string, so React can compare it.
  const key = useSyncExternalStore(
    subscribe,
    () => {
      const item = getDownloads()
        .getSnapshot()
        .items.find((candidate) => candidate.bookId === bookId);
      return item ? `${item.status} ${item.pct}` : 'none 0';
    },
    () => 'none 0',
  );
  const [status, pct] = key.split(' ') as [BookDownload['status'], string];
  return { status, pct: Number(pct) };
}

/** Start and remove, with the toasts that belong to them. */
export function useDownloadActions() {
  const t = useTranslations('downloads');
  const sizeLabel = useSizeLabel();

  const start = useCallback((book: BookSummary) => {
    const { id, slug, title, author, coverUrl, durationSeconds, language, ongoing } = book;
    // Only the card data: a page may pass a book with much more in it.
    void getDownloads().start({
      id,
      slug,
      title,
      author,
      coverUrl,
      durationSeconds,
      language,
      ongoing,
    });
  }, []);

  /** Hides the book at once; its files go when the toast does (PRD: Remove with Undo). */
  const remove = useCallback(
    async (bookId: string) => {
      const removal = await getDownloads().remove(bookId);
      if (!removal) return;
      toast({
        title: t('removed'),
        description:
          removal.freesBytes > 0 ? t('frees', { size: sizeLabel(removal.freesBytes) }) : undefined,
        icon: <RiDeleteBinLine size={18} />,
        action: { label: t('undo'), onClick: () => void removal.undo() },
        onDismiss: (reason) => {
          if (reason !== 'action') void removal.finish();
        },
      });
    },
    [t, sizeLabel],
  );

  /** What the one download control of a card or the book page does in each state. */
  const toggle = useCallback(
    (book: BookSummary, status: BookDownload['status']) => {
      if (status === 'none' || status === 'failed') start(book);
      else void remove(book.id);
    },
    [start, remove],
  );

  return { start, remove, toggle };
}
