# features/sync

Local-first store, outbox, push/pull, merge rules, conflict prompt (Phase 6). The server (6b),
the client (6c) and the conflict prompt with device names (6d-1) are here.

## Server

| File          | What                                                                                |
| ------------- | ----------------------------------------------------------------------------------- |
| `merge.ts`    | Pure merge rules, clock correction, `planMerge`. The only place a merge is decided. |
| `request.ts`  | Pure strict parsing of the push body and the pull query; JSON/size limits.          |
| `data.ts`     | `applyPush(tx, …)` (one transaction, tx handle only) and `readChanges(db, …)`.      |
| `handlers.ts` | `handlePush` / `handlePull` with injected deps; same-origin, 401, status codes.     |

Routes: `app/api/sync/push/route.ts`, `app/api/sync/pull/route.ts`, bound to the real database and
the Supabase session in `app/api/sync/deps.ts` (`auth.getUser()`, never `getSession()`).

## Cursor

`seq` comes from one global sequence, taken per changed row. A per-listener advisory lock makes the
`seq` order of one listener's rows equal their commit order, so a pull cannot skip a row that
commits late. Across listeners a gap is possible (a lower `seq` can commit after a higher one),
and nothing depends on it: the cursor is per listener. Even so, re-reading is safe: every merge is
idempotent and clients apply rows idempotently, so a client may keep an overlap.

## Client (`client/`, 6c)

| File           | What                                                                              |
| -------------- | --------------------------------------------------------------------------------- |
| `outbox.ts`    | One row per changed thing and account, written in the change's own transaction.   |
| `identity.ts`  | Whose data the tables hold: `adopt` (sign-in) and `release` (sign-out).           |
| `apply.ts`     | A pulled page into Dexie with `merge.ts`'s rules, saved together with the cursor. |
| `client.ts`    | `SyncClient`: when to push and pull, retry, beacon. Everything injected.          |
| `wire.ts`      | Outbox rows to requests; the device name.                                         |
| `tab-owner.ts` | The account this tab shows; the progress store refuses writes once it is stale.   |
| `browser.ts`   | Binds `SyncClient` to the account store, the player and the stores of this tab.   |

`components/sync-runner.tsx` starts it in the listener layout.

- **Local tables** (Dexie v3): `outbox` (`[owner+key]`), and `meta` rows `syncOwner` and
  `syncCursor:<account>`. No `syncOwner` means a guest: nothing is queued and nothing is sent.
- **First sign-in**: every live local row is queued with `merge: true` (removed rows are not, so
  the merge is a union; only saved settings have rows). No pull until the merge push got through.
- **The first pull** after a sign-in takes the server's rows as they are, unless changed here
  since the request. The merge can keep an older write (the furthest position), which plain
  last-write-wins would not take. Later pulls use `merge.ts` and skip this device's own rows.
- **Sign-out** sends what it can (5 s at most), then clears progress, likes, Listen later,
  History and settings, with the cursor. Unsent rows stay in the outbox under their account.
- **An unreadable session** (offline with an expired token) is "unknown", not signed out:
  nothing is removed.
- **The loaded book** is never moved while it plays. A restored book nobody has played yet moves
  to a newer stored place at once, unless a choice is pending. Otherwise a newer place is taken
  over on the next Play, or when the listener leaves the book.
- **Order:** with a position waiting in the outbox, `sync()` pulls before it pushes, so the other
  place is seen before it is written over. The first-sign-in merge and the first pull of an
  account keep the old order (push first). A pull that gets no answer postpones the push.

## Conflict prompt (6d-1)

| File                             | What                                                                  |
| -------------------------------- | --------------------------------------------------------------------- |
| `conflict.ts`                    | The rule, pure: when two places of a book need the listener.          |
| `client/conflicts.ts`            | The pending pair, last push per book and device names; the choice.    |
| `client/conflict-prompt.ts`      | On Play: one pull (1.5 s at most), then ask or go. Framework-free.    |
| `client/prompt-registry.ts`      | Where the player and the dialog find the prompt of this tab.          |
| `components/conflict-dialog.tsx` | Dialog from 768 px, bottom sheet below (boards: SyncConflict, MSync). |

- **Asked when** the places differ by more than 120 s, the other one came from another device and
  was written after the last place of that book this device pushed (or one is still waiting).
- **`meta` rows**, per account: `syncConflict:<account>:<book>`, `syncPlace:<account>:<book>`,
  `syncDevices:<account>`. All leave at sign-out. No Dexie version change.
- **A pending pair is dropped** after a choice, when a newer pulled write needs no question, or
  when the book gets a new place here.
- **The choice** is saved and pushed with a fresh time. Closing the prompt keeps this device's
  place without starting playback.
- **Not asked:** for a tapped chapter or a seek (already a choice), or at first sign-in.
