import { AUDIO_CACHE, LOCALE_CHANGED } from '../worker/rules';

export const SW_URL = '/serwist/sw.js';
/** The language the saved pages are in. */
export const LOCALE_KEY = 'audioshelf:saved-pages-locale';

export interface WorkerDeps {
  container: Pick<ServiceWorkerContainer, 'register' | 'ready' | 'getRegistrations'>;
  caches: Pick<CacheStorage, 'keys' | 'delete'>;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
}

/** Registers the worker, and tells it when the pages it saved are in another language. */
export async function startWorker(deps: WorkerDeps, locale: string): Promise<void> {
  // The script is checked past the HTTP cache, so a new version is found on the next visit.
  await deps.container.register(SW_URL, { scope: '/', updateViaCache: 'none' });
  const { active } = await deps.container.ready;
  const saved = deps.storage.getItem(LOCALE_KEY);
  if (saved !== null && saved !== locale) active?.postMessage({ type: LOCALE_CHANGED });
  deps.storage.setItem(LOCALE_KEY, locale);
}

/**
 * The off switch (`NEXT_PUBLIC_SERVICE_WORKER=off`): browsers keep an installed worker even
 * after its file is gone from the site, so it has to be removed by the page. Downloaded audio
 * stays.
 */
export async function removeWorker(deps: WorkerDeps): Promise<void> {
  const registrations = await deps.container.getRegistrations();
  if (registrations.length === 0) return;
  await Promise.all(registrations.map((registration) => registration.unregister()));
  const names = await deps.caches.keys();
  await Promise.all(
    names.filter((name) => name !== AUDIO_CACHE).map((name) => deps.caches.delete(name)),
  );
}
