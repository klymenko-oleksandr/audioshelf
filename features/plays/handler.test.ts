// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '@/db/schema';
import { createTestDb } from '@/tests/test-db';
import { MAX_PLAYS_PER_ADDRESS } from './data';
import { handlePlay } from './handler';

const DAY = Date.parse('2026-12-25T12:00:00Z');
const NEXT_DAY = DAY + 86_400_000;
let t: Awaited<ReturnType<typeof createTestDb>>;
const ids: Record<string, string> = {};

beforeAll(async () => {
  t = await createTestDb();
  const add = async (slug: string, values: Partial<typeof schema.books.$inferInsert>) => {
    const [book] = await t.db
      .insert(schema.books)
      .values({ slug, title: slug, status: 'published', publishedAt: new Date(), ...values })
      .returning();
    ids[slug] = book!.id;
  };
  await add('live', {});
  await add('other', {});
  await add('draft', { status: 'draft', publishedAt: null });
  await add('deleted', { deletedAt: new Date() });
}, 60_000);
afterAll(() => t.close());
beforeEach(async () => {
  await t.db.delete(schema.bookPlays);
  await t.db.delete(schema.bookPlayLimits);
});

const play = (
  book: string,
  { ip = '1.1.1.1', now = DAY, headers = {}, secret = 'secret' as string | undefined } = {},
) =>
  handlePlay(
    new Request(`https://app.test/api/player/books/${book}/play`, {
      method: 'POST',
      headers: { 'x-real-ip': ip, 'sec-fetch-site': 'same-origin', ...headers },
    }),
    ids[book] ?? book,
    { db: () => t.db, secret, now: () => now },
  );
const plays = () =>
  t.db
    .select({
      bookId: schema.bookPlays.bookId,
      day: schema.bookPlays.day,
      plays: schema.bookPlays.plays,
    })
    .from(schema.bookPlays)
    .orderBy(schema.bookPlays.day);

describe('handlePlay', () => {
  it('counts plays per book and day', async () => {
    expect((await play('live')).status).toBe(204);
    await play('live', { ip: '2.2.2.2' });
    await play('live', { now: NEXT_DAY });
    expect(await plays()).toEqual([
      { bookId: ids.live, day: '2026-12-25', plays: 2 },
      { bookId: ids.live, day: '2026-12-26', plays: 1 },
    ]);
  });

  it('stops at the limit per address and book, without saying so', async () => {
    for (let i = 0; i < MAX_PLAYS_PER_ADDRESS + 3; i++) {
      expect((await play('live')).status).toBe(204);
    }
    expect((await plays())[0]?.plays).toBe(MAX_PLAYS_PER_ADDRESS);
    // Another address, another book and another day have their own share.
    await play('live', { ip: '2.2.2.2' });
    await play('other');
    expect((await plays()).map((row) => row.plays).sort()).toEqual([1, MAX_PLAYS_PER_ADDRESS + 1]);
    await play('live', { now: NEXT_DAY });
    expect((await plays()).at(-1)).toEqual({ bookId: ids.live, day: '2026-12-26', plays: 1 });
  });

  it('stores no address, and clears the limits of past days', async () => {
    await play('live', { ip: '203.0.113.7' });
    const [row] = await t.db.select().from(schema.bookPlayLimits);
    expect(JSON.stringify(row)).not.toContain('203.0.113.7');
    await play('other', { now: NEXT_DAY });
    const left = await t.db.select().from(schema.bookPlayLimits);
    expect(left.map((limit) => limit.day)).toEqual(['2026-12-26']);
  });

  it.each(['draft', 'deleted', 'not-a-uuid', '99999999-9999-4999-8999-999999999999'])(
    'answers 404 for %s and stores nothing',
    async (book) => {
      expect((await play(book)).status).toBe(404);
      expect(await plays()).toEqual([]);
      expect(await t.db.select().from(schema.bookPlayLimits)).toEqual([]);
    },
  );

  it('refuses other sites', async () => {
    expect((await play('live', { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect(await plays()).toEqual([]);
  });

  it('counts nothing without a secret, and hides a database failure', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const request = () => new Request('https://app.test/x', { method: 'POST' });
    const none = await handlePlay(request(), ids.live!, { db: () => t.db, secret: undefined });
    expect(none.status).toBe(503);
    const broken = await handlePlay(request(), ids.live!, {
      db: () => {
        throw new Error('password in here');
      },
      secret: 's',
    });
    expect(broken.status).toBe(500);
    expect(await broken.text()).not.toContain('password');
    log.mockRestore();
  });

  it('goes away with its book', async () => {
    const [book] = await t.db
      .insert(schema.books)
      .values({ slug: 'gone', title: 'gone', status: 'published' })
      .returning();
    ids.gone = book!.id;
    await play('gone');
    await t.client.query('delete from books where id = $1', [book!.id]);
    expect(await plays()).toEqual([]);
  });
});

describe('migration 0007', () => {
  it('keeps the Supabase API roles out', async () => {
    const { rows } = await t.client.query(`
      select c.relname, c.relrowsecurity as rls,
        has_table_privilege('anon', c.oid, 'select,insert,update,delete') as anon,
        has_table_privilege('authenticated', c.oid, 'select,insert,update,delete') as authenticated
      from pg_class c where c.relname in ('book_plays', 'book_play_limits') order by 1`);
    const closed = { rls: true, anon: false, authenticated: false };
    expect(rows).toEqual([
      { relname: 'book_play_limits', ...closed },
      { relname: 'book_plays', ...closed },
    ]);
  });
});
