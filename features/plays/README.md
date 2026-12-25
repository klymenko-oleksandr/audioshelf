# features/plays

Play counts for the "Most popular" sort. Guests and signed-in listeners count the same, and
nothing says who listened.

- **A play** is 60 s of real listening to a book (half of a recording shorter than two minutes),
  at most once per book, browser and UTC day. Pauses, buffering and seeking do not count.
- `rules.ts` — the threshold and the day, shared by both sides.
- `client/` — `counter.ts` watches the player from outside (`subscribe`), so it cannot disturb
  playback; `reported.ts` remembers today's reported books in localStorage; `browser.ts` binds
  both to the real player. `components/play-counter.tsx` runs it in the listener layout.
- `handler.ts`, `data.ts` — `POST /api/player/books/:id/play`: same origin, live books only, no
  body. Answers 204 whether or not the play was counted.
- **Limit:** at most 5 plays of a book per network address and day (`MAX_PLAYS_PER_ADDRESS`).
  `address.ts` stores the address as an HMAC (key: `ADMIN_SESSION_SECRET`) that changes daily;
  IPv6 is cut to its /64. Rows of past days are deleted when the next play is counted.
- Tables: `book_plays` (per book and day) and `book_play_limits`.

Counts are approximate: a private window or another browser counts again, and more than five
listeners behind one address on one day do not all count. The catalogue sums all days
(`features/catalogue/data/queries.ts`) and its cache makes a new play visible within 5 minutes.
