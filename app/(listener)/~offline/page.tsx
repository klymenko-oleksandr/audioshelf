import { RiWifiOffLine } from '@remixicon/react';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { OfflineActions } from '@/features/downloads/components/offline-actions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('offline');
  return { title: t('title'), robots: { index: false } };
}

/**
 * Shown by the service worker, at the address the listener asked for, when that page is not
 * saved and there is no network. The shell and the player around it work.
 */
export default async function OfflinePage() {
  const t = await getTranslations('offline');

  return (
    <div className="grid grow place-items-center p-8">
      <div className="flex max-w-[460px] flex-col items-center gap-4 text-center">
        <RiWifiOffLine size={48} aria-hidden className="text-muted-foreground" />
        <h1 className="font-heading text-[26px] leading-8 font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground">{t('body')}</p>
        <OfflineActions retryLabel={t('retry')} libraryLabel={t('library')} />
      </div>
    </div>
  );
}
