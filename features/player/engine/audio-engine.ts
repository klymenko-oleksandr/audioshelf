import { DEFAULT_SETTINGS, type Settings } from '@/features/settings/definitions';
import {
  autoRewindTarget,
  buildTimeline,
  chapterIndexAt,
  chapterStopTarget,
  DEFAULT_SPEED,
  historyFinishDue,
  hasStallTimeout,
  isAdvancing,
  isChapterBoundary,
  isFinished,
  locate,
  nextChapterTarget,
  normalizeSpeed,
  previousChapterTarget,
  resumePosition,
  sleepAtEndOfChapter,
  sleepExpired,
  sleepFadeVolume,
  sleepInMinutes,
  sleepRemainingMs,
  skipTarget,
  STALL_TIMEOUT_MS,
  toBookTime,
  transition,
  wantsToPlay,
  type PlayerBook,
  type PlayerEvent,
  type PlayerStatus,
  type SleepTimer,
  type Timeline,
} from '../core';
import type { ProgressRecord, ProgressStore } from '../storage/progress-store';

/** The part of HTMLAudioElement the engine uses — small enough to fake in tests. */
export interface AudioLike {
  src: string;
  currentTime: number;
  playbackRate: number;
  volume: number;
  preload: string;
  readonly paused: boolean;
  readonly ended: boolean;
  /** HTMLMediaElement.HAVE_METADATA is 1. */
  readonly readyState: number;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface PlayerState {
  status: PlayerStatus;
  book: PlayerBook | null;
  /** Book time in seconds. */
  position: number;
  duration: number;
  chapterIndex: number;
  speed: number;
  /** The running sleep timer and the wall-clock time left on it, or `null`. */
  sleep: { timer: SleepTimer; remainingMs: number } | null;
}

/** The settings the engine reads (a slice of `features/settings`), at the moment of each action. */
export type PlaybackSettings = Pick<
  Settings,
  'defaultSpeed' | 'skipBackSeconds' | 'skipForwardSeconds' | 'autoRewind' | 'continueToNextChapter'
>;

export const DEFAULT_PLAYBACK: Readonly<PlaybackSettings> = {
  defaultSpeed: DEFAULT_SETTINGS.defaultSpeed,
  skipBackSeconds: DEFAULT_SETTINGS.skipBackSeconds,
  skipForwardSeconds: DEFAULT_SETTINGS.skipForwardSeconds,
  autoRewind: DEFAULT_SETTINGS.autoRewind,
  continueToNextChapter: DEFAULT_SETTINGS.continueToNextChapter,
};

/**
 * What the player tells History (Phase 5c). `play` is written each time a book really starts
 * or resumes (`restarted`: a finished book played again); `finish` once per play, when the
 * book ends or playback reaches the last 30 s / 2%.
 */
export type HistoryEvent =
  { type: 'play'; bookId: string; restarted: boolean } | { type: 'finish'; bookId: string };

export interface AudioEngineOptions {
  createAudio: () => AudioLike;
  store: ProgressStore;
  /** Finds a book by id, to restore the last one on app open. */
  resolveBook: (bookId: string) => PlayerBook | undefined | Promise<PlayerBook | undefined>;
  now?: () => number;
  /** Current playback settings; read when an action needs them, so changes apply at once. */
  settings?: () => PlaybackSettings;
  /** Called whenever this engine starts producing sound (for the one-tab rule). */
  onPlaybackStart?: () => void;
  /** Told when a book starts, resumes or finishes; a failure here never stops playback. */
  onHistory?: (event: HistoryEvent) => void;
  /**
   * Asked on Play before a book starts or resumes (sync: pull first, then maybe a prompt).
   * `null` plays at once, inside the same call. `'hold'` leaves the book as it is: whoever
   * answered takes over and calls `playPlace` later. `stillWanted` turns false when the
   * listener paused or started something else while the answer was on its way.
   */
  beforePlay?: (book: PlayerBook, stillWanted: () => boolean) => Promise<'go' | 'hold'> | null;
  /** Whether the listener still has to choose between two places of this book. */
  isHeld?: (bookId: string) => Promise<boolean>;
}

export const SAVE_INTERVAL_MS = 5000;

/** A paused element may land this far (seconds) from the time it was asked for. */
const PAUSED_DRIFT_S = 0.05;
/** How far dismissing a card (or Undo) moves a saved place's time on, at most. */
export const DISMISS_STEP_MS = 60_000;
/** How often the sleep timer is checked; fine enough for a smooth 10 s fade. */
export const SLEEP_TICK_MS = 250;

export const IDLE_STATE: PlayerState = {
  status: 'idle',
  book: null,
  position: 0,
  duration: 0,
  chapterIndex: -1,
  speed: DEFAULT_SPEED,
  sleep: null,
};

/**
 * Drives one audio element from the player state machine (PRD: Player).
 *
 * - One book at a time; starting another replaces it.
 * - Position is book time. Tracks are loaded one after another behind the scenes.
 * - Position is saved every 5 s while playing and on pause, seek, chapter change and
 *   `flush()` (tab hidden, page unload). Saved positions are cached in memory so that Play
 *   can call `audio.play()` synchronously inside the click — iOS requires that.
 *
 * Framework-free. React reads it through `subscribe` / `getState`.
 */
export class AudioEngine {
  private state: PlayerState = IDLE_STATE;
  private readonly listeners = new Set<() => void>();
  private readonly options: Required<Pick<AudioEngineOptions, 'now'>> & AudioEngineOptions;
  private readonly progress = new Map<string, ProgressRecord>();

  private audio: AudioLike | null = null;
  private timeline: Timeline = buildTimeline([]);
  private trackIndex = -1;
  /** Offset to apply once the new track's metadata is known. */
  private pendingOffset: number | null = null;
  /** True while we swap `src`: the element's own pause/emptied events are ours, not the user's. */
  private switching = false;
  private stallTimer: ReturnType<typeof setTimeout> | null = null;
  private saveTimer: ReturnType<typeof setInterval> | null = null;
  /** The loaded book whose saved place was cleared; it is not saved again until it plays. */
  private clearedFor: string | null = null;
  /**
   * A newer stored place for the loaded book (sync, another tab). A playing book is never
   * moved; the player takes the place over on the next Play, and the cache when the listener
   * leaves the book without having played on.
   */
  private newer: ProgressRecord | null = null;
  private ready: Promise<void> | null = null;
  private progressVersion = 0;
  /** Counts resets, so a restore that was under way gives up. */
  private generation = 0;
  /** The loaded book was restored on app open and has not been played or moved since. */
  private untouched = false;
  /** The Play that is waiting for `beforePlay`; `null` once answered or overruled. */
  private waitingToPlay: { ticket: number; bookId: string } | null = null;
  private playTicket = 0;
  /** The audio element has been asked to play at least once. */
  private hasPlayed = false;
  private sleepTicker: ReturnType<typeof setInterval> | null = null;
  /** When playback last paused; `undefined` while it plays or when unknown. */
  private pausedAt: number | undefined;
  /** The book whose next `play` event is a restart (it was finished when started again). */
  private restartFor: string | null = null;
  /** The book whose `finish` event was sent for the current play. */
  private finishReportedFor: string | null = null;

  constructor(options: AudioEngineOptions) {
    this.options = { now: Date.now, ...options };
  }

  private get settings(): PlaybackSettings {
    return this.options.settings?.() ?? DEFAULT_PLAYBACK;
  }

  // ── Reading ──────────────────────────────────────────────────────────────────

  getState = (): PlayerState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Saved progress for a book (from the in-memory cache). */
  getProgress = (bookId: string): ProgressRecord | undefined => this.progress.get(bookId);

  getAllProgress = (): ProgressRecord[] => [...this.progress.values()];

  /** Changes whenever saved progress changes; lets React re-read it cheaply. */
  getProgressVersion = (): number => this.progressVersion;

  /**
   * Remove a book from Continue listening (`true`) or bring it back (`false`, Undo). The saved
   * place and History stay. Does nothing for a book with no saved place.
   */
  async dismissProgress(bookId: string, dismissed: boolean): Promise<void> {
    const cached = this.progress.get(bookId);
    if (!cached) return;
    // Never write over a newer stored place with the one this tab has loaded.
    const record = this.newer?.bookId === bookId ? this.newer : cached;
    // Sync takes the later write, so the time must move on or an Undo would lose to the
    // dismissal. The server corrects each push with that request's clock offset (network
    // delay included), so a millisecond is not enough; a minute at most, and never past now,
    // hardly reorders Continue listening.
    const updatedAt = Math.max(
      record.updatedAt + 1,
      Math.min(this.options.now(), record.updatedAt + DISMISS_STEP_MS),
    );
    const next: ProgressRecord = { ...record, updatedAt };
    delete next.dismissedAt;
    if (dismissed) next.dismissedAt = this.options.now();
    if (this.newer?.bookId === bookId) this.newer = next;
    this.progress.set(bookId, next);
    this.progressVersion++;
    this.emit();
    await this.options.store.put(next).catch(() => {
      // Same as save(): storage failures never interrupt the app; memory still serves this tab.
    });
  }

  /** Forget a book's saved place entirely ("Remove from History"). */
  async clearProgress(bookId: string): Promise<void> {
    if (this.state.book?.id === bookId) this.clearedFor = bookId;
    if (this.newer?.bookId === bookId) this.newer = null;
    if (!this.progress.delete(bookId)) return;
    this.progressVersion++;
    this.emit();
    await this.options.store.remove(bookId).catch(() => {});
  }

  /**
   * Re-read saved places after another tab or sync changed them (a book removed from
   * Continue listening or History, or played elsewhere). The book loaded in this tab is left
   * alone: the player is never moved under the listener.
   */
  async refreshProgress(): Promise<void> {
    const records = await this.options.store.all().catch(() => null);
    if (!records) return;
    const loaded = this.state.book?.id;
    let changed = false;
    const seen = new Set<string>();
    for (const record of records) {
      seen.add(record.bookId);
      if (record.bookId === loaded) {
        const cached = this.progress.get(record.bookId);
        if (cached && record.updatedAt > cached.updatedAt) this.newer = record;
        continue;
      }
      const mine = this.progress.get(record.bookId);
      if (
        !mine ||
        mine.updatedAt !== record.updatedAt ||
        mine.position !== record.position ||
        mine.finished !== record.finished ||
        mine.dismissedAt !== record.dismissedAt
      ) {
        this.progress.set(record.bookId, record);
        changed = true;
      }
    }
    for (const bookId of [...this.progress.keys()]) {
      if (!seen.has(bookId) && bookId !== loaded) {
        this.progress.delete(bookId);
        changed = true;
      }
    }
    if (changed) {
      this.progressVersion++;
      this.emit();
    }
    await this.followWhileUntouched();
  }

  /**
   * A restored book nobody has played yet moves to a newer place at once, unless the listener
   * has to choose between the two (then Play asks).
   */
  private async followWhileUntouched(): Promise<void> {
    const waiting = () =>
      this.untouched &&
      this.state.status === 'paused' &&
      this.newer?.bookId === this.state.book?.id;
    if (!waiting()) return;
    const bookId = this.state.book!.id;
    const held = (await this.options.isHeld?.(bookId).catch(() => true)) ?? false;
    if (!held && waiting() && this.state.book?.id === bookId) this.takeNewer();
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────────

  /**
   * Loads saved progress and brings the most recent unfinished book back, paused.
   * Safe to call more than once; resolves when the cache is warm.
   */
  init(): Promise<void> {
    const generation = this.generation;
    this.ready ??= this.options.store
      .all()
      .catch(() => [] as ProgressRecord[])
      .then(async (records) => {
        if (generation !== this.generation) return;
        for (const record of records) {
          // Anything saved since init() started is newer than what the store returned.
          if (!this.progress.has(record.bookId)) this.progress.set(record.bookId, record);
        }
        this.progressVersion++;
        if (this.state.status !== 'idle') return;

        const last = records
          .filter((record) => !record.finished)
          .sort((a, b) => b.updatedAt - a.updatedAt)[0];
        // Offline or a server error: come up idle rather than fail; the position stays saved.
        const book = last
          ? await Promise.resolve()
              .then(() => {
                this.emit(); // saved progress is usable while the book is being fetched
                return this.options.resolveBook(last.bookId);
              })
              .catch(() => undefined)
          : undefined;
        // The listener may have started something while the book was loading.
        if (generation !== this.generation || this.state.status !== 'idle') return;
        if (!last || !book) {
          this.emit();
          return;
        }
        this.timeline = buildTimeline(book.tracks);
        this.trackIndex = -1;
        const position = resumePosition(last.position, this.timeline.duration);
        this.setState({
          status: transition('idle', 'RESTORE'),
          book,
          position,
          duration: this.timeline.duration,
          chapterIndex: chapterIndexAt(book.chapters, position),
          speed: normalizeSpeed(last.speed),
          sleep: null,
        });
        this.pausedAt = pauseTimeOf(last);
        this.untouched = true;
      });
    return this.ready;
  }

  /** Save now. Call when the tab is hidden or the page is going away. */
  flush(): Promise<void> {
    return this.save();
  }

  /**
   * The saved places are changing hands (sign-out): unload without saving and forget the
   * cache. Call `refreshProgress()` once the new ones are in place.
   */
  reset(): void {
    this.generation += 1;
    this.cancelWaitingPlay();
    this.untouched = false;
    this.clearSleep();
    this.switching = true;
    this.audio?.pause();
    this.switching = false;
    this.trackIndex = -1;
    this.pendingOffset = null;
    this.clearedFor = null;
    this.newer = null;
    this.restartFor = null;
    this.finishReportedFor = null;
    this.progress.clear();
    this.progressVersion++;
    // IDLE_STATE directly: a reset applies from any status. setState stops the save timer.
    this.setState(IDLE_STATE);
    this.pausedAt = undefined;
  }

  dispose(): void {
    this.clearTimers();
    this.detachAudio();
    this.listeners.clear();
  }

  // ── Actions ──────────────────────────────────────────────────────────────────

  /**
   * Start a book: resume from the saved position (or the beginning if it was finished),
   * or from `position` when given (tapping a chapter).
   */
  start(book: PlayerBook, position?: number): void {
    const playingIt = this.state.book?.id === book.id && wantsToPlay(this.state.status);
    // A tapped chapter is already a choice, and a playing book is never moved.
    if (position !== undefined || playingIt) this.startNow(book, position);
    else this.afterAsking(book, () => this.startNow(book));
  }

  private startNow(book: PlayerBook, position?: number): void {
    this.cancelWaitingPlay();
    if (this.state.book && this.state.book.id !== book.id) this.leaveBook();
    else if (position === undefined && !wantsToPlay(this.state.status)) this.adoptNewer();
    this.untouched = false;
    this.clearSleep();

    const saved = this.progress.get(book.id);
    this.restartFor = saved?.finished ? book.id : null;
    this.finishReportedFor = null;
    this.timeline = buildTimeline(book.tracks);
    const duration = this.timeline.duration;
    const startAt =
      position !== undefined
        ? skipTarget(position, 0, duration)
        : autoRewindTarget({
            position: resumePosition(saved?.position, duration),
            pausedAt: saved && pauseTimeOf(saved),
            now: this.options.now(),
            enabled: this.settings.autoRewind,
          });

    this.setState({
      status: transition(this.state.status, 'START'),
      book,
      position: startAt,
      duration,
      chapterIndex: chapterIndexAt(book.chapters, startAt),
      speed: normalizeSpeed(saved?.speed ?? this.settings.defaultSpeed),
      sleep: null,
    });
    this.loadAt(startAt, true);
    void this.save();
  }

  /** Play, pressed by the listener. Like any manual play or pause, it cancels the sleep timer. */
  play(): void {
    const { status, book } = this.state;
    if (!book) return;
    this.clearSleep();

    // After an error, too: another device may have moved on since.
    if (!wantsToPlay(status)) this.afterAsking(book, () => this.resume());
  }

  private resume(): void {
    this.cancelWaitingPlay();
    this.adoptNewer();
    this.untouched = false;
    const { status, book } = this.state;
    if (!book) return;

    if (status === 'paused') {
      // Smart rewind: after a long pause, back up a little. Done while still paused, so it
      // is just a seek; a seek (the listener's own, too) forgets the pause time.
      const resumeAt = autoRewindTarget({
        position: this.state.position,
        pausedAt: this.pausedAt,
        now: this.options.now(),
        enabled: this.settings.autoRewind,
      });
      if (resumeAt !== this.state.position) this.seek(resumeAt);
      this.dispatch('PLAY');
      if (this.trackIndex === -1) this.loadAt(this.state.position, true);
      else this.playAudio();
    } else if (status === 'finished') {
      this.restartFor = book.id;
      this.finishReportedFor = null;
      this.dispatch('PLAY');
      this.setPosition(0);
      this.loadAt(0, true);
    } else if (status === 'error') {
      this.dispatch('RETRY');
      this.loadAt(this.state.position, true);
    }
  }

  /**
   * The listener chose this place of a book (the sync conflict prompt). The player takes it;
   * `play` also starts the book. A playing book is not moved.
   */
  playPlace(book: PlayerBook, record: ProgressRecord, play: boolean): void {
    const loaded = this.state.book?.id === book.id;
    if (loaded && wantsToPlay(this.state.status)) return;
    this.cancelWaitingPlay();
    if (loaded) {
      this.moveTo(record);
      if (play) this.resume();
      return;
    }
    this.progress.set(book.id, record);
    this.progressVersion++;
    this.emit();
    if (play) this.startNow(book);
  }

  private afterAsking(book: PlayerBook, go: () => void): void {
    // Pressing Play again while the first press waits changes nothing.
    if (this.waitingToPlay?.bookId === book.id) return;
    const ticket = ++this.playTicket;
    const stillWanted = () => this.waitingToPlay?.ticket === ticket;
    const answer = this.options.beforePlay?.(book, stillWanted) ?? null;
    if (!answer) {
      go();
      return;
    }
    this.unlockAudio();
    this.waitingToPlay = { ticket, bookId: book.id };
    void answer
      .catch(() => 'go' as const)
      .then((verdict) => {
        if (!stillWanted()) return;
        this.waitingToPlay = null;
        if (verdict === 'go') go();
      });
  }

  private cancelWaitingPlay(): void {
    this.waitingToPlay = null;
  }

  /**
   * iOS only lets an element play if it was first used inside a tap, and the wait ends outside
   * one. Loading it now, still inside the tap, is meant to count.
   */
  private unlockAudio(): void {
    if (this.hasPlayed) return;
    if (this.state.status === 'paused' && this.trackIndex === -1) {
      this.loadAt(this.state.position, false);
    } else if (!this.audio) this.ensureAudio().load();
  }

  private adoptNewer(): void {
    const newer = this.newer;
    const cached = newer && this.progress.get(newer.bookId);
    if (!newer || !cached || newer.bookId !== this.state.book?.id) return;
    if (newer.updatedAt > cached.updatedAt) this.takeNewer();
  }

  private takeNewer(): void {
    if (this.newer) this.moveTo(this.newer);
  }

  /** Puts a stored place of the loaded, not playing book into the player. */
  private moveTo(record: ProgressRecord): void {
    const previous = this.progress.get(record.bookId);
    this.newer = null;
    this.progress.set(record.bookId, record);
    this.progressVersion++;
    const { status, duration, book } = this.state;
    const samePosition =
      previous?.position === record.position && previous.finished === record.finished;
    if (!book || samePosition) {
      this.emit();
      return;
    }
    const position = resumePosition(record.position, duration);
    this.trackIndex = -1;
    this.pendingOffset = null;
    this.restartFor = record.finished ? book.id : null;
    this.finishReportedFor = null;
    this.setState({
      ...this.state,
      status: status === 'finished' || status === 'error' ? 'paused' : status,
      position,
      chapterIndex: chapterIndexAt(book.chapters, position),
      speed: normalizeSpeed(record.speed),
    });
    this.pausedAt = pauseTimeOf(record);
  }

  /** Pause, pressed by the listener (or another tab taking over). Cancels the sleep timer. */
  pause(): void {
    this.cancelWaitingPlay();
    this.clearSleep();
    this.pausePlayback();
  }

  private pausePlayback(): void {
    if (!wantsToPlay(this.state.status)) return;
    this.reportFinishIfDue(); // still playing here: pausing inside the last 30 s counts
    this.dispatch('PAUSE');
    this.audio?.pause();
    void this.save();
  }

  toggle(): void {
    if (wantsToPlay(this.state.status)) this.pause();
    else this.play();
  }

  retry(): void {
    if (this.state.status === 'error') this.play();
  }

  /** Jump to a book time. Keeps playing if it was playing, stays paused if it was paused. */
  seek(bookTime: number): void {
    const { book, status } = this.state;
    if (!book || status === 'idle') return;

    this.untouched = false;
    const target = skipTarget(bookTime, 0, this.state.duration);
    // Moving the position while paused is the listener's choice of where to resume.
    if (status === 'paused') this.pausedAt = undefined;
    if (status === 'finished') this.dispatch('SEEK');
    this.setPosition(target);

    const { trackIndex, offset } = locate(this.timeline, target);
    if (trackIndex === this.trackIndex && this.audio) {
      if (this.audio.readyState >= 1 && this.pendingOffset === null)
        this.audio.currentTime = offset;
      else this.pendingOffset = offset;
    } else if (this.trackIndex !== -1 || wantsToPlay(this.state.status)) {
      this.loadAt(target, wantsToPlay(this.state.status));
    }
    void this.save();
  }

  /** Back by `seconds`, or by the interval in Settings. */
  skipBack(seconds = this.settings.skipBackSeconds): void {
    this.seek(skipTarget(this.state.position, -seconds, this.state.duration));
  }

  /** Forward by `seconds`, or by the interval in Settings. */
  skipForward(seconds = this.settings.skipForwardSeconds): void {
    this.seek(skipTarget(this.state.position, seconds, this.state.duration));
  }

  previousChapter(): void {
    if (!this.state.book) return;
    this.seek(previousChapterTarget(this.state.book.chapters, this.state.position));
  }

  nextChapter(): void {
    if (!this.state.book) return;
    const target = nextChapterTarget(this.state.book.chapters, this.state.position);
    if (target !== null) this.seek(target);
  }

  /** Play from the start of a chapter of the current book. */
  playChapter(index: number): void {
    const chapter = this.state.book?.chapters[index];
    if (!chapter) return;
    this.seek(chapter.start);
    if (wantsToPlay(this.state.status)) return;
    this.clearSleep();
    this.resume();
  }

  /**
   * Sleep timer: a number of minutes, the end of the current chapter, or `null` to turn it
   * off. The volume fades over the last 10 s, then playback pauses.
   */
  setSleepTimer(option: number | 'chapter' | null): void {
    this.clearSleep();
    const { book, chapterIndex } = this.state;
    if (option === null || !book) return;

    const chapter = book.chapters[chapterIndex];
    const timer =
      option === 'chapter'
        ? chapter && sleepAtEndOfChapter(chapter.end)
        : sleepInMinutes(option, this.options.now());
    if (!timer) return;

    this.setState({ ...this.state, sleep: { timer, remainingMs: this.sleepRemaining(timer) } });
    this.sleepTicker = setInterval(() => this.tickSleep(), SLEEP_TICK_MS);
  }

  setSpeed(speed: number): void {
    const normalized = normalizeSpeed(speed);
    if (this.audio) this.audio.playbackRate = normalized;
    this.setState({ ...this.state, speed: normalized });
    void this.save();
  }

  /** Unload the current book (it was removed, or the listener closed the player). */
  close(): void {
    this.cancelWaitingPlay();
    if (this.state.status === 'idle') return;
    this.clearSleep();
    this.leaveBook();
    this.switching = true;
    this.audio?.pause();
    this.switching = false;
    this.trackIndex = -1;
    this.pendingOffset = null;
    this.setState({ ...IDLE_STATE, status: transition(this.state.status, 'CLOSE') });
  }

  // ── Audio element ────────────────────────────────────────────────────────────

  private readonly handlers: Record<string, () => void> = {
    loadedmetadata: () => this.applyPendingOffset(),
    playing: () => {
      this.applyPendingOffset();
      if (this.state.status === 'loading') this.dispatch('CAN_PLAY');
      else if (this.state.status === 'buffering') this.dispatch('DATA');
    },
    waiting: () => {
      if (this.state.status === 'playing') this.dispatch('STALLED');
    },
    pause: () => {
      // Paused from outside the app: a phone call, the OS, another app taking audio focus.
      const audio = this.audio;
      if (this.switching || !audio || audio.ended) return;
      if (wantsToPlay(this.state.status)) {
        this.reportFinishIfDue();
        this.dispatch('PAUSE');
        void this.save();
      }
    },
    timeupdate: () => {
      const audio = this.audio;
      if (!audio || this.switching || this.pendingOffset !== null || this.trackIndex === -1) return;
      if (this.state.status === 'idle' || this.state.status === 'finished') return;
      const position = toBookTime(this.timeline, this.trackIndex, audio.currentTime);
      if (this.isPausedDrift(position)) return;
      this.setPosition(position);
      this.stopAtChapterEnd();
    },
    ended: () => this.onTrackEnded(),
    error: () => {
      if (this.switching || this.state.status === 'idle') return;
      this.dispatch('FAILED');
      void this.save();
    },
  };

  private ensureAudio(): AudioLike {
    if (!this.audio) {
      const audio = this.options.createAudio();
      audio.preload = 'auto';
      for (const [type, handler] of Object.entries(this.handlers)) {
        audio.addEventListener(type, handler);
      }
      this.audio = audio;
    }
    return this.audio;
  }

  private detachAudio(): void {
    if (!this.audio) return;
    for (const [type, handler] of Object.entries(this.handlers)) {
      this.audio.removeEventListener(type, handler);
    }
    this.switching = true;
    this.audio.pause();
    this.audio = null;
  }

  /** Point the element at the track that contains `bookTime` and optionally start it. */
  private loadAt(bookTime: number, autoplay: boolean): void {
    const book = this.state.book;
    if (!book) return;
    const { trackIndex, offset } = locate(this.timeline, bookTime);
    const track = book.tracks[trackIndex];
    if (!track) return;

    const audio = this.ensureAudio();
    this.switching = true;
    this.trackIndex = trackIndex;
    this.pendingOffset = offset;
    audio.src = track.url;
    audio.load();
    audio.playbackRate = this.state.speed;
    this.switching = false;
    if (autoplay) this.playAudio();
  }

  private playAudio(): void {
    const audio = this.ensureAudio();
    audio.playbackRate = this.state.speed;
    this.options.onPlaybackStart?.();
    this.hasPlayed = true;
    // Resuming with nothing buffered (e.g. the restored book's first Play): show it as
    // buffering right away, so the 15 s timeout covers it. HAVE_FUTURE_DATA is 3.
    if (this.state.status === 'playing' && audio.readyState < 3) this.dispatch('STALLED');
    audio.play().catch((error: unknown) => {
      const name = (error as { name?: string } | null)?.name;
      // AbortError: a newer load() or pause() superseded this play() — expected.
      if (name === 'AbortError') return;
      // NotAllowedError: the browser refused to start without a user gesture.
      if (name === 'NotAllowedError') {
        if (wantsToPlay(this.state.status)) this.dispatch('PAUSE');
        return;
      }
      if (wantsToPlay(this.state.status)) this.dispatch('FAILED');
    });
  }

  private applyPendingOffset(): void {
    if (this.pendingOffset === null || !this.audio) return;
    const offset = this.pendingOffset;
    this.pendingOffset = null;
    if (Math.abs(this.audio.currentTime - offset) > 0.01) this.audio.currentTime = offset;
    this.audio.playbackRate = this.state.speed;
  }

  private onTrackEnded(): void {
    const { book, status } = this.state;
    if (!book || this.switching || status === 'idle') return;

    const next = this.trackIndex + 1;
    if (next < book.tracks.length) {
      // Keep going into the next file; the listener hears one continuous book.
      const start = this.timeline.starts[next]!;
      // "Play next chapter" is off and the file ended where a chapter ends: line up the next
      // file, paused, so Play continues with the next chapter.
      const stop =
        this.stopsAtChapterEnds && wantsToPlay(status) && isChapterBoundary(book.chapters, start);
      this.setPosition(start);
      this.loadAt(start, wantsToPlay(status) && !stop);
      if (stop) {
        this.dispatch('PAUSE');
        void this.save();
      }
      return;
    }
    this.setPosition(this.state.duration);
    this.dispatch('ENDED');
    void this.save();
  }

  // ── Chapters and leaving a book ──────────────────────────────────────────────

  private get stopsAtChapterEnds(): boolean {
    return !this.settings.continueToNextChapter;
  }

  /**
   * "Play next chapter" is off: pause just before a chapter ends and land exactly on its end,
   * so the next Play starts the next chapter (the same landing as the sleep timer's
   * "end of chapter"). Only natural playback gets here; a seek never stops.
   */
  private stopAtChapterEnd(): void {
    if (!this.stopsAtChapterEnds) return;
    const { book, status, position, speed } = this.state;
    if (!book || status !== 'playing') return;
    const end = chapterStopTarget(book.chapters, position, speed);
    if (end === null) return;
    this.pausePlayback();
    this.seek(end);
  }

  /** Save the current book as the listener leaves it (another book starts, or it is closed). */
  private leaveBook(): void {
    if (wantsToPlay(this.state.status)) this.pausedAt = this.options.now();
    void this.save(true, true);
    const newer = this.newer;
    this.newer = null;
    const cached = newer && this.progress.get(newer.bookId);
    if (newer && cached && newer.updatedAt > cached.updatedAt) {
      this.progress.set(newer.bookId, newer);
      this.progressVersion++;
    }
  }

  // ── State ────────────────────────────────────────────────────────────────────

  private dispatch(event: PlayerEvent): void {
    const next = transition(this.state.status, event);
    if (next === this.state.status) return;
    this.setState({ ...this.state, status: next });
  }

  private setPosition(position: number): void {
    const book = this.state.book;
    if (!book) return;
    const chapterIndex = chapterIndexAt(book.chapters, position);
    const chapterChanged = chapterIndex !== this.state.chapterIndex;
    this.setState({ ...this.state, position, chapterIndex });
    // The position was just set on purpose; do not overwrite it from the element's clock,
    // which may still be on the previous track or the pre-seek time.
    if (chapterChanged && isAdvancing(this.state.status)) void this.save(false);
  }

  private setState(next: PlayerState): void {
    const previous = this.state;
    this.state = next;
    if (previous.status !== next.status) {
      if (next.status === 'paused' && wantsToPlay(previous.status)) {
        this.pausedAt = this.options.now();
      } else if (wantsToPlay(next.status)) {
        this.pausedAt = undefined;
      }
      this.onStatusChange(next.status);
      // A book really starts or resumes: loading → playing, or Play on a paused book. A stall
      // that recovers (buffering → playing) is not a new play.
      if (
        next.status === 'playing' &&
        (previous.status === 'loading' || previous.status === 'paused')
      ) {
        this.reportPlay(next.book);
      }
    }
    this.emit();
  }

  private reportPlay(book: PlayerBook | null): void {
    if (!book) return;
    const restarted = this.restartFor === book.id;
    if (restarted) this.restartFor = null;
    this.notifyHistory({ type: 'play', bookId: book.id, restarted });
  }

  /** Tell History once per play that the book is finished (see `historyFinishDue`). */
  private reportFinishIfDue(): void {
    const { book, position, duration, status } = this.state;
    if (!book || this.finishReportedFor === book.id) return;
    const due = historyFinishDue({
      ongoing: Boolean(book.ongoing),
      position,
      duration,
      playing: isAdvancing(status),
      ended: status === 'finished',
    });
    if (!due) return;
    this.finishReportedFor = book.id;
    this.notifyHistory({ type: 'finish', bookId: book.id });
  }

  private notifyHistory(event: HistoryEvent): void {
    try {
      this.options.onHistory?.(event);
    } catch (error) {
      // History is a side effect; it must never interrupt playback.
      console.warn('Could not write History.', error);
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private onStatusChange(status: PlayerStatus): void {
    if (this.stallTimer !== null) {
      clearTimeout(this.stallTimer);
      this.stallTimer = null;
    }
    if (hasStallTimeout(status)) {
      this.stallTimer = setTimeout(() => {
        this.stallTimer = null;
        this.dispatch('TIMEOUT');
        this.switching = true;
        this.audio?.pause();
        this.switching = false;
        void this.save();
      }, STALL_TIMEOUT_MS);
    }

    if (isAdvancing(status)) {
      this.saveTimer ??= setInterval(() => void this.save(), SAVE_INTERVAL_MS);
    } else if (this.saveTimer !== null) {
      clearInterval(this.saveTimer);
      this.saveTimer = null;
    }
  }

  // ── Sleep timer ──────────────────────────────────────────────────────────────

  private sleepRemaining(timer: SleepTimer): number {
    this.syncPosition();
    return sleepRemainingMs(timer, {
      now: this.options.now(),
      position: this.state.position,
      speed: this.state.speed,
    });
  }

  private tickSleep(): void {
    const sleep = this.state.sleep;
    if (!sleep) return;

    const remainingMs = this.sleepRemaining(sleep.timer);
    if (this.audio) this.audio.volume = sleepFadeVolume(remainingMs);

    if (sleepExpired(remainingMs)) {
      const { timer } = sleep;
      this.clearSleep();
      this.pausePlayback();
      // Land exactly on the chapter boundary, so Play continues with the next chapter.
      if (timer.kind === 'endOfChapter' && this.state.position !== timer.chapterEnd) {
        this.seek(timer.chapterEnd);
      }
      return;
    }
    // Re-render once a second, not four times: the display shows whole seconds.
    if (Math.ceil(remainingMs / 1000) !== Math.ceil(sleep.remainingMs / 1000)) {
      this.setState({ ...this.state, sleep: { ...sleep, remainingMs } });
    }
  }

  private clearSleep(): void {
    if (this.sleepTicker !== null) {
      clearInterval(this.sleepTicker);
      this.sleepTicker = null;
    }
    if (this.audio) this.audio.volume = 1;
    if (this.state.sleep) this.setState({ ...this.state, sleep: null });
  }

  private clearTimers(): void {
    if (this.sleepTicker !== null) clearInterval(this.sleepTicker);
    this.sleepTicker = null;
    if (this.stallTimer !== null) clearTimeout(this.stallTimer);
    if (this.saveTimer !== null) clearInterval(this.saveTimer);
    this.stallTimer = null;
    this.saveTimer = null;
  }

  /**
   * The element's clock runs ahead of its `timeupdate` events (they fire about four times a
   * second), so read it directly before saving.
   */
  private syncPosition(): void {
    const { book, status } = this.state;
    const audio = this.audio;
    if (!book || !audio || this.trackIndex === -1 || this.pendingOffset !== null) return;
    if (status === 'idle' || status === 'finished' || status === 'loading') return;
    const position = toBookTime(this.timeline, this.trackIndex, audio.currentTime);
    if (position === this.state.position || this.isPausedDrift(position)) return;
    this.state = {
      ...this.state,
      position,
      chapterIndex: chapterIndexAt(book.chapters, position),
    };
  }

  /**
   * A paused element that landed a hair away from where it was put has not moved. Saving that
   * would give an old place a fresh time, and sync would take it for the latest one.
   */
  private isPausedDrift(position: number): boolean {
    return (
      this.state.status === 'paused' && Math.abs(position - this.state.position) < PAUSED_DRIFT_S
    );
  }

  private save(sync = true, leaving = false): Promise<void> {
    if (sync) this.syncPosition();
    this.reportFinishIfDue();
    const { book, position, duration, speed, status } = this.state;
    if (!book || status === 'idle') return Promise.resolve();
    const stopped = leaving || !wantsToPlay(status);
    if (book.id === this.clearedFor) {
      if (stopped) return Promise.resolve(); // cleared in the Library: a tab hide must not bring it back
      this.clearedFor = null;
    }
    const pausedAt = stopped ? this.pausedAt : undefined;
    // A book removed from Continue listening stays removed until it is played again.
    const dismissedAt = stopped ? this.progress.get(book.id)?.dismissedAt : undefined;
    const record: ProgressRecord = {
      bookId: book.id,
      position,
      duration,
      speed,
      // Ongoing books are never "finished": more parts are coming.
      finished: !book.ongoing && (status === 'finished' || isFinished(position, duration)),
      updatedAt: this.options.now(),
      ...(pausedAt !== undefined ? { pausedAt } : {}),
      ...(dismissedAt !== undefined ? { dismissedAt } : {}),
    };
    // Nothing happened since the last save (a paused tab being hidden): leave its time
    // alone, or sync would treat an old place as the latest one.
    const previous = this.progress.get(book.id);
    if (previous && samePlace(previous, record)) return Promise.resolve();
    // With a newer place stored, an old position must not be written over it just because
    // something else about it (the speed) changed while paused.
    if (this.newer?.bookId === book.id && stopped && previous?.position === position) {
      return Promise.resolve();
    }
    this.newer = null;
    this.progress.set(book.id, record);
    this.progressVersion++;
    this.emit();
    return this.options.store.put(record).catch(() => {
      // Storage failures must never interrupt playback; the in-memory copy still serves this session.
    });
  }
}

const samePlace = (saved: ProgressRecord, next: ProgressRecord) =>
  saved.position === next.position &&
  saved.duration === next.duration &&
  saved.speed === next.speed &&
  saved.finished === next.finished &&
  saved.dismissedAt === next.dismissedAt &&
  (next.pausedAt === undefined
    ? saved.pausedAt === undefined
    : next.pausedAt === pauseTimeOf(saved));

/**
 * When a saved book was last paused. Records from before `pausedAt` existed (and from a tab
 * that closed while playing) fall back to the last save, which is close enough.
 */
function pauseTimeOf(record: ProgressRecord): number {
  return record.pausedAt ?? record.updatedAt;
}
