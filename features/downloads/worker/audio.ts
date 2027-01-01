import { createPartialResponse } from 'serwist';
import { AUDIO_CACHE } from './rules';

/**
 * Answers an audio element. A downloaded file comes from the device: whole, or cut to the
 * range asked for (browsers seek with range requests, and Safari will not play without a 206).
 * Anything else goes to the network untouched, so streaming works as before.
 */
export async function answerAudio(
  request: Request,
  deps: { caches: CacheStorage; fetch: typeof fetch },
): Promise<Response> {
  const saved = await deps.caches
    // The bucket answers `Vary: Origin`, and the download was made with other headers.
    .match(request.url, { cacheName: AUDIO_CACHE, ignoreVary: true })
    .catch(() => undefined);
  if (!saved) return deps.fetch(request);
  if (!request.headers.has('range')) return saved;
  const part = await createPartialResponse(request, saved);
  // A range that starts exactly at the end of the file comes back empty, not refused.
  return part.headers.get('content-length') === '0' ? new Response(null, { status: 416 }) : part;
}
