/**
 * What the service worker touches, as plain functions (unit-tested without a worker).
 *
 * It is an allow-list: a request that matches nothing here goes to the network exactly as if
 * there were no service worker. That covers the admin panel, sign-in callbacks, the sync API,
 * uploads and every request to another site except audio.
 */

export const AUDIO_CACHE = 'audio-v1';
export const API_CACHE = 'api-v1';
/** Visited pages. Emptied when a new version takes over: old HTML names scripts that are gone. */
export const PAGES_CACHE = 'pages';
export const RSC_CACHE = 'pages-rsc';
/** One per version of the app: the pages that must open offline even if never visited. */
export const SHELL_PREFIX = 'shell-';

export const OFFLINE_PATH = '/~offline';
/** Fetched while the worker installs. Their content comes from this device, so a copy is useful. */
export const SHELL_PATHS = ['/', '/library', '/downloads', '/settings'] as const;

/** Sent by the page when the interface language changed, so saved pages are in the new one. */
export const LOCALE_CHANGED = 'audioshelf:locale-changed';

/** Sections the worker never answers for. */
const HANDS_OFF = ['/admin', '/api', '/auth', '/dev', '/serwist', '/_next'];

const isUnder = (pathname: string, base: string) =>
  pathname === base || pathname.startsWith(`${base}/`);

export type RequestKind = 'page' | 'rsc' | 'api' | 'audio';

export interface RequestFacts {
  url: URL;
  origin: string;
  method: string;
  mode: string;
  destination: string;
  /** The `RSC` header: Next.js asks for a page's data instead of its HTML. */
  rsc: boolean;
}

export function classify(request: RequestFacts): RequestKind | null {
  if (request.method !== 'GET') return null;
  // A media element asks for its file this way, whichever site the file is on.
  if (request.destination === 'audio') return 'audio';
  if (request.url.origin !== request.origin) return null;

  const { pathname } = request.url;
  // Only the two public, account-free reads that playing a book needs.
  if (pathname === '/api/catalogue/books' || isUnder(pathname, '/api/player/books')) return 'api';
  if (HANDS_OFF.some((base) => isUnder(pathname, base))) return null;
  if (request.mode === 'navigate') return 'page';
  return request.rsc ? 'rsc' : null;
}

/** A page worth keeping: a complete, direct answer. Sign-in is always asked for afresh. */
export function isStorablePage(
  pathname: string,
  response: { status: number; redirected: boolean },
): boolean {
  return response.status === 200 && !response.redirected && !isUnder(pathname, '/signin');
}

/** Caches a new version removes: other versions' shells, and pages saved by them. */
export function isStaleCache(name: string, currentShell: string): boolean {
  if (name === PAGES_CACHE || name === RSC_CACHE) return true;
  return name.startsWith(SHELL_PREFIX) && name !== currentShell;
}

/** A short, stable id for a version: it changes whenever the list of built files does. */
export function versionOf(manifest: readonly (string | { url: string; revision?: unknown })[]) {
  const text = manifest
    .map((entry) => (typeof entry === 'string' ? entry : `${entry.url}@${entry.revision ?? ''}`))
    .sort()
    .join('\n');
  let hash = 0x811c9dc5; // FNV-1a
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  }
  return hash.toString(36);
}
