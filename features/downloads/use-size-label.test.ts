import { describe, expect, it } from 'vitest';
import { formatSize } from './use-size-label';

const plain = (text: string) => text.replace(/\s/g, ' ');

describe('formatSize', () => {
  it('picks a unit a person would', () => {
    expect(plain(formatSize(0, 'en'))).toBe('0 kB');
    expect(plain(formatSize(65_151, 'en'))).toBe('65 kB');
    expect(plain(formatSize(412_300_000, 'en'))).toBe('412 MB');
    expect(plain(formatSize(1_620_000_000, 'en'))).toBe('1.6 GB');
  });
  it('speaks Ukrainian', () => {
    expect(plain(formatSize(1_620_000_000, 'uk'))).toBe('1,6 ГБ');
  });
});
