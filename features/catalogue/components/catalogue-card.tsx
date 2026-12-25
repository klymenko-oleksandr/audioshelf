'use client';

import { useTranslations } from 'next-intl';
import {
  useBookDownload,
  useDownloadActions,
  type BookDownload,
} from '@/features/downloads/use-downloads';
import { useBookFlags } from '@/features/library/flags/use-library-flags';
import { useDurationLabel } from '@/features/player/components/use-duration-label';
import { useBookProgress } from '@/features/player/player';
import { playBook } from '@/features/player/play-book';
import { useShare } from '@/features/share/share';
import type { BookSummary } from '../data/queries';
import { BookCard, type BookCardDownload } from './book-card';

/** Short language tag for the card's meta line: Ukrainian reads "UA" (not the code "uk"). */
export const languageTag = (language: string) =>
  language === 'uk' ? 'UA' : language.toUpperCase();

function cardDownload({ status, pct }: BookDownload): BookCardDownload {
  if (status === 'none' || status === 'done' || status === 'failed') return { status };
  return { status: 'downloading', pct, waiting: status !== 'downloading' };
}

/**
 * A catalogue book as a card, wired to the player, to this device's saved progress and
 * downloads, and to its likes and Listen later.
 */
export function CatalogueCard({ book, className }: { book: BookSummary; className?: string }) {
  const t = useTranslations('book');
  const durationLabel = useDurationLabel();
  const progress = useBookProgress(book.id);
  const flags = useBookFlags(book.id);
  const download = useBookDownload(book.id);
  const downloads = useDownloadActions();
  const share = useShare();

  return (
    <BookCard
      className={className}
      book={{
        slug: book.slug,
        title: book.title,
        author: book.author?.name ?? '',
        authorSlug: book.author?.slug ?? '',
        coverUrl: book.coverUrl,
        durationLabel: durationLabel(book.durationSeconds),
        language: languageTag(book.language),
        ongoing: book.ongoing,
      }}
      progressPct={
        progress && !progress.finished && book.durationSeconds > 0
          ? (progress.position / book.durationSeconds) * 100
          : 0
      }
      onPlay={() => void playBook(book.id, { failed: t('playFailed') })}
      liked={flags.liked}
      listenLater={flags.listenLater}
      onToggleLike={flags.toggleLike}
      onToggleListenLater={flags.toggleListenLater}
      download={cardDownload(download)}
      onToggleDownload={() => downloads.toggle(book, download.status)}
      onShare={() => share({ title: book.title, path: `/book/${book.slug}` })}
    />
  );
}
