// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { addressKey, clientAddress } from './address';

const from = (headers: Record<string, string>) => clientAddress(new Headers(headers));

describe('clientAddress', () => {
  it('prefers x-real-ip, then the first x-forwarded-for entry', () => {
    expect(from({ 'x-real-ip': '1.2.3.4', 'x-forwarded-for': '5.6.7.8' })).toBe('1.2.3.4');
    expect(from({ 'x-forwarded-for': '5.6.7.8, 10.0.0.1' })).toBe('5.6.7.8');
    expect(from({})).toBe('unknown');
    expect(from({ 'x-real-ip': 'x'.repeat(65) })).toBe('unknown');
  });

  it('treats an IPv6 /64 as one address, however it is written', () => {
    const same = ['2001:db8:0:1::1', '2001:0db8:0000:0001:ffff:0:0:2', '2001:DB8:0:1:a:b:c:d'];
    expect(new Set(same.map((ip) => from({ 'x-real-ip': ip })))).toEqual(new Set(['2001:db8:0:1']));
    expect(from({ 'x-real-ip': '2001:db8:0:2::1' })).toBe('2001:db8:0:2');
    expect(from({ 'x-real-ip': '2001:db8::1' })).toBe('2001:db8:0:0');
  });

  it('reads an IPv4 address written as IPv6', () => {
    expect(from({ 'x-real-ip': '::ffff:1.2.3.4' })).toBe('1.2.3.4');
  });
});

describe('addressKey', () => {
  it('depends on the address, the day and the secret, and does not contain the address', () => {
    const key = addressKey('1.2.3.4', '2026-12-25', 's');
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(addressKey('1.2.3.4', '2026-12-25', 's')).toBe(key);
    expect(addressKey('1.2.3.5', '2026-12-25', 's')).not.toBe(key);
    expect(addressKey('1.2.3.4', '2026-12-26', 's')).not.toBe(key);
    expect(addressKey('1.2.3.4', '2026-12-25', 'other')).not.toBe(key);
  });
});
