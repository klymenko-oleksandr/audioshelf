import {
  ExpirationPlugin,
  NetworkFirst,
  Serwist,
  type PrecacheEntry,
  type RouteHandlerCallbackOptions,
  type SerwistPlugin,
} from 'serwist';
import { answerAudio } from './audio';
import {
  API_CACHE,
  classify,
  isStaleCache,
  isStorablePage,
  LOCALE_CHANGED,
  OFFLINE_PATH,
  PAGES_CACHE,
  RSC_CACHE,
  SHELL_PATHS,
  SHELL_PREFIX,
  versionOf,
  type RequestKind,
} from './rules';

/**
 * The service worker (ADR 2). Built by `app/serwist/[path]/route.ts`, registered by
 * `ServiceWorkerRunner`. What it handles is decided in `rules.ts`.
 *
 * - The app's scripts, styles and fonts are saved on install (the precache).
 * - Pages and the two public reads: network first, the saved copy when the network fails or
 *   takes longer than `SLOW_MS`.
 * - Audio: the downloaded file if there is one, otherwise the network.
 */
declare const self: ServiceWorkerGlobalScope & {
  __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
};

const SLOW_MS = 5000;
const DAY = 24 * 60 * 60;

const manifest = self.__SW_MANIFEST ?? [];
const SHELL_CACHE = SHELL_PREFIX + versionOf(manifest);

const kindOf = (request: Request, url: URL): RequestKind | null =>
  classify({
    url,
    origin: self.location.origin,
    method: request.method,
    mode: request.mode,
    destination: request.destination,
    rsc: request.headers.get('RSC') === '1',
  });

const is =
  (kind: RequestKind) =>
  ({ request, url }: { request: Request; url: URL }) =>
    kindOf(request, url) === kind;

const keepGoodPages: SerwistPlugin = {
  cacheWillUpdate: async ({ request, response }) =>
    isStorablePage(new URL(request.url).pathname, response) ? response : null,
};

/** A book that was unpublished or deleted must not live on in the saved answers. */
const forgetMissing: SerwistPlugin = {
  fetchDidSucceed: async ({ request, response }) => {
    if (response.status === 404) await (await caches.open(API_CACHE)).delete(request);
    return response;
  },
};

const pages = new NetworkFirst({
  cacheName: PAGES_CACHE,
  networkTimeoutSeconds: SLOW_MS / 1000,
  plugins: [keepGoodPages, new ExpirationPlugin({ maxEntries: 60, maxAgeSeconds: 30 * DAY })],
});

async function answerPage(options: RouteHandlerCallbackOptions): Promise<Response> {
  try {
    return await pages.handle(options);
  } catch (error) {
    const shell = await caches.open(SHELL_CACHE);
    const { pathname, search } = new URL(options.request.url);
    // Exact address only: with a query the saved page could show another tab than asked for.
    const saved = search === '' ? await shell.match(pathname) : undefined;
    const answer = saved ?? (await shell.match(OFFLINE_PATH));
    if (answer) return answer;
    throw error;
  }
}

const serwist = new Serwist({
  precacheEntries: manifest,
  precacheOptions: { cleanupOutdatedCaches: true, ignoreURLParametersMatching: [/^dpl$/] },
  // A new version takes over at once: pages come from the network first, so an open tab would
  // otherwise mix a new page with an old worker until every tab is closed.
  skipWaiting: true,
  clientsClaim: true,
  // Off on purpose: it would send every admin page request twice (the worker ignores those).
  navigationPreload: false,
  runtimeCaching: [
    { matcher: is('page'), handler: answerPage },
    {
      // Exact matches only (the address carries a hash of where the listener came from).
      matcher: is('rsc'),
      handler: new NetworkFirst({
        cacheName: RSC_CACHE,
        plugins: [
          keepGoodPages,
          new ExpirationPlugin({ maxEntries: 120, maxAgeSeconds: 30 * DAY }),
        ],
      }),
    },
    {
      matcher: is('api'),
      handler: new NetworkFirst({
        cacheName: API_CACHE,
        networkTimeoutSeconds: SLOW_MS / 1000,
        plugins: [
          forgetMissing,
          new ExpirationPlugin({ maxEntries: 100, maxAgeSeconds: 90 * DAY }),
        ],
      }),
    },
    {
      matcher: is('audio'),
      handler: ({ request }) =>
        answerAudio(request, { caches, fetch: (input, init) => fetch(input, init) }),
    },
  ],
});

/** Saves the pages that open offline. Only the offline page itself is required. */
async function saveShell(): Promise<void> {
  const shell = await caches.open(SHELL_CACHE);
  const save = async (path: string) => {
    const response = await fetch(path, { cache: 'reload' });
    if (!isStorablePage(path, response)) throw new Error(`${path}: ${response.status}`);
    await shell.put(path, response);
  };
  await Promise.all([save(OFFLINE_PATH), ...SHELL_PATHS.map((path) => save(path).catch(() => {}))]);
}

self.addEventListener('install', (event) => event.waitUntil(saveShell()));

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.filter((name) => isStaleCache(name, SHELL_CACHE)).map((name) => caches.delete(name)),
      );
    })(),
  );
});

self.addEventListener('message', (event) => {
  if ((event.data as { type?: unknown } | null)?.type !== LOCALE_CHANGED) return;
  event.waitUntil(
    (async () => {
      await Promise.all([caches.delete(PAGES_CACHE), caches.delete(RSC_CACHE)]);
      await saveShell();
    })(),
  );
});

serwist.addEventListeners();
