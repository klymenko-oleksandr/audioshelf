import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DownloadsView } from '@/features/downloads/components/downloads-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('downloads');
  return { title: t('title') };
}

export default function DownloadsPage() {
  return <DownloadsView />;
}
