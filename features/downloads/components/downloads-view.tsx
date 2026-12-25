'use client';

import {
  RiCheckboxCircleFill,
  RiCloseLine,
  RiDeleteBinLine,
  RiDownload2Line,
  RiErrorWarningLine,
  RiHardDrive3Line,
  RiInformationLine,
} from '@remixicon/react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { BookCover } from '@/features/catalogue/components/book-cover';
import { ProgressLine } from '@/features/catalogue/components/progress-line';
import { useDurationLabel } from '@/features/player/components/use-duration-label';
import { Card } from '@/features/settings/components/row';
import { useDelayedLoading } from '@/hooks/use-delayed-loading';
import { freeSpace } from '../client/browser';
import type { DownloadItem } from '../types';
import { useDownloadActions, useDownloads } from '../use-downloads';
import { useSizeLabel } from '../use-size-label';
import { DownloadSettingsRows } from './download-settings';

function Status({ item }: { item: DownloadItem }) {
  const t = useTranslations('downloads');
  const sizeLabel = useSizeLabel();
  const { start } = useDownloadActions();
  const size = item.totalBytes > 0 ? sizeLabel(item.totalBytes) : null;
  const line = 'text-muted-foreground flex flex-wrap items-center gap-1 text-[12px] leading-4';

  if (item.status === 'done') {
    return (
      <span className={line}>
        <RiCheckboxCircleFill size={14} aria-hidden className="text-brand" />
        {t('status.done')} · {size}
      </span>
    );
  }
  if (item.status === 'failed') {
    const { failure } = item;
    return (
      <span className={line}>
        <RiErrorWarningLine size={14} aria-hidden className="text-destructive" />
        {failure?.reason === 'space'
          ? failure.needBytes !== undefined && failure.freeBytes !== undefined
            ? t('noSpace', {
                need: sizeLabel(failure.needBytes),
                free: sizeLabel(failure.freeBytes),
              })
            : t('noSpaceShort')
          : t('status.failed')}
        <button
          type="button"
          aria-label={t('retryLabel', { title: item.book.title })}
          onClick={() => start(item.book)}
          className="text-foreground relative rounded-sm font-medium underline underline-offset-3 before:absolute before:-inset-3"
        >
          {t('retry')}
        </button>
      </span>
    );
  }
  return (
    <>
      <span className={line}>
        {t(`status.${item.status}`, { pct: item.pct })}
        {size ? ` · ${size}` : null}
      </span>
      {item.pct > 0 || item.status === 'downloading' ? <ProgressLine pct={item.pct} /> : null}
    </>
  );
}

function DownloadRow({ item }: { item: DownloadItem }) {
  const t = useTranslations('downloads');
  const durationLabel = useDurationLabel();
  const { remove } = useDownloadActions();
  const { book } = item;
  const unfinished = item.status !== 'done' && item.status !== 'failed';

  return (
    <li className="border-border flex items-center gap-3 border-b py-3 last:border-b-0 md:gap-4">
      <div className="size-14 shrink-0 rounded-md">
        <BookCover title={book.title} src={book.coverUrl} seed={book.slug} />
      </div>
      <div className="flex min-w-0 grow flex-col gap-1">
        <Link
          href={`/book/${book.slug}`}
          className="line-clamp-2 rounded-sm text-[14px] leading-5 font-semibold"
        >
          {book.title}
        </Link>
        <span className="text-muted-foreground truncate text-[12px] leading-4">
          {[book.author?.name, durationLabel(book.durationSeconds)].filter(Boolean).join(' · ')}
        </span>
        <Status item={item} />
      </div>
      <Button
        variant="ghost"
        size="icon"
        className="text-muted-foreground size-11 shrink-0 md:size-9"
        aria-label={t(unfinished ? 'cancelLabel' : 'removeLabel', { title: book.title })}
        onClick={() => void remove(item.bookId)}
      >
        {unfinished ? <RiCloseLine aria-hidden /> : <RiDeleteBinLine aria-hidden />}
      </Button>
    </li>
  );
}

/** Free space, asked again whenever a file arrives or goes. */
function useFreeSpace(changed: number): number | undefined {
  const [free, setFree] = useState<number>();
  useEffect(() => {
    let current = true;
    freeSpace().then(
      (bytes) => current && setFree(bytes),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [changed]);
  return free;
}

function StorageCard({ items }: { items: readonly DownloadItem[] }) {
  const t = useTranslations('downloads');
  const sizeLabel = useSizeLabel();
  const used = items.reduce((total, item) => total + item.savedBytes, 0);
  // Asked once per whole percent of any book, not for every piece that arrives.
  const free = useFreeSpace(items.reduce((total, item) => total + item.pct + 1, 0));

  return (
    <section className="bg-card border-border flex flex-col gap-3 rounded-xl border p-4 md:p-5">
      <h2 className="text-label flex items-center gap-2">
        <RiHardDrive3Line size={18} aria-hidden />
        {t('onDevice')}
      </h2>
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span
          data-testid="downloads-used"
          className="font-heading text-[26px] leading-8 font-semibold tracking-[-0.02em]"
        >
          {sizeLabel(used)}
        </span>
        {free !== undefined ? (
          <span className="text-muted-foreground text-[12px]">
            {t('free', { size: sizeLabel(free) })}
          </span>
        ) : null}
      </p>
      {free !== undefined && used + free > 0 ? (
        <ProgressLine pct={(used / (used + free)) * 100} />
      ) : null}
    </section>
  );
}

/** Downloads (canvas: Downloads, MDownloads): what is on this device, with sizes. */
export function DownloadsView() {
  const t = useTranslations('downloads');
  const { ready, items } = useDownloads();
  const showSkeleton = useDelayedLoading(!ready);
  const busy = items.some((item) => item.status !== 'done' && item.status !== 'failed');

  return (
    <div className="@container flex flex-col gap-5 px-4 pt-2 pb-6 md:px-6 md:pt-5 lg:px-8 lg:pt-7">
      <header className="flex flex-col gap-1">
        <h1 className="font-heading text-[26px] leading-8 font-semibold tracking-[-0.02em] md:text-[30px] md:leading-9 md:tracking-[-0.025em]">
          {t('title')}
        </h1>
        <p className="text-muted-foreground text-[14px]">{t('subtitle')}</p>
      </header>

      <div className="grid items-start gap-5 @4xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-3">
          {busy ? (
            <p className="text-muted-foreground flex gap-2 text-[13px] leading-5">
              <RiInformationLine size={18} aria-hidden className="mt-px shrink-0" />
              {t('keepOpen')}
            </p>
          ) : null}
          {!ready ? (
            showSkeleton ? (
              <Skeleton className="h-40 rounded-xl" />
            ) : null
          ) : items.length === 0 ? (
            <div
              data-testid="downloads-empty"
              className="flex flex-col items-center gap-3 px-4 py-16 text-center"
            >
              <RiDownload2Line aria-hidden size={32} className="text-muted-foreground" />
              <h2 className="font-heading text-[18px] leading-6 font-semibold">
                {t('emptyTitle')}
              </h2>
              <p className="text-muted-foreground max-w-sm text-[14px] leading-5">
                {t('emptyBody')}
              </p>
              <Link href="/explore" className={buttonVariants({ variant: 'default', size: 'lg' })}>
                {t('explore')}
              </Link>
            </div>
          ) : (
            <ul
              aria-label={t('title')}
              className="@4xl:bg-card @4xl:border-border @4xl:rounded-xl @4xl:border @4xl:px-5"
            >
              {items.map((item) => (
                <DownloadRow key={item.bookId} item={item} />
              ))}
            </ul>
          )}
        </div>

        <aside className="flex flex-col gap-4">
          <StorageCard items={items} />
          <Card title={t('settings')}>
            <DownloadSettingsRows />
          </Card>
          <p className="text-muted-foreground flex gap-2 text-[12px] leading-[18px]">
            <RiInformationLine size={16} aria-hidden className="mt-px shrink-0" />
            {t('note')}
          </p>
        </aside>
      </div>
    </div>
  );
}
