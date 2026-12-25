import { getPlayer } from '@/features/player/player';
import { attachPlayCounter, type ReportResult } from './counter';
import { createReportedPlays } from './reported';

/** Sends one play. A refusal (4xx) is final for today; no answer or a 5xx is tried again later. */
export async function sendPlay(bookId: string): Promise<ReportResult> {
  const response = await fetch(`/api/player/books/${encodeURIComponent(bookId)}/play`, {
    method: 'POST',
    keepalive: true,
  });
  return response.status < 500 ? 'done' : 'retry';
}

/** Counts plays in this tab's player. Returns a function that stops it. */
export function startPlayCounter(): () => void {
  return attachPlayCounter({
    player: getPlayer(),
    report: sendPlay,
    reported: createReportedPlays(() => window.localStorage),
  });
}
