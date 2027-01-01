'use client';

import { RiArrowRightSLine, RiDownload2Line } from '@remixicon/react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useDownloads } from '../use-downloads';
import { useSizeLabel } from '../use-size-label';

/** The way to Downloads on a phone, whose tab bar has no room for it (canvas: MLibrary). */
export function DownloadsLink() {
  const t = useTranslations('downloads');
  const sizeLabel = useSizeLabel();
  const { items } = useDownloads();
  const bytes = items.reduce((total, item) => total + item.savedBytes, 0);

  return (
    <Link
      href="/downloads"
      className="bg-card border-border flex min-h-14 items-center gap-3 rounded-xl border px-3 py-2 shadow-sm md:hidden"
    >
      <span className="bg-secondary grid size-9 shrink-0 place-items-center rounded-md">
        <RiDownload2Line size={20} aria-hidden />
      </span>
      <span className="flex min-w-0 grow flex-col">
        <span className="text-[13px] font-semibold">{t('title')}</span>
        <span className="text-muted-foreground text-[11px]">
          {items.length > 0
            ? t('summary', { count: items.length, size: sizeLabel(bytes) })
            : t('summaryEmpty')}
        </span>
      </span>
      <RiArrowRightSLine size={20} aria-hidden className="text-muted-foreground" />
    </Link>
  );
}
