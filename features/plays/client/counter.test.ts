import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IDLE_STATE, type PlayerState } from '@/features/player/engine/audio-engine';
import { attachPlayCounter, MAX_GAP_MS, type ReportResult } from './counter';
import { createReportedPlays, REPORTED_KEY } from './reported';

const NOON = Date.parse('2026-12-25T12:00:00Z');
const bookState = (id: string, status: PlayerState['status'], duration = 3600): PlayerState => ({
  ...IDLE_STATE,
  status,
  duration,
  book: { id, slug: id, title: id, author: '', tracks: [], chapters: [], ongoing: false },
});

function setup(start = NOON) {
  let clock = start;
  let state: PlayerState = IDLE_STATE;
  const listeners = new Set<() => void>();
  const report = vi.fn<(bookId: string) => Promise<ReportResult>>(async () => 'done');
  const emit = () => listeners.forEach((listener) => listener());
  const detach = attachPlayCounter({
    player: {
      getState: () => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    report,
    reported: createReportedPlays(() => localStorage),
    now: () => clock,
  });
  return {
    report,
    detach,
    set(next: PlayerState) {
      state = next;
      emit();
    },
    /** Time passes with an update every second, as during playback. */
    async pass(seconds: number) {
      for (let i = 0; i < seconds; i++) {
        clock += 1000;
        emit();
        await Promise.resolve();
      }
      await new Promise((resolve) => setTimeout(resolve));
    },
    jump(ms: number) {
      clock += ms;
      emit();
    },
  };
}

beforeEach(() => localStorage.clear());

describe('attachPlayCounter', () => {
  it('reports a book once after a minute of playing', async () => {
    const t = setup();
    t.set(bookState('a', 'playing'));
    await t.pass(59);
    expect(t.report).not.toHaveBeenCalled();
    await t.pass(1);
    expect(t.report).toHaveBeenCalledExactlyOnceWith('a');
    await t.pass(300);
    expect(t.report).toHaveBeenCalledTimes(1);
  });

  it('does not count pauses, loading or buffering, and adds up the parts between them', async () => {
    const t = setup();
    t.set(bookState('a', 'playing'));
    await t.pass(30);
    for (const status of ['paused', 'loading', 'buffering'] as const) {
      t.set(bookState('a', status));
      await t.pass(100);
    }
    t.set(bookState('a', 'playing'));
    await t.pass(29);
    expect(t.report).not.toHaveBeenCalled();
    await t.pass(1);
    expect(t.report).toHaveBeenCalledTimes(1);
  });

  it('ignores a gap too long to be playback (the computer slept)', async () => {
    const t = setup();
    t.set(bookState('a', 'playing'));
    t.jump(MAX_GAP_MS + 1);
    t.jump(3_600_000);
    await t.pass(59);
    expect(t.report).not.toHaveBeenCalled();
  });

  it('starts again for another book', async () => {
    const t = setup();
    t.set(bookState('a', 'playing'));
    await t.pass(50);
    t.set(bookState('b', 'playing'));
    await t.pass(50);
    expect(t.report).not.toHaveBeenCalled();
    await t.pass(10);
    expect(t.report).toHaveBeenCalledExactlyOnceWith('b');
  });

  it('counts the same book again on the next UTC day', async () => {
    const t = setup(Date.parse('2026-12-25T23:58:00Z'));
    t.set(bookState('a', 'playing'));
    await t.pass(60);
    expect(t.report).toHaveBeenCalledTimes(1);
    await t.pass(120);
    expect(t.report).toHaveBeenCalledTimes(2);
  });

  it('counts a short recording at its half', async () => {
    const t = setup();
    t.set(bookState('a', 'playing', 16));
    await t.pass(8);
    expect(t.report).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no answer', () => Promise.reject(new Error('offline'))],
    ['a server error', async () => 'retry' as const],
  ])('after %s tries again only after another minute', async (_name, answer) => {
    const t = setup();
    t.report.mockImplementationOnce(answer);
    t.set(bookState('a', 'playing'));
    await t.pass(60);
    expect(t.report).toHaveBeenCalledTimes(1);
    await t.pass(59);
    expect(t.report).toHaveBeenCalledTimes(1);
    await t.pass(1);
    expect(t.report).toHaveBeenCalledTimes(2);
    await t.pass(120);
    expect(t.report).toHaveBeenCalledTimes(2);
  });

  it('remembers today across a reload, and stops when detached', async () => {
    const first = setup();
    first.set(bookState('a', 'playing'));
    await first.pass(60);
    const second = setup();
    second.set(bookState('a', 'playing'));
    await second.pass(120);
    expect(second.report).not.toHaveBeenCalled();
    second.set(bookState('b', 'playing'));
    second.detach();
    await second.pass(120);
    expect(second.report).not.toHaveBeenCalled();
  });
});

describe('createReportedPlays', () => {
  it('keeps only one day', () => {
    const reported = createReportedPlays(() => localStorage);
    reported.add('a', '2026-12-25');
    reported.add('b', '2026-12-25');
    expect(reported.has('a', '2026-12-25')).toBe(true);
    reported.add('c', '2026-12-26');
    expect(reported.has('a', '2026-12-26')).toBe(false);
    expect(JSON.parse(localStorage.getItem(REPORTED_KEY)!)).toEqual({
      day: '2026-12-26',
      books: ['c'],
    });
  });

  it('works from memory when storage is blocked, and survives damaged data', () => {
    const blocked = createReportedPlays(() => {
      throw new Error('blocked');
    });
    blocked.add('a', '2026-12-25');
    expect(blocked.has('a', '2026-12-25')).toBe(true);
    localStorage.setItem(REPORTED_KEY, '{oops');
    expect(createReportedPlays(() => localStorage).has('a', '2026-12-25')).toBe(false);
  });
});
