import type { BookSummary } from '@/features/catalogue/data/queries';
import type { PlayerBook } from '@/features/player/core/types';

export type DownloadFailure = 'network' | 'space';

/** One book on this device, or on its way here. Never synced (PRD: Downloads and offline). */
export interface DownloadRecord {
  bookId: string;
  addedAt: number;
  /** Card data, so the Downloads page needs no network. */
  book: BookSummary;
  /** Tracks and chapters, so the book plays without the server. Unknown until it is fetched. */
  player?: PlayerBook;
  /** The files that are completely saved: track URL → bytes. */
  files: Record<string, number>;
  /** Every track is saved. */
  completedAt?: number;
  failure?: { reason: DownloadFailure; needBytes?: number; freeBytes?: number };
  /**
   * Removed by the listener. The files go when the Undo toast closes, or on the next app open
   * if the tab closed first.
   */
  removedAt?: number;
}

export interface DownloadSettings {
  /** Wait while the browser says the connection is mobile data. */
  wifiOnly: boolean;
  /** Remove a book 7 days after it was finished. */
  autoRemove: boolean;
}

export const DEFAULT_DOWNLOAD_SETTINGS: Readonly<DownloadSettings> = Object.freeze({
  wifiOnly: true,
  autoRemove: false,
});

export type DownloadStatus =
  /** In line, or being downloaded by another tab. */
  'queued' | 'waiting-network' | 'waiting-wifi' | 'downloading' | 'done' | 'failed';

/** What the UI shows for one book. */
export interface DownloadItem {
  bookId: string;
  book: BookSummary;
  status: DownloadStatus;
  failure?: DownloadRecord['failure'];
  addedAt: number;
  /** Bytes on the device. */
  savedBytes: number;
  /** Size of the whole book; partly estimated until it is downloaded. 0 = not known yet. */
  totalBytes: number;
  /** 0–100, whole numbers. */
  pct: number;
}
