import { expect, test, type Page } from '@playwright/test';

// Read-only (Phase 7b): downloads live in the browser; nothing is written to the server.
test.use({ locale: 'en-US', viewport: { width: 1280, height: 900 } });

const BOOK = 'Три тони';
const main = (page: Page) => page.getByRole('main');
const card = (page: Page) => main(page).getByRole('article').filter({ hasText: BOOK }).first();
const notice = (page: Page, text: string | RegExp) => page.getByText(text).first();

const savedFiles = (page: Page) =>
  page.evaluate(async () =>
    (await (await caches.open('audio-v1')).keys()).map(({ url }) => url.split('/').at(-1)),
  );

async function choose(page: Page, action: string) {
  await card(page).hover();
  await card(page).getByRole('button', { name: 'More actions' }).first().click();
  await page.getByRole('menuitem', { name: action }).click();
}

async function downloadFromCard(page: Page) {
  await page.goto('/');
  await choose(page, 'Download');
  await expect(card(page).getByText('Downloaded to this device')).toBeAttached();
}

test('download from a card: badge, Downloads with the size, Settings', async ({ page }) => {
  await downloadFromCard(page);
  await expect(notice(page, `${BOOK} is ready offline`)).toBeVisible();
  expect(await savedFiles(page)).toEqual(['tone-1.mp3', 'tone-2.mp3', 'tone-3.mp3']);

  await page.goto('/downloads');
  const row = main(page).getByRole('listitem').filter({ hasText: BOOK });
  await expect(row).toContainText('Downloaded · 65 kB');
  await expect(page.getByTestId('downloads-used')).toHaveText('65 kB');

  await page.goto('/settings');
  await expect(main(page).getByText('65 kB')).toBeVisible();
  const autoRemove = page.getByRole('switch', { name: 'Remove finished books after 7 days' });
  await expect(autoRemove).not.toBeChecked();
  await autoRemove.click();
  await main(page).getByRole('link', { name: 'Manage' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Downloads' })).toBeVisible();
  await page.reload();
  await expect(autoRemove).toBeChecked();
});

test('remove hides the book at once; Undo brings it back; the files go with the toast', async ({
  page,
}) => {
  await downloadFromCard(page);
  await page.goto('/downloads');
  const row = main(page).getByRole('listitem').filter({ hasText: BOOK });
  const remove = row.getByRole('button', { name: `Remove download of ${BOOK}` });

  await remove.click();
  await expect(row).toHaveCount(0);
  await expect(notice(page, 'Frees 65 kB on this device')).toBeVisible();
  expect(await savedFiles(page)).toHaveLength(3);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row).toContainText('Downloaded');

  await remove.click();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect.poll(() => savedFiles(page)).toEqual([]);
  await expect(page.getByTestId('downloads-empty')).toBeVisible();
});

test('a removal is finished on the next open if the tab closed before the toast', async ({
  page,
}) => {
  await downloadFromCard(page);
  await choose(page, 'Remove download');
  await expect(notice(page, 'Removed download')).toBeVisible();
  await page.reload();
  await expect.poll(() => savedFiles(page)).toEqual([]);
  await expect(card(page).getByText('Downloaded to this device')).toHaveCount(0);
});

test('a file that keeps failing: "Download failed · Retry", then it goes on', async ({ page }) => {
  await page.route('**/tone-2.mp3', (route) => route.abort());
  await page.goto('/book/try-tony');
  await main(page).getByRole('button', { name: 'Download', exact: true }).click();
  await expect(main(page).getByRole('button', { name: /Downloading/ })).toBeVisible();
  const retry = main(page).getByRole('button', { name: 'Download failed · Retry' });
  await expect(retry).toBeVisible({ timeout: 25_000 }); // three waits: 1 + 4 + 10 s
  await expect(notice(page, `Couldn't download ${BOOK}`)).toBeVisible();

  await page.unroute('**/tone-2.mp3');
  await retry.click();
  await expect(main(page).getByRole('button', { name: 'Downloaded', exact: true })).toBeVisible();
  expect(await savedFiles(page)).toHaveLength(3);
});

test('a book whose files the browser deleted is not downloaded any more, said once', async ({
  page,
}) => {
  await downloadFromCard(page);
  await page.evaluate(() => caches.delete('audio-v1'));
  await page.reload();
  await expect(notice(page, 'The browser cleared some downloads')).toBeVisible();
  await expect(card(page).getByText('Downloaded to this device')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-app-ready', '');
  await expect(page.getByText('The browser cleared some downloads')).toHaveCount(0);
});

test('a book that does not fit says how much space it needs', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.storage.estimate = async () => ({ quota: 1_010_000, usage: 1_000_000 });
  });
  await page.goto('/book/try-tony');
  await main(page).getByRole('button', { name: 'Download', exact: true }).click();
  // 16.11 s at 64 kbps, as the test catalogue has no sizes.
  await expect(notice(page, 'Not enough space: needs 129 kB, 10 kB free')).toBeVisible();
  await page.getByRole('button', { name: 'Open Downloads' }).click();
  await expect(main(page).getByText('Not enough space: needs 129 kB, 10 kB free')).toBeVisible();
  expect(await savedFiles(page)).toEqual([]);
});

test('a download waits without a connection and goes on when it is back', async ({
  page,
  context,
}) => {
  await page.goto('/book/try-tony');
  await expect(page.locator('html')).toHaveAttribute('data-app-ready', '');
  await context.setOffline(true);
  await main(page).getByRole('button', { name: 'Download', exact: true }).click();
  await expect(main(page).getByRole('button', { name: /Waiting/ })).toBeVisible();
  await context.setOffline(false);
  await expect(main(page).getByRole('button', { name: 'Downloaded', exact: true })).toBeVisible();
});

test('on a phone Downloads opens from the Library', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/library');
  await main(page)
    .getByRole('link', { name: /Downloads/ })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Downloads' })).toBeVisible();
});

test.describe('with the service worker', () => {
  test.use({ serviceWorkers: 'allow' });

  test('a downloaded book opens and plays to its last file without a connection', async ({
    page,
    context,
  }) => {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
    await downloadFromCard(page);
    // The page of the book was never opened: the download saved it.
    await expect
      .poll(() => page.evaluate(async () => Boolean(await caches.match('/book/try-tony'))))
      .toBe(true);

    await context.setOffline(true);
    await page.goto('/downloads');
    await expect(main(page).getByRole('listitem')).toContainText('Downloaded');
    await page.goto('/book/try-tony');
    await expect(page.getByRole('heading', { level: 1, name: BOOK })).toBeVisible();
    await main(page)
      .getByRole('button', { name: /Третій тон/ })
      .click();
    await expect(
      page.getByRole('region', { name: 'Player' }).getByRole('button', {
        name: 'Pause',
        exact: true,
      }),
    ).toBeVisible({ timeout: 10_000 });
  });
});
