/**
 * POST /api/player/books/:id/play, with everything it touches passed in, so it is tested without
 * Next.js. Public (guests count too) and without a body. It never says whether the play was
 * counted, so the limit cannot be probed.
 */
import { NextResponse } from 'next/server';
import { isSameOrigin } from '@/features/sync/handlers';
import { addressKey, clientAddress } from './address';
import { recordPlay, type PlaysDb } from './data';
import { playDay } from './rules';

export interface PlayDeps {
  db: () => PlaysDb;
  /** Keys the address hash. Without one nothing is counted. */
  secret: string | undefined;
  now?: () => number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEADERS = { 'Cache-Control': 'private, no-store, max-age=0' };

const error = (status: number, code: string) =>
  NextResponse.json({ error: code }, { status, headers: HEADERS });

export async function handlePlay(
  request: Request,
  bookId: string,
  { db, secret, now = Date.now }: PlayDeps,
): Promise<Response> {
  if (!isSameOrigin(request)) return error(403, 'forbidden');
  if (!UUID.test(bookId)) return error(404, 'not_found');
  if (!secret) {
    console.error('play not counted: ADMIN_SESSION_SECRET is not set');
    return error(503, 'unavailable');
  }
  try {
    const day = playDay(now());
    const outcome = await recordPlay(db(), {
      bookId,
      day,
      addressKey: addressKey(clientAddress(request.headers), day, secret),
    });
    if (outcome === 'unknown_book') return error(404, 'not_found');
    return new Response(null, { status: 204, headers: HEADERS });
  } catch (e) {
    console.error('play not counted', e);
    return error(500, 'internal');
  }
}
