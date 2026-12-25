import { describe, expect, it, vi } from 'vitest';
import { LOCALE_CHANGED } from '../worker/rules';
import { LOCALE_KEY, removeWorker, startWorker, SW_URL, type WorkerDeps } from './register';

function setup({ savedLocale, installed = 1 }: { savedLocale?: string; installed?: number } = {}) {
  const postMessage = vi.fn();
  const unregister = vi.fn(async () => true);
  const register = vi.fn(async () => ({}));
  const deleted: string[] = [];
  const stored = new Map(savedLocale ? [[LOCALE_KEY, savedLocale]] : []);
  const deps = {
    container: {
      register,
      ready: Promise.resolve({ active: { postMessage } }),
      getRegistrations: async () => Array.from({ length: installed }, () => ({ unregister })),
    },
    caches: {
      keys: async () => ['audio-v1', 'api-v1', 'pages', 'shell-a'],
      delete: async (name: string) => deleted.push(name) > 0,
    },
    storage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    },
  } as unknown as WorkerDeps;
  return { deps, postMessage, unregister, register, deleted, stored };
}

describe('startWorker', () => {
  it('registers for the whole site and remembers the language', async () => {
    const { deps, register, postMessage, stored } = setup();
    await startWorker(deps, 'uk');
    expect(register).toHaveBeenCalledWith(SW_URL, { scope: '/', updateViaCache: 'none' });
    expect(postMessage).not.toHaveBeenCalled();
    expect(stored.get(LOCALE_KEY)).toBe('uk');
  });

  it('says so when the language changed, once', async () => {
    const { deps, postMessage } = setup({ savedLocale: 'uk' });
    await startWorker(deps, 'en');
    await startWorker(deps, 'en');
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ type: LOCALE_CHANGED });
  });
});

describe('removeWorker', () => {
  it('unregisters and clears everything except downloaded audio', async () => {
    const { deps, unregister, deleted } = setup();
    await removeWorker(deps);
    expect(unregister).toHaveBeenCalledOnce();
    expect(deleted).toEqual(['api-v1', 'pages', 'shell-a']);
  });

  it('does nothing in a browser that never had a worker', async () => {
    const { deps, deleted } = setup({ installed: 0 });
    await removeWorker(deps);
    expect(deleted).toEqual([]);
  });
});
