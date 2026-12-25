/**
 * The question "which place do you want?" (PRD: Conflict prompt): asked when a book is about to
 * play, after one short pull. Framework-free; the dialog reads it through `subscribe`.
 */
import type { PlayerBook } from '@/features/player/core';
import type { ProgressRecord } from '@/features/player/storage/progress-store';
import type { LocalDb } from '@/lib/local-db/db';
import {
  currentConflict,
  readDevices,
  resolveConflict,
  type DeviceInfo,
  type PendingConflict,
  type Side,
} from './conflicts';

/** How long Play waits for the pull before going on with what is here. */
export const PULL_WAIT_MS = 1500;

export interface Question {
  book: PlayerBook;
  conflict: PendingConflict;
  devices: DeviceInfo[];
}

export interface ConflictPromptDeps {
  db: LocalDb;
  now: () => number;
  signedIn: () => boolean;
  online: () => boolean;
  pull: () => Promise<unknown>;
  player: { playPlace(book: PlayerBook, record: ProgressRecord, play: boolean): void };
  /** The saved places changed: other tabs read them again, and drop their own question. */
  onResolved: () => void;
}

export class ConflictPrompt {
  private question: Question | null = null;
  private readonly listeners = new Set<() => void>();
  /** Only the latest Play may open the question. */
  private asked = 0;
  private answering = false;

  constructor(private readonly deps: ConflictPromptDeps) {}

  getQuestion = (): Question | null => this.question;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /**
   * `null` for a guest, who plays at once. The question does not open once `stillWanted` says
   * the listener paused or started something else; it stays pending for the next Play.
   */
  beforePlay(
    book: PlayerBook,
    stillWanted: () => boolean = () => true,
  ): Promise<'go' | 'hold'> | null {
    if (!this.deps.signedIn()) return null;
    return this.ask(book, ++this.asked, stillWanted);
  }

  private async ask(
    book: PlayerBook,
    ticket: number,
    stillWanted: () => boolean,
  ): Promise<'go' | 'hold'> {
    if (this.deps.online()) await this.briefPull();
    const conflict = await currentConflict(this.deps.db, book.id);
    if (!conflict) return 'go';
    const devices = await readDevices(this.deps.db);
    if (ticket === this.asked && stillWanted()) this.show({ book, conflict, devices });
    return 'hold';
  }

  private async briefPull(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, PULL_WAIT_MS);
    });
    await Promise.race([this.deps.pull().catch(() => {}), timeout]);
    clearTimeout(timer);
  }

  /** One of the two buttons: keep or jump, and play from there. */
  choose(side: Side): Promise<void> {
    return this.answer(side, true);
  }

  /** Closing keeps this device's place, without starting the book. */
  dismiss(): Promise<void> {
    return this.answer('local', false);
  }

  private async answer(side: Side, play: boolean): Promise<void> {
    const question = this.question;
    if (!question || this.answering) return;
    this.answering = true;
    try {
      const record = await resolveConflict(this.deps.db, question.conflict, side, this.deps.now());
      this.show(null);
      // `null`: answered in another tab, or overtaken by a newer write.
      if (!record) return;
      this.deps.player.playPlace(question.book, record, play);
      this.deps.onResolved();
    } catch (error) {
      console.warn('Could not save the choice.', error);
      this.show(null);
    } finally {
      this.answering = false;
    }
  }

  /** The stored data changed: drop a question that was answered, or show the newer pair. */
  async recheck(): Promise<void> {
    const question = this.question;
    if (!question || this.answering) return;
    const conflict = await currentConflict(this.deps.db, question.book.id);
    if (this.question !== question || this.answering) return;
    if (!conflict) {
      this.show(null);
    } else if (conflict.other.updatedAt !== question.conflict.other.updatedAt) {
      this.show({ ...question, conflict, devices: await readDevices(this.deps.db) });
    }
  }

  private show(next: Question | null): void {
    if (this.question === next) return;
    this.question = next;
    for (const listener of this.listeners) listener();
  }
}
