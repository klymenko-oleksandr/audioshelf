import type { Locks } from '../store/manager';

/** The Network Information API: Chromium only. Safari and Firefox do not say. */
interface NetworkInformation extends EventTarget {
  type?: string;
}

const connection = (): NetworkInformation | undefined =>
  (navigator as Navigator & { connection?: NetworkInformation }).connection;

/** Whether this browser tells Wi-Fi from mobile data at all ("where the browser can tell"). */
export const canTellConnection = (): boolean => connection()?.type !== undefined;

export const isCellular = (): boolean => connection()?.type === 'cellular';

/** Free space for this site in bytes, or `undefined` when the browser does not say. */
export async function freeSpace(): Promise<number | undefined> {
  const estimate = await navigator.storage?.estimate?.();
  if (estimate?.quota === undefined) return undefined;
  return Math.max(0, estimate.quota - (estimate.usage ?? 0));
}

export const persist = async (): Promise<unknown> => navigator.storage?.persist?.();

/** Web Locks; a browser without them simply does not coordinate its tabs. */
export const browserLocks: Locks = {
  async run(name, work, { ifFree = false } = {}) {
    if (!navigator.locks) return work();
    await navigator.locks.request(name, { ifAvailable: ifFree }, async (lock) => {
      if (lock) await work();
    });
  },
};

/** Calls back when the connection may have changed. Returns an unsubscribe function. */
export function watchConnection(onChange: () => void): () => void {
  // Phones freeze a page in the background and may drop its downloads: look again on return.
  const onVisible = () => {
    if (document.visibilityState === 'visible') onChange();
  };
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  document.addEventListener('visibilitychange', onVisible);
  connection()?.addEventListener('change', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
    document.removeEventListener('visibilitychange', onVisible);
    connection()?.removeEventListener('change', onChange);
  };
}
