import { expect, test, type Page } from '@playwright/test';
import { signIn } from './session';

// Read-only (Phase 6d-1): the sync conflict prompt in a real browser. The sync routes are
// answered here, the session is faked, and the book is answered with long silent tracks (the
// seeded ones are too short for two places to be more than two minutes apart). Nothing is
// written anywhere.
test.use({ locale: 'en-US', viewport: { width: 1440, height: 1024 } });

const TRY_TONY = '30000000-0000-4000-8000-000000000001';
const PHONE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TRACK_S = 1200;

/** `seconds` of silence: 8 kHz, 8 bit, mono. */
function silence(seconds: number): Buffer {
  const data = 8000 * seconds;
  const wav = Buffer.alloc(44 + data, 128);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + data, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(data, 40);
  return wav;
}

interface Push {
  changes: { progress: { bookId: string; position: number; updatedAt: number }[] };
}

async function fakes(page: Page) {
  const audio = silence(TRACK_S);
  await page.route('**/e2e-long.wav', (route) => {
    const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range ?? '');
    if (!range) return route.fulfill({ body: audio, contentType: 'audio/wav' });
    const from = Number(range[1]);
    const to = range[2] ? Number(range[2]) : audio.length - 1;
    return route.fulfill({
      status: 206,
      body: audio.subarray(from, to + 1),
      contentType: 'audio/wav',
      headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${from}-${to}/${audio.length}` },
    });
  });
  await page.route(`**/api/player/books/${TRY_TONY}`, async (route) => {
    const response = await route.fetch();
    const book = await response.json();
    const names = ['Перший тон', 'Другий тон', 'Третій тон'];
    await route.fulfill({
      json: {
        ...book,
        tracks: names.map((_, i) => ({ id: `t${i}`, url: '/e2e-long.wav', duration: TRACK_S })),
        chapters: names.map((title, i) => ({
          ...book.chapters[i],
          title,
          start: i * TRACK_S,
          end: (i + 1) * TRACK_S,
        })),
      },
    });
  });

  const pushes: Push[] = [];
  let waiting: object[] = [];
  let seq = 0;
  await page.route('**/api/sync/**', async (route) => {
    const base = { ok: true, serverNow: Date.now() };
    if (route.request().method() === 'POST') {
      pushes.push(route.request().postDataJSON() as Push);
      return route.fulfill({ json: { ...base, cursor: seq, applied: {}, dropped: [] } });
    }
    const progress = waiting;
    waiting = [];
    seq += 1;
    return route.fulfill({
      json: {
        ...base,
        cursor: seq,
        hasMore: false,
        progress,
        flags: [],
        history: [],
        settings: [],
        devices: [{ id: PHONE, name: 'Safari on iPhone', lastPushAt: Date.now() }],
      },
    });
  });

  return {
    positions: () => pushes.flatMap((push) => push.changes.progress),
    /** A place the phone wrote, for the next pull. */
    phone(position: number) {
      waiting = [
        {
          bookId: TRY_TONY,
          position,
          duration: TRACK_S * 3,
          speed: 1,
          finished: false,
          pausedAt: null,
          dismissedAt: null,
          deletedAt: null,
          updatedAt: Date.now(),
          deviceId: PHONE,
          seq: 1,
        },
      ];
    },
  };
}

const player = (page: Page) => page.getByRole('region', { name: 'Player' });

/** Signed in, the book played here for a moment and paused, and that place pushed. */
async function listenHere(page: Page) {
  const server = await fakes(page);
  await signIn(page);
  await page.goto('/book/try-tony');
  await page
    .getByRole('main')
    .getByRole('button', { name: /Перший тон/ })
    .click();
  await expect(player(page).getByRole('button', { name: 'Pause' })).toBeVisible();
  await page.waitForTimeout(1200);
  await player(page).getByRole('button', { name: 'Pause' }).click();
  await expect.poll(() => server.positions().at(-1)?.position ?? 0).toBeGreaterThan(0);
  return server;
}

const lastPush = (server: Awaited<ReturnType<typeof fakes>>) => server.positions().at(-1)!;

test('Play asks which place, and a jump plays and pushes the other one', async ({ page }) => {
  const server = await listenHere(page);
  server.phone(1500);
  await player(page).getByRole('button', { name: 'Play', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'You got further on Safari on iPhone' });
  await expect(dialog.getByTestId('conflict-local')).toContainText('This device');
  await expect(dialog.getByTestId('conflict-other')).toContainText('Другий тон · 5:00');
  await expect(dialog.getByTestId('conflict-other')).toContainText('Furthest');
  await expect(player(page).getByRole('button', { name: 'Pause' })).toHaveCount(0);
  await page.waitForTimeout(400); // the dialog fades in
  await page.screenshot({ path: 'test-results/conflict-desktop.png' });

  await dialog.getByRole('button', { name: 'Jump to Safari on iPhone' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(player(page).getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect.poll(() => lastPush(server).position).toBeGreaterThanOrEqual(1500);
});

test('the question works on top of the full-screen player', async ({ page }) => {
  const server = await listenHere(page);
  await player(page)
    .getByRole('button', { name: /Open player/ })
    .first()
    .click();
  await expect(page).toHaveURL(/#player$/);
  server.phone(1500);
  const full = page.getByRole('dialog').first();
  await full.getByRole('button', { name: 'Play', exact: true }).click();
  const question = page.getByRole('dialog', { name: /You got further/ });
  await question.getByRole('button', { name: 'Keep this device' }).click();
  await expect(question).toHaveCount(0);
  await expect(page).toHaveURL(/#player$/);
  await expect(page.getByRole('button', { name: 'Pause', exact: true }).first()).toBeVisible();
  expect(lastPush(server).position).toBeLessThan(60);
});

test('closing keeps this place and does not ask again', async ({ page }) => {
  const server = await listenHere(page);
  const here = lastPush(server).position;
  server.phone(1500);
  await player(page).getByRole('button', { name: 'Play', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /You got further/ });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => lastPush(server).position).toBeCloseTo(here, 1);

  await player(page).getByRole('button', { name: 'Play', exact: true }).click();
  await expect(player(page).getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect(dialog).toHaveCount(0);
});

test('arrow keys do not move the book under the question', async ({ page }) => {
  const server = await listenHere(page);
  server.phone(1500);
  await player(page).getByRole('button', { name: 'Play', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /You got further/ });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(500);
  await dialog.getByRole('button', { name: 'Jump to Safari on iPhone' }).click();
  await expect(player(page).getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect.poll(() => lastPush(server).position).toBeGreaterThanOrEqual(1500);
});

test('a reopened book takes a close newer place silently', async ({ page }) => {
  const server = await listenHere(page);
  server.phone(90);
  await page.reload();
  await expect(player(page)).toContainText('1:30');
  await player(page).getByRole('button', { name: 'Play', exact: true }).click();
  await expect(player(page).getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Play does not wait long for a server that does not answer', async ({ page }) => {
  await listenHere(page);
  await page.route('**/api/sync/pull**', () => {});
  await player(page).getByRole('button', { name: 'Play', exact: true }).click();
  await expect(player(page).getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 4000 });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, locale: 'uk-UA', hasTouch: true });

  test('the question is a sheet that Back closes', async ({ page }) => {
    const server = await fakes(page);
    await signIn(page);
    await page.goto('/book/try-tony');
    await page
      .getByRole('main')
      .getByRole('button', { name: /Перший тон/ })
      .click();
    const mini = page.getByRole('region', { name: 'Програвач' }).filter({ visible: true });
    await expect(mini.getByRole('button', { name: 'Пауза' })).toBeVisible();
    await page.waitForTimeout(1200);
    await mini.getByRole('button', { name: 'Пауза' }).click();
    await expect.poll(() => server.positions().at(-1)?.position ?? 0).toBeGreaterThan(0);

    server.phone(1500);
    await mini.getByRole('button', { name: 'Відтворити', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: /Далі прослухано/ });
    await expect(sheet.getByTestId('conflict-other')).toContainText('Найдалі');
    await page.waitForTimeout(400);
    await page.screenshot({ path: 'test-results/conflict-phone-uk.png' });

    await page.goBack();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(/\/book\/try-tony$/);
    await mini.getByRole('button', { name: 'Відтворити', exact: true }).click();
    await expect(mini.getByRole('button', { name: 'Пауза' })).toBeVisible();
    await expect(sheet).toHaveCount(0);
  });
});
