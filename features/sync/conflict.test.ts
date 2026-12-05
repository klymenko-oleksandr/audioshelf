import { describe, expect, it } from 'vitest';
import { CONFLICT_THRESHOLD_S, isConflict, type ConflictInput } from './conflict';
import { clockOffset, correctTimestamp } from './merge';

const ME = 'this-device';
const OTHER = 'other-device';
const T = 1_800_000_000_000;

const place = (position: number, updatedAt: number, extra: object = {}) => ({
  position,
  finished: false,
  updatedAt,
  ...extra,
});

function input(over: Partial<ConflictInput> = {}): ConflictInput {
  return {
    deviceId: ME,
    local: place(1000, T),
    incoming: { ...place(4000, T + 60_000), deviceId: OTHER },
    pushedAt: T,
    waiting: false,
    ...over,
  };
}

const incoming = (position: number, updatedAt = T + 60_000, extra: object = {}) => ({
  ...place(position, updatedAt, extra),
  deviceId: OTHER,
});

describe('isConflict', () => {
  it('asks when another device wrote a far place after this device last pushed', () => {
    expect(isConflict(input())).toBe(true);
  });

  it.each([
    [CONFLICT_THRESHOLD_S, false],
    [CONFLICT_THRESHOLD_S + 1, true],
    [-CONFLICT_THRESHOLD_S, false],
    [-(CONFLICT_THRESHOLD_S + 1), true],
  ])('a difference of %i s: %s', (diff, expected) => {
    expect(isConflict(input({ incoming: incoming(1000 + diff) }))).toBe(expected);
  });

  it('is 120 s', () => expect(CONFLICT_THRESHOLD_S).toBe(120));

  it('never asks about this device’s own write', () => {
    expect(isConflict(input({ incoming: { ...incoming(4000), deviceId: ME } }))).toBe(false);
  });

  it.each([T, T - 1])('ignores a write from before the last push (%i)', (at) => {
    expect(isConflict(input({ incoming: incoming(4000, at) }))).toBe(false);
  });

  it('asks when the other write is older than an unsent place here but newer than the push', () => {
    expect(isConflict(input({ local: place(1000, T + 120_000), waiting: true }))).toBe(true);
  });

  it('asks about a place played here that never reached the server', () => {
    expect(isConflict(input({ pushedAt: undefined, waiting: true }))).toBe(true);
  });

  it('does not ask when this device never played the book itself', () => {
    expect(isConflict(input({ pushedAt: undefined, waiting: false }))).toBe(false);
  });

  it('asks when only one side is finished, not when both are', () => {
    expect(isConflict(input({ incoming: incoming(4000, T + 1, { finished: true }) }))).toBe(true);
    expect(isConflict(input({ local: place(1000, T, { finished: true }) }))).toBe(true);
    expect(
      isConflict(
        input({
          local: place(1000, T, { finished: true }),
          incoming: incoming(4000, T + 1, { finished: true }),
        }),
      ),
    ).toBe(false);
  });

  it('treats an ongoing book (never finished) by position alone', () => {
    expect(isConflict(input({ incoming: incoming(1100) }))).toBe(false);
    expect(isConflict(input({ incoming: incoming(9000) }))).toBe(true);
  });

  it('never asks about tombstones or a book with no place here', () => {
    expect(isConflict(input({ local: undefined }))).toBe(false);
    expect(isConflict(input({ local: place(1000, T, { deletedAt: T }) }))).toBe(false);
    expect(isConflict(input({ incoming: incoming(4000, T + 1, { deletedAt: T + 1 }) }))).toBe(
      false,
    );
  });

  it.each([3_600_000, -3_600_000])('compares in this device’s time (clock off by %i)', (skew) => {
    const deviceNow = T + skew;
    const offset = clockOffset(T, deviceNow);
    // Server times brought into this device's time, as the pull does.
    const here = (server: number) => correctTimestamp(server, -offset, deviceNow);
    expect(
      isConflict(input({ pushedAt: deviceNow, incoming: incoming(4000, here(T + 60_000)) })),
    ).toBe(true);
    expect(
      isConflict(input({ pushedAt: deviceNow, incoming: incoming(4000, here(T - 60_000)) })),
    ).toBe(false);
  });
});
