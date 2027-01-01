import { AUDIO_CACHE, PAGES_CACHE } from '../worker/rules';

/** No data for this long means the connection is dead, even if the browser has not noticed. */
export const STALL_MS = 30_000;

export interface FileStore {
  /** Downloads one file into the audio cache. Resolves to its size once it is all there. */
  save(
    url: string,
    options: { signal: AbortSignal; onBytes(total: number): void },
  ): Promise<number>;
  /** Size of a saved file, or `undefined`. */
  size(url: string): Promise<number | undefined>;
  /** Which of these files are not on the device. */
  missing(urls: readonly string[]): Promise<string[]>;
  delete(urls: readonly string[]): Promise<void>;
  /** Saves the book's page, so it opens offline. Does nothing when it is already there. */
  savePage(path: string): Promise<void>;
}

export interface FileStoreDeps {
  caches: Pick<CacheStorage, 'open'>;
  fetch: typeof fetch;
  origin: string;
}

export function createFileStore({ caches, fetch, origin }: FileStoreDeps): FileStore {
  const audio = () => caches.open(AUDIO_CACHE);

  return {
    async save(url, { signal, onBytes }) {
      // Not `AbortSignal.any`: Safari has it only since 17.4.
      const request = new AbortController();
      const stop = () => request.abort();
      if (signal.aborted) stop();
      signal.addEventListener('abort', stop, { once: true });
      let timer = setTimeout(stop, STALL_MS);
      const alive = () => {
        clearTimeout(timer);
        timer = setTimeout(stop, STALL_MS);
      };
      try {
        const response = await fetch(url, {
          mode: 'cors',
          credentials: 'omit',
          // The file is kept in our own cache; a second copy would only take up space.
          cache: 'no-store',
          signal: request.signal,
        });
        if (response.status !== 200 || !response.body) {
          throw new Error(`Downloading ${url} failed: ${response.status}`);
        }
        const expected = Number(response.headers.get('content-length')) || undefined;
        const encoded = response.headers.has('content-encoding');

        // Counted on the way through, so a long file never sits in memory as a whole.
        let bytes = 0;
        const reader = response.body.getReader();
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            const { done, value } = await reader.read();
            if (done) {
              // A cut connection must not be saved as a complete file: failing the stream
              // makes `put` reject and store nothing.
              if (expected && !encoded && bytes !== expected) {
                controller.error(new Error(`Got ${bytes} of ${expected} bytes of ${url}`));
              } else {
                controller.close();
              }
              return;
            }
            alive();
            bytes += value.byteLength;
            onBytes(bytes);
            controller.enqueue(value);
          },
          cancel: (reason) => reader.cancel(reason),
        });

        const headers = new Headers();
        for (const name of ['content-type', 'content-length', 'etag', 'last-modified']) {
          const value = response.headers.get(name);
          if (value !== null) headers.set(name, value);
        }
        if (encoded) headers.delete('content-length');
        await (await audio()).put(url, new Response(body, { status: 200, headers }));
        return bytes;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
      }
    },

    async size(url) {
      const saved = await (await audio()).match(url, { ignoreVary: true });
      if (!saved) return undefined;
      return Number(saved.headers.get('content-length')) || (await saved.blob()).size;
    },

    async missing(urls) {
      if (urls.length === 0) return [];
      const saved = new Set((await (await audio()).keys()).map((request) => request.url));
      return urls.filter((url) => !saved.has(new URL(url, origin).href));
    },

    async delete(urls) {
      const cache = await audio();
      await Promise.all(urls.map((url) => cache.delete(url, { ignoreVary: true })));
    },

    async savePage(path) {
      const pages = await caches.open(PAGES_CACHE);
      if (await pages.match(path, { ignoreVary: true })) return;
      const response = await fetch(path, { cache: 'no-store' });
      if (response.status === 200 && !response.redirected) await pages.put(path, response);
    },
  };
}
