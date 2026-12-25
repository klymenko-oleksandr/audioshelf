import { expect, test } from '@playwright/test';
import { TARGETS_DEPLOYMENT, withE2eSql } from './fixtures/e2e-records';

test.skip(TARGETS_DEPLOYMENT, 'writes to the database: only against the throwaway e2e database');
test.use({ locale: 'en-US', viewport: { width: 1440, height: 1024 } });

const BOOK = '30000000-0000-4000-8000-000000000001'; // "Три тони", 16 s: counts after 8 s
const playsToday = () =>
  withE2eSql(async (sql) => {
    const day = new Date().toISOString().slice(0, 10);
    const [row] = await sql`select plays from book_plays where book_id = ${BOOK} and day = ${day}`;
    return Number(row?.plays ?? 0);
  });
const clear = () =>
  withE2eSql(async (sql) => {
    await sql`delete from book_plays where book_id = ${BOOK}`;
    await sql`delete from book_play_limits where book_id = ${BOOK}`;
  });

test.beforeEach(clear);
test.afterAll(clear);

test('a guest who listens long enough is counted once, also after a reload', async ({ page }) => {
  test.slow();
  const sent: number[] = [];
  page.on('response', (response) => {
    if (response.url().endsWith(`/api/player/books/${BOOK}/play`)) sent.push(response.status());
  });
  const player = page.getByRole('region', { name: 'Player' });

  await page.goto('/book/try-tony');
  await page.getByRole('main').getByRole('button', { name: 'Play', exact: true }).first().click();
  await expect(player.getByRole('button', { name: 'Pause' })).toBeVisible();
  expect(sent).toEqual([]);
  await expect.poll(() => sent, { timeout: 20_000 }).toEqual([204]);
  expect(await playsToday()).toBe(1);

  await page.reload();
  await page
    .getByRole('main')
    .getByRole('button', { name: /Перший тон/ })
    .click();
  await expect(player.getByRole('button', { name: 'Pause' })).toBeVisible();
  await page.waitForTimeout(10_000);
  expect(sent).toEqual([204]);
  expect(await playsToday()).toBe(1);
});

test('the public endpoint refuses drafts and other sites', async ({ request }) => {
  const url = (id: string) => `/api/player/books/${id}/play`;
  const draft = await request.post(url('30000000-0000-4000-8000-000000000003'));
  expect(draft.status()).toBe(404);
  const foreign = await request.post(url(BOOK), { headers: { Origin: 'https://evil.example' } });
  expect(foreign.status()).toBe(403);
  expect((await request.get(url(BOOK))).status()).toBe(405);
  expect(await playsToday()).toBe(0);
});
