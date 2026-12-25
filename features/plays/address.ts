import { createHmac } from 'node:crypto';
import { isIPv6 } from 'node:net';

const MAX_ADDRESS_LENGTH = 64;

function usable(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length <= MAX_ADDRESS_LENGTH ? trimmed : null;
}

/** The network part (/64) of an IPv6 address: one customer usually has all the rest. */
function ipv6Network(ip: string): string {
  const [head = '', tail] = ip.toLowerCase().split('%')[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups =
    tail === undefined
      ? left
      : [
          ...left,
          ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'),
          ...right,
        ];
  return groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':');
}

/**
 * The caller's address as Vercel reports it. Vercel sets these headers itself and overwrites
 * any value the client sends, so they can be trusted there. Without one (local runs) every
 * caller shares the "unknown" bucket.
 */
export function clientAddress(headers: Headers): string {
  const ip =
    usable(headers.get('x-real-ip')) ??
    usable(headers.get('x-forwarded-for')?.split(',')[0]) ??
    'unknown';
  // An IPv4 address written as IPv6 (::ffff:1.2.3.4) is still one address.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  return isIPv6(ip) ? ipv6Network(ip) : ip;
}

/**
 * What is stored for an address: a keyed hash that also depends on the day, so the table never
 * holds an IP and nobody can be followed from one day to the next.
 */
export function addressKey(address: string, day: string, secret: string): string {
  return createHmac('sha256', secret).update(`plays:${day}:${address}`).digest('hex').slice(0, 32);
}
