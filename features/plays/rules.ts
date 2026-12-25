/** What counts as a play, shared by the browser and the server. */

/** Real listening (not position) after which a book counts as played today. */
export const PLAY_THRESHOLD_MS = 60_000;

/** The threshold for a book: a recording shorter than two minutes counts at its half. */
export function playThresholdMs(durationSeconds: number): number {
  if (!(durationSeconds > 0)) return PLAY_THRESHOLD_MS;
  return Math.min(PLAY_THRESHOLD_MS, (durationSeconds * 1000) / 2);
}

/** The UTC day, `YYYY-MM-DD`. The browser and the server must agree on when a day starts. */
export const playDay = (now: number): string => new Date(now).toISOString().slice(0, 10);
