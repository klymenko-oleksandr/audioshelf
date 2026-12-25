import { describe, expect, it } from 'vitest';
import { playDay, playThresholdMs } from './rules';

describe('playThresholdMs', () => {
  it('is a minute, or half of a short recording', () => {
    expect(playThresholdMs(36_000)).toBe(60_000);
    expect(playThresholdMs(120)).toBe(60_000);
    expect(playThresholdMs(16)).toBe(8_000);
  });

  it('stays a minute when the duration is not known', () => {
    expect(playThresholdMs(0)).toBe(60_000);
    expect(playThresholdMs(Number.NaN)).toBe(60_000);
  });
});

describe('playDay', () => {
  it('changes at midnight UTC', () => {
    expect(playDay(Date.parse('2026-12-25T23:59:59.999Z'))).toBe('2026-12-25');
    expect(playDay(Date.parse('2026-12-26T00:00:00Z'))).toBe('2026-12-26');
  });
});
