import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileStore, STALL_MS } from './files';

const ORIGIN = 'https://app.test';
const URL_1 = 'https://cdn.test/books/a/01.mp3';

/** Enough of the Cache API: like the real one, `put` reads the body and stores all or nothing. */
function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const href = (key: RequestInfo | URL) =>
    new URL(typeof key === 'string' ? key : 'url' in key ? key.url : key.href, ORIGIN).href;
  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name)!;
    return {
      match: async (key: string) => store.get(href(key))?.clone(),
      keys: async () => [...store.keys()].map((url) => ({ url })),
      delete: async (key: string) => store.delete(href(key)),
      put: async (key: string, response: Response) => {
        const body = await response.arrayBuffer();
        store.set(href(key), new Response(body, { headers: response.headers }));
      },
    } as unknown as Cache;
  };
  return { open, stores };
}

const audio = (length: number, headers: Record<string, string> = {}, status = 200) =>
  new Response(new Uint8Array(length), {
    status,
    headers: { 'content-type': 'audio/mpeg', 'content-length': String(length), ...headers },
  });

const signal = () => new AbortController().signal;

describe('file store', () => {
  let caches: ReturnType<typeof fakeCaches>;
  const store = (fetch: unknown) =>
    createFileStore({ caches, fetch: fetch as typeof globalThis.fetch, origin: ORIGIN });

  beforeEach(() => {
    caches = fakeCaches();
  });
  afterEach(() => vi.useRealTimers());

  it('saves a complete file under its own address and counts its bytes', async () => {
    const fetch = vi.fn(async () => audio(5000));
    const onBytes = vi.fn();
    const files = store(fetch);
    expect(await files.save(URL_1, { signal: signal(), onBytes })).toBe(5000);
    expect(onBytes).toHaveBeenLastCalledWith(5000);
    expect(await files.size(URL_1)).toBe(5000);
    const saved = caches.stores.get('audio-v1')!.get(URL_1)!;
    expect(saved.headers.get('content-type')).toBe('audio/mpeg');
    expect((await saved.arrayBuffer()).byteLength).toBe(5000);
    expect(fetch).toHaveBeenCalledWith(URL_1, expect.objectContaining({ mode: 'cors' }));
  });

  it('stores nothing when the answer is an error, a part, or cut short', async () => {
    for (const answer of [
      audio(10, {}, 404),
      audio(10, {}, 206),
      audio(10, { 'content-length': '99' }),
    ]) {
      const files = store(async () => answer);
      await expect(files.save(URL_1, { signal: signal(), onBytes() {} })).rejects.toThrow();
      expect(await files.size(URL_1)).toBeUndefined();
    }
  });

  it('gives up on a connection that sends nothing', async () => {
    vi.useFakeTimers();
    const files = store(
      (_url: string, init: RequestInit) =>
        new Promise((_, reject) =>
          init.signal!.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    );
    const saving = expect(files.save(URL_1, { signal: signal(), onBytes() {} })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(STALL_MS);
    await saving;
  });

  it('tells which files are missing, also for addresses without a host', async () => {
    const files = store(async () => audio(3));
    await files.save('/dev/audio/a.mp3', { signal: signal(), onBytes() {} });
    expect(await files.missing(['/dev/audio/a.mp3', URL_1])).toEqual([URL_1]);
    await files.delete(['/dev/audio/a.mp3']);
    expect(await files.missing(['/dev/audio/a.mp3'])).toEqual(['/dev/audio/a.mp3']);
  });

  it('saves the page of a book once, and never an error page', async () => {
    const fetch = vi.fn(async () => new Response('gone', { status: 404 }));
    await store(fetch).savePage('/book/a');
    expect(caches.stores.get('pages')!.size).toBe(0);
    fetch.mockImplementation(async () => new Response('<html>'));
    await store(fetch).savePage('/book/a');
    await store(fetch).savePage('/book/a');
    expect(caches.stores.get('pages')!.size).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
