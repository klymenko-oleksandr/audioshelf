// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { answerAudio } from './audio';
import { AUDIO_CACHE } from './rules';

const URL_ = 'https://media.example/books/a/01.mp3';
const file = () =>
  new Response('0123456789', { headers: { 'content-type': 'audio/mpeg', vary: 'Origin' } });

function setup(saved?: Response) {
  const match = vi.fn(async () => saved);
  const fetcher = vi.fn(async () => new Response('network'));
  return { match, fetcher, deps: { caches: { match } as unknown as CacheStorage, fetch: fetcher } };
}
const ask = (range?: string) => new Request(URL_, range ? { headers: { range } } : undefined);

describe('answerAudio', () => {
  it('passes the original request to the network when the file is not downloaded', async () => {
    const { deps, fetcher } = setup();
    const request = ask('bytes=5-');
    expect(await (await answerAudio(request, deps)).text()).toBe('network');
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(request);
  });

  it('looks only in the audio cache, whatever the request headers were', async () => {
    const { deps, match } = setup(file());
    await answerAudio(ask(), deps);
    expect(match).toHaveBeenCalledWith(URL_, { cacheName: AUDIO_CACHE, ignoreVary: true });
  });

  it.each([
    ['bytes=0-1', '01', 'bytes 0-1/10'], // Safari's first question
    ['bytes=0-', '0123456789', 'bytes 0-9/10'],
    ['bytes=4-6', '456', 'bytes 4-6/10'],
    ['bytes=7-', '789', 'bytes 7-9/10'],
    ['bytes=-3', '789', 'bytes 7-9/10'],
  ])('cuts a downloaded file to %s', async (range, body, contentRange) => {
    const { deps, fetcher } = setup(file());
    const response = await answerAudio(ask(range), deps);
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe(contentRange);
    expect(response.headers.get('content-length')).toBe(String(body.length));
    expect(response.headers.get('content-type')).toBe('audio/mpeg');
    expect(await response.text()).toBe(body);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('answers a request without a range with the whole file', async () => {
    const { deps } = setup(file());
    const response = await answerAudio(ask(), deps);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('0123456789');
  });

  it('answers 416 for a range past the end', async () => {
    expect((await answerAudio(ask('bytes=10-'), setup(file()).deps)).status).toBe(416);
  });

  it('streams when the storage cannot be read', async () => {
    const { deps, match } = setup();
    match.mockRejectedValue(new Error('blocked'));
    expect(await (await answerAudio(ask(), deps)).text()).toBe('network');
  });
});
