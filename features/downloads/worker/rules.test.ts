import { describe, expect, it } from 'vitest';
import {
  classify,
  isStaleCache,
  isStorablePage,
  OFFLINE_PATH,
  SHELL_PATHS,
  versionOf,
  type RequestFacts,
} from './rules';

const ORIGIN = 'https://app.example';
const facts = (path: string, over: Partial<RequestFacts> = {}): RequestFacts => ({
  url: new URL(path, ORIGIN),
  origin: ORIGIN,
  method: 'GET',
  mode: 'cors',
  destination: '',
  rsc: false,
  ...over,
});
const page = (path: string) => classify(facts(path, { mode: 'navigate', destination: 'document' }));

describe('classify', () => {
  it.each(['/', '/library?tab=history', '/book/kobzar', '/search?q=x', '/signin', OFFLINE_PATH])(
    'answers for the listener page %s',
    (path) => expect(page(path)).toBe('page'),
  );

  it.each([
    '/admin',
    '/admin/books/1',
    '/auth/callback?code=1',
    '/api/health',
    '/api/cover/x',
    '/dev/ui',
  ])('never answers for %s', (path) => {
    expect(page(path)).toBeNull();
    expect(classify(facts(path, { rsc: true }))).toBeNull();
  });

  it('does not take a longer name for one of the excluded sections', () => {
    expect(page('/administrator')).toBe('page');
  });

  it('answers for page data, which is asked for with the RSC header', () => {
    expect(classify(facts('/library?_rsc=abc', { rsc: true }))).toBe('rsc');
    expect(classify(facts('/library'))).toBeNull();
  });

  it('answers for the two public reads and no other API', () => {
    expect(classify(facts('/api/player/books/1'))).toBe('api');
    expect(classify(facts('/api/catalogue/books?ids=1,2'))).toBe('api');
    for (const path of [
      '/api/sync/pull?since=0',
      '/api/sync/push',
      '/api/admin/import',
      '/api/player/booksellers',
    ]) {
      expect(classify(facts(path))).toBeNull();
    }
  });

  it('answers for audio on any site, and for nothing else on another site', () => {
    const file = 'https://media.example/books/a/01.mp3';
    expect(classify(facts(file, { mode: 'no-cors', destination: 'audio' }))).toBe('audio');
    expect(classify(facts(file))).toBeNull();
    expect(classify(facts('https://x.supabase.co/auth/v1/user'))).toBeNull();
    expect(classify(facts('https://media.example/', { mode: 'navigate' }))).toBeNull();
  });

  it('never answers for a write', () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) {
      expect(classify(facts('/', { method, mode: 'navigate' }))).toBeNull();
      expect(classify(facts('/api/player/books/1', { method }))).toBeNull();
    }
  });
});

describe('isStorablePage', () => {
  const ok = { status: 200, redirected: false };
  it('keeps complete pages only', () => {
    expect(isStorablePage('/book/kobzar', ok)).toBe(true);
    for (const status of [0, 206, 404, 500, 503]) {
      expect(isStorablePage('/', { ...ok, status })).toBe(false);
    }
    expect(isStorablePage('/', { ...ok, redirected: true })).toBe(false);
  });
  it('never keeps the sign-in page', () => {
    expect(isStorablePage('/signin', ok)).toBe(false);
  });
  it('allows every page of the shell', () => {
    for (const path of [OFFLINE_PATH, ...SHELL_PATHS]) expect(isStorablePage(path, ok)).toBe(true);
  });
});

describe('isStaleCache', () => {
  it('drops saved pages and other shells, and keeps audio, book data and this shell', () => {
    const names = [
      'audio-v1',
      'api-v1',
      'pages',
      'pages-rsc',
      'shell-old',
      'shell-new',
      'serwist-precache-v2-https://app.example/',
      'something-else',
    ];
    expect(names.filter((name) => isStaleCache(name, 'shell-new'))).toEqual([
      'pages',
      'pages-rsc',
      'shell-old',
    ]);
  });
});

describe('versionOf', () => {
  const files = ['/a.js', { url: '/b.js', revision: null }, { url: '/c.png', revision: '1' }];
  it('does not depend on the order of the files', () => {
    expect(versionOf(files)).toBe(versionOf([...files].reverse()));
  });
  it('changes with a name or a revision', () => {
    expect(versionOf(['/a2.js', ...files.slice(1)])).not.toBe(versionOf(files));
    expect(versionOf([...files.slice(0, 2), { url: '/c.png', revision: '2' }])).not.toBe(
      versionOf(files),
    );
  });
});
