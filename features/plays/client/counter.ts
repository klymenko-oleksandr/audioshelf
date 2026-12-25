import type { PlayerState } from '@/features/player/engine/audio-engine';
import { playDay, playThresholdMs } from '../rules';
import type { ReportedPlays } from './reported';

/**
 * The longest gap between two player updates that still counts as listening. While audio
 * plays, updates come several times a second (about one a second in a hidden tab); a longer
 * gap means the computer slept or the page was frozen.
 */
export const MAX_GAP_MS = 5_000;

/** `done`: the server answered and must not be asked again today. `retry`: it did not. */
export type ReportResult = 'done' | 'retry';

export interface PlayCounterOptions {
  player: { getState(): PlayerState; subscribe(listener: () => void): () => void };
  report: (bookId: string) => Promise<ReportResult>;
  reported: ReportedPlays;
  now?: () => number;
}

/**
 * Counts plays: once a book has really been playing for a minute (`playThresholdMs`), tells the
 * server, at most once per book and day in this browser. It only watches the player, so it can
 * never disturb playback. Pauses and buffering do not count, and speed does not matter: this is
 * the listener's time, not book time. Switching books or a new day starts the minute again.
 *
 * Returns a function that detaches it.
 */
export function attachPlayCounter({
  player,
  report,
  reported,
  now = Date.now,
}: PlayCounterOptions): () => void {
  let bookId: string | null = null;
  let day = '';
  let listenedMs = 0;
  /** When the last update came, if the book was playing then. */
  let playingSince: number | null = null;
  let sending = false;

  const update = () => {
    const { book, status, duration } = player.getState();
    const at = now();
    const today = playDay(at);
    if ((book?.id ?? null) !== bookId || today !== day) {
      bookId = book?.id ?? null;
      day = today;
      listenedMs = 0;
      playingSince = null;
    }
    if (playingSince !== null) {
      const gap = at - playingSince;
      if (gap > 0 && gap <= MAX_GAP_MS) listenedMs += gap;
    }
    playingSince = status === 'playing' ? at : null;

    if (!book || sending || listenedMs < playThresholdMs(duration)) return;
    // Start over: after a failed report the next try comes after another minute of listening.
    listenedMs = 0;
    if (reported.has(book.id, today)) return;
    sending = true;
    void report(book.id)
      .catch((): ReportResult => 'retry')
      .then((result) => {
        if (result === 'done') reported.add(book.id, today);
        sending = false;
      });
  };

  update();
  return player.subscribe(update);
}
