'use client';

import { RiDownload2Fill } from '@remixicon/react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useEffectEvent } from 'react';
import { toast, type ToastInput } from '@/components/ui/toast';
import { toastStore } from '@/components/ui/toast/store';
import { getLibraryHistoryStore } from '@/features/library/history/use-library-history';
import { getPlayer } from '@/features/player/player';
import { watchConnection } from '../client/browser';
import type { DownloadEvent } from '../store/manager';
import { getDownloads } from '../use-downloads';
import { useSizeLabel } from '../use-size-label';

/**
 * Shows a toast nobody asked for, once the current one is gone if that one has a button: a new
 * toast replaces the old, and an Undo must stay for its full 8 seconds.
 */
export function toastWhenFree(input: ToastInput): void {
  if (!toastStore.getSnapshot()?.action) {
    toast(input);
    return;
  }
  const stop = toastStore.subscribe(() => {
    if (toastStore.getSnapshot()) return;
    stop();
    // After the store has finished closing the old toast.
    queueMicrotask(() => toastWhenFree(input));
  });
}

/** Removes books finished over 7 days ago (off by default). Never the one in the player. */
async function removeFinished(): Promise<void> {
  const history = getLibraryHistoryStore();
  await history.load();
  const finished = new Map(
    history.getSnapshot().entries.map(({ bookId, finishedAt }) => [bookId, finishedAt]),
  );
  await getDownloads().removeFinished((bookId) =>
    getPlayer().getState().book?.id === bookId ? undefined : finished.get(bookId),
  );
}

/** Keeps downloads going while the app is open, and tells the listener how they went. */
export function DownloadsRunner() {
  const t = useTranslations('downloads');
  const router = useRouter();
  const sizeLabel = useSizeLabel();

  const announce = useEffectEvent((event: DownloadEvent) => {
    switch (event.type) {
      case 'done':
        toastWhenFree({
          title: t('ready', { title: event.title }),
          icon: <RiDownload2Fill size={18} />,
        });
        return;
      case 'failed': {
        const { failure } = event;
        toastWhenFree({
          title: t('failedTitle', { title: event.title }),
          description:
            failure?.reason !== 'space'
              ? t('failedNetwork')
              : failure.needBytes !== undefined && failure.freeBytes !== undefined
                ? t('noSpace', {
                    need: sizeLabel(failure.needBytes),
                    free: sizeLabel(failure.freeBytes),
                  })
                : t('noSpaceShort'),
          variant: 'error',
          // Downloads shows what takes up the space, each book with its size, and has Retry.
          action: { label: t('open'), onClick: () => router.push('/downloads') },
        });
        return;
      }
      case 'evicted':
        toastWhenFree({
          title: t('evictedTitle'),
          description: t('evicted', {
            count: event.titles.length,
            titles: event.titles.join(', '),
          }),
          variant: 'error',
        });
        return;
      case 'unavailable':
        toast({ title: t('unavailable'), variant: 'error' });
    }
  });

  useEffect(() => {
    const downloads = getDownloads();
    const stopEvents = downloads.onEvent((event) => announce(event));
    const stopWatching = watchConnection(() => downloads.connectionChanged());
    // A new version of the worker empties the saved pages.
    const onNewWorker = () => void downloads.savePages();
    navigator.serviceWorker?.addEventListener('controllerchange', onNewWorker);
    downloads
      .open()
      .then(removeFinished)
      .catch((error: unknown) => console.warn('Could not check the downloads.', error));
    return () => {
      stopEvents();
      stopWatching();
      navigator.serviceWorker?.removeEventListener('controllerchange', onNewWorker);
    };
  }, []);

  return null;
}
