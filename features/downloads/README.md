# features/downloads

Downloads and offline (PRD: Downloads and offline; ADR 2). Phase 7a built the service worker;
the download flow (7b) and offline mode in the UI (7c) come next.

## Service worker (`worker/`)

- `rules.ts` — which requests it answers, as pure functions. An allow-list: listener pages, their
  data, two public API reads (`/api/player/books/:id`, `/api/catalogue/books`) and audio. The
  admin panel, sign-in, sync, writes and other sites go to the network as if it did not exist.
- `audio.ts` — answers `<audio>`: the file from the `audio-v1` cache, cut to the asked range, or
  the network.
- `sw.ts` — wires both into Serwist. Typechecked separately (`tsconfig.worker.json`).
- `app/serwist/[path]/route.ts` builds it into the static file `/serwist/sw.js`.

| Cache              | Holds                                                          | A new version         |
| ------------------ | -------------------------------------------------------------- | --------------------- |
| `serwist-precache` | every built script, style, font and icon (about 2 MB)          | replaces what changed |
| `shell-<version>`  | `/~offline`, Home, Library, Downloads, Settings                | replaces it           |
| `pages`, `…-rsc`   | visited pages; network first, saved copy after 5 s / offline   | empties them          |
| `api-v1`           | the two reads; network first                                   | keeps it              |
| `audio-v1`         | downloaded audio, written by the page (7b), never evicted here | keeps it              |

Pages are network first, not stale-while-revalidate: their language comes from a cookie and their
scripts from one build, so an old copy is only better than nothing. A change of language makes
the worker save them again (`client/register.ts`).

Files must be written to `audio-v1` from a CORS response under the exact track URL.

**Switching it off:** set `NEXT_PUBLIC_SERVICE_WORKER=off` and redeploy. Reverting the code is not
enough, because browsers keep an installed worker after its file is gone.

**Tests:** `e2e/offline.spec.ts` runs with the worker; all other specs block it, because
`page.route()` cannot see requests that pass through a worker.

**Known limits:** the very first page of a first visit is loaded before the worker exists, so it
is saved on the next visit. Offline, a link to a page whose data is not saved falls back to a full
page load, which stops playback (to solve in 7c; `experimental.useOffline` in Next.js is one way).
