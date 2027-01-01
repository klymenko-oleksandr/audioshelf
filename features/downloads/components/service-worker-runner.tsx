'use client';

import { useLocale } from 'next-intl';
import { useEffect } from 'react';
import { removeWorker, startWorker } from '../client/register';

const ENABLED = process.env.NEXT_PUBLIC_SERVICE_WORKER !== 'off';

/** Installs the service worker once the page has loaded. Production builds only. */
export function ServiceWorkerRunner() {
  const locale = useLocale();

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;

    const run = () => {
      // Offline support is an extra: private modes and blocked storage must not break the app.
      void (async () => {
        const deps = { container: navigator.serviceWorker, caches, storage: localStorage };
        await (ENABLED ? startWorker(deps, locale) : removeWorker(deps));
      })().catch((error: unknown) => console.warn('Offline support is unavailable.', error));
    };
    // The install downloads the whole app, so it waits until this page has what it needs.
    if (document.readyState === 'complete') {
      run();
      return;
    }
    window.addEventListener('load', run, { once: true });
    return () => window.removeEventListener('load', run);
  }, [locale]);

  return null;
}
