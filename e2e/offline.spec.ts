import { expect, test, type Page } from '@playwright/test';

// Read-only (Phase 7a): the service worker in a real browser with the network cut. Every other
// spec runs with service workers blocked (playwright.config.ts).
test.use({ serviceWorkers: 'allow', locale: 'en-US' });

const PLAY_TIMEOUT = 10_000;

/** Opens a page and waits until the worker is installed and answers for it. */
async function openWithWorker(page: Page, path: string) {
  await page.goto(path);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) =>
        navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }),
      );
    }
  });
}

/** Puts files into the audio cache under the given addresses, as a download will (7b). */
const saveAudio = (page: Page, files: Record<string, string>) =>
  page.evaluate(async (entries) => {
    const cache = await caches.open('audio-v1');
    for (const [address, source] of entries) await cache.put(address, await fetch(source));
  }, Object.entries(files));

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

test.describe('offline', () => {
  test('pages that were never visited still open: Home, Library, Settings', async ({
    page,
    context,
  }) => {
    await openWithWorker(page, '/explore');
    await context.setOffline(true);
    for (const [path, title] of [
      ['/library', 'Library'],
      ['/settings', 'Settings'],
      ['/', 'Home'],
    ] as const) {
      await page.goto(path);
      await expect(heading(page, title)).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-app-ready', '');
    }
  });

  test('an unsaved page says so inside the shell, and opens after reconnecting', async ({
    page,
    context,
  }) => {
    await openWithWorker(page, '/');
    await context.setOffline(true);
    await page.goto('/author/lesia-testova');
    await expect(heading(page, "You're offline")).toBeVisible();
    await expect(page.getByRole('region', { name: 'Player' })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/author/lesia-testova');

    await context.setOffline(false);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(heading(page, 'Леся Тестова')).toBeVisible();
  });

  test('a link to a saved page works', async ({ page, context }) => {
    await openWithWorker(page, '/');
    await context.setOffline(true);
    await page.getByRole('complementary').getByRole('link', { name: 'Library' }).click();
    await expect(heading(page, 'Library')).toBeVisible();
  });

  test('saved pages follow a change of language', async ({ page, context }) => {
    await openWithWorker(page, '/settings');
    await page.getByRole('button', { name: 'Українська' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'uk');
    await expect
      .poll(() =>
        page.evaluate(async () => (await (await caches.match('/~offline'))?.text())?.slice(0, 200)),
      )
      .toContain('lang="uk"');

    await context.setOffline(true);
    await page.goto('/author/lesia-testova');
    await expect(heading(page, "Немає з'єднання")).toBeVisible();
  });

  test('a book whose files are on the device plays after a reload without network', async ({
    page,
    context,
  }) => {
    await openWithWorker(page, '/');
    // Pages are saved from the first visit that goes through the worker.
    await page.goto('/book/try-tony');
    const main = page.getByRole('main');
    await main
      .getByRole('button', { name: /play|resume/i })
      .first()
      .click();
    const pause = page.getByRole('region', { name: 'Player' }).getByRole('button', {
      name: 'Pause',
      exact: true,
    });
    await expect(pause).toBeVisible();
    await pause.click();
    const tones = ['/dev/audio/tone-1.mp3', '/dev/audio/tone-2.mp3', '/dev/audio/tone-3.mp3'];
    await saveAudio(page, Object.fromEntries(tones.map((tone) => [tone, tone])));

    await context.setOffline(true);
    await page.reload();
    await expect(heading(page, 'Три тони')).toBeVisible();
    // The third chapter lives in the third file, which was never streamed.
    await main.getByRole('button', { name: /Третій тон/ }).click();
    await expect(pause).toBeVisible({ timeout: PLAY_TIMEOUT });
  });
});

test.describe('audio from the device', () => {
  test('plays and seeks a file that exists only in the cache, on this and another site', async ({
    page,
  }) => {
    await openWithWorker(page, '/');
    const addresses = ['/dev/audio/not-on-server.mp3', 'http://127.0.0.1:9/books/a/01.mp3'];
    await saveAudio(page, Object.fromEntries(addresses.map((a) => [a, '/dev/audio/tone-1.mp3'])));

    for (const address of addresses) {
      const result = await page.evaluate(async (src) => {
        const audio = new Audio(src);
        const once = (type: string) =>
          new Promise((resolve, reject) => {
            audio.addEventListener(type, resolve, { once: true });
            audio.addEventListener('error', () => reject(new Error(audio.error?.message)), {
              once: true,
            });
          });
        await Promise.all([once('canplaythrough'), audio.load()]);
        audio.currentTime = 4;
        await once('seeked');
        return { duration: audio.duration, at: audio.currentTime };
      }, address);
      expect(result.duration).toBeCloseTo(6.03, 0);
      expect(result.at).toBeCloseTo(4, 1);
    }
  });

  test('a file that is not on the device still streams', async ({ page }) => {
    await openWithWorker(page, '/');
    const duration = await page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const audio = new Audio('/dev/audio/tone-2.mp3');
          audio.addEventListener('canplaythrough', () => resolve(audio.duration));
          audio.addEventListener('error', () => reject(new Error(audio.error?.message)));
        }),
    );
    expect(duration).toBeCloseTo(6.03, 0);
  });
});

test('the worker leaves the admin panel, the sync API and sign-in alone', async ({ page }) => {
  await openWithWorker(page, '/');
  await page.goto('/signin');
  await page.goto('/admin/login');
  await page.evaluate(() => fetch('/api/sync/pull?since=0'));
  const saved = await page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) {
      for (const { url } of await (await caches.open(name)).keys()) urls.push(url);
    }
    return urls.map((url) => new URL(url).pathname);
  });
  expect(saved).toContain('/~offline');
  expect(saved.filter((path) => /^\/(admin|signin|auth|api\/(sync|admin))/.test(path))).toEqual([]);
});
