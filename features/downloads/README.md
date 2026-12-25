# features/downloads

Downloads and offline (PRD: Downloads and offline; ADR 2). Phase 7a built the service worker, 7b
the downloads; offline mode in the UI (7c) comes next.

## Downloads (`store/`, `client/`, `components/`)

- `store/manager.ts` — `DownloadManager`: the queue, pauses, retries, removal with Undo and the
  checks on app open. Framework-free; the browser comes in through `deps`.
- `store/files.ts` — streams a file into `audio-v1`; an incomplete one is never stored.
- `store/repo.ts` — the records, in a **database of their own** (`audioshelf-downloads`): they
  belong to the device, survive sign-out, are never synced, and cannot put progress at risk.
- `use-downloads.tsx` — hooks and toasts. `components/downloads-runner.tsx` keeps downloads going
  while the app is open. `client/saved-player.ts` lets the player start a book without the server.

Rules worth knowing:

- One tab downloads at a time (Web Locks); the others follow through a channel.
- Offline, or on mobile data with "Wi-Fi only" on, a download waits; it does not fail. Only
  Chromium on phones tells mobile data from Wi-Fi, elsewhere the switch is disabled and says so.
- Removing only marks the record. The files go when the toast closes, or on the next app open if
  the tab closed first. A lock keeps other tabs away while the toast is open.
- On app open a complete book with a missing file goes back to "Not downloaded", with a notice.
  If the check itself fails, nothing is deleted.
- Ongoing books: new parts are downloaded on app open.
- The two download settings are per device, not part of the synced Settings.

Not in the PRD, so not built although the boards show them: a 5 GB limit, audio quality and
"download next in series". Covers are not saved: offline, books without a cached cover show the
generated one.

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
