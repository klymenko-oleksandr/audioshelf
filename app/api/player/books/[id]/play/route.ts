import { handlePlay } from '@/features/plays/handler';
import { getDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

/**
 * POST /api/player/books/:id/play — the browser has played this book for a minute today.
 * Public, no body; see `features/plays`.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handlePlay(request, (await params).id, {
    db: getDb,
    secret: process.env.ADMIN_SESSION_SECRET,
  });
}
