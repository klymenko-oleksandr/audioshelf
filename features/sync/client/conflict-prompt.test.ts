// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chaptersFromTracks, type PlayerBook } from '@/features/player/core';
import type { ProgressRecord } from '@/features/player/storage/progress-store';
import { LocalDb } from '@/lib/local-db/db';
import { ConflictPrompt, PULL_WAIT_MS } from './conflict-prompt';
import { clearConflict, devicesKey, readConflict, saveConflict } from './conflicts';
import { OWNER_KEY } from './outbox';

const BOOK = '11111111-1111-4111-8111-111111111111';
const NOW = 1_800_000_000_000;
const tracks = [{ id: 't', url: 'u', duration: 3600 }];
const book: PlayerBook = {
  id: BOOK,
  slug: 'b',
  title: 'B',
  author: 'A',
  tracks,
  chapters: chaptersFromTracks(tracks, () => 'One'),
  ongoing: false,
};
const local: ProgressRecord = {
  bookId: BOOK,
  position: 100,
  duration: 3600,
  speed: 1,
  finished: false,
  updatedAt: NOW - 60_000,
};
const conflict = {
  bookId: BOOK,
  local,
  other: {
    position: 900,
    duration: 3600,
    speed: 1,
    finished: false,
    updatedAt: NOW - 1000,
    deviceId: 'phone',
  },
};

const dbs: LocalDb[] = [];

async function setup() {
  const db = new LocalDb(`prompt-${Math.random()}`);
  dbs.push(db);
  await db.meta.put({ key: OWNER_KEY, value: 'me' });
  await db.meta.put({ key: devicesKey('me'), value: [{ id: 'phone', name: 'Safari on iPhone' }] });
  const world = { signedIn: true, online: true };
  const pull = vi.fn(async (): Promise<unknown> => undefined);
  const playPlace = vi.fn();
  const onResolved = vi.fn();
  const make = () =>
    new ConflictPrompt({
      db,
      now: () => NOW,
      signedIn: () => world.signedIn,
      online: () => world.online,
      pull,
      player: { playPlace },
      onResolved,
    });
  return { db, world, pull, playPlace, onResolved, make, prompt: make() };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
  for (const db of dbs.splice(0)) db.close();
});

describe('Play', () => {
  it('is not held up for a guest', async () => {
    const t = await setup();
    t.world.signedIn = false;
    expect(t.prompt.beforePlay(book)).toBeNull();
    expect(t.pull).not.toHaveBeenCalled();
  });

  it('goes on after the pull when there is nothing to ask', async () => {
    const t = await setup();
    expect(await t.prompt.beforePlay(book)).toBe('go');
    expect(t.pull).toHaveBeenCalledTimes(1);
  });

  it('asks about what the pull brought', async () => {
    const t = await setup();
    t.pull.mockImplementation(() => saveConflict(t.db, 'me', conflict));
    expect(await t.prompt.beforePlay(book)).toBe('hold');
    expect(t.prompt.getQuestion()).toMatchObject({
      conflict,
      devices: [{ id: 'phone', name: 'Safari on iPhone' }],
    });
  });

  it('does not open over something the listener started meanwhile', async () => {
    const t = await setup();
    await saveConflict(t.db, 'me', conflict);
    expect(await t.prompt.beforePlay(book, () => false)).toBe('hold');
    expect(t.prompt.getQuestion()).toBeNull();
  });

  it(`waits no longer than ${PULL_WAIT_MS} ms`, async () => {
    const t = await setup();
    t.pull.mockImplementation(() => new Promise(() => {}));
    let verdict: string | undefined;
    void t.prompt.beforePlay(book)!.then((answer) => (verdict = answer));
    await vi.advanceTimersByTimeAsync(PULL_WAIT_MS - 1);
    expect(verdict).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(verdict).toBe('go'));
  });

  it('does not wait for a network that is not there, but asks what it already knows', async () => {
    const t = await setup();
    t.world.online = false;
    expect(await t.prompt.beforePlay(book)).toBe('go');
    await saveConflict(t.db, 'me', conflict);
    expect(await t.prompt.beforePlay(book)).toBe('hold');
    expect(t.pull).not.toHaveBeenCalled();
  });
});

describe('the answer', () => {
  async function asked() {
    const t = await setup();
    await saveConflict(t.db, 'me', conflict);
    await t.prompt.beforePlay(book);
    return t;
  }

  for (const [side, position] of [
    ['local', 100],
    ['other', 900],
  ] as const) {
    it(`saves, queues and plays the ${side} place`, async () => {
      const t = await asked();
      await t.prompt.choose(side);
      expect(await t.db.progress.get(BOOK)).toMatchObject({ position, updatedAt: NOW });
      expect(await t.db.outbox.toArray()).toMatchObject([{ owner: 'me', item: { position } }]);
      expect(t.playPlace).toHaveBeenCalledWith(book, expect.objectContaining({ position }), true);
      expect(t.onResolved).toHaveBeenCalled();
      expect(t.prompt.getQuestion()).toBeNull();
      expect(await t.prompt.beforePlay(book)).toBe('go');
    });
  }

  it('on closing keeps this place without playing, and does not ask again', async () => {
    const t = await asked();
    await t.prompt.dismiss();
    expect(await t.db.progress.get(BOOK)).toMatchObject({ position: 100, updatedAt: NOW });
    expect(t.playPlace).toHaveBeenCalledWith(book, expect.anything(), false);
    expect(await readConflict(t.db, 'me', BOOK)).toBeUndefined();
  });

  it('given in one tab closes the question in the other', async () => {
    const t = await asked();
    const other = t.make();
    await other.beforePlay(book);
    await t.prompt.choose('other');
    await other.recheck();
    expect(other.getQuestion()).toBeNull();
    expect(t.playPlace).toHaveBeenCalledTimes(1);
  });

  it('that comes second changes nothing', async () => {
    const t = await asked();
    const other = t.make();
    await other.beforePlay(book);
    await t.prompt.choose('other');
    await other.choose('local');
    expect(await t.db.progress.get(BOOK)).toMatchObject({ position: 900 });
    expect(t.playPlace).toHaveBeenCalledTimes(1);
    expect(other.getQuestion()).toBeNull();
  });

  it('is not needed once the pair is gone', async () => {
    const t = await asked();
    await clearConflict(t.db, 'me', BOOK);
    await t.prompt.recheck();
    expect(t.prompt.getQuestion()).toBeNull();
  });
});
