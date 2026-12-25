'use client';

import { Dialog } from '@base-ui/react/dialog';
import { RiComputerLine, RiRefreshLine, RiSmartphoneLine } from '@remixicon/react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState, useSyncExternalStore } from 'react';
import { Badge } from '@/components/ui/badge';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Button } from '@/components/ui/button';
import { chapterIndexAt, formatClock } from '@/features/player/core';
import type { Question } from '../client/conflict-prompt';
import { getConflictPrompt, subscribeConflictPrompt } from '../client/prompt-registry';
import { deviceName } from '../client/wire';

/** From this width the question is a dialog; below it, a bottom sheet. */
const WIDE = '(min-width: 768px)';

function useWide(): boolean {
  return useSyncExternalStore(
    (listener) => {
      const query = window.matchMedia?.(WIDE);
      query?.addEventListener('change', listener);
      return () => query?.removeEventListener('change', listener);
    },
    () => window.matchMedia?.(WIDE).matches ?? true,
    () => true,
  );
}

function useQuestion(): Question | null {
  return useSyncExternalStore(
    (listener) => {
      let stop = () => {};
      const follow = () => {
        stop();
        stop = getConflictPrompt()?.subscribe(listener) ?? (() => {});
        listener();
      };
      const stopRegistry = subscribeConflictPrompt(follow);
      stop = getConflictPrompt()?.subscribe(listener) ?? (() => {});
      return () => {
        stopRegistry();
        stop();
      };
    },
    () => getConflictPrompt()?.getQuestion() ?? null,
    () => null,
  );
}

const isHandheld = (name: string) => /iPhone|iPad|Android/i.test(name);

interface PlaceRowProps {
  question: Question;
  side: 'local' | 'other';
  label: string;
  handheld: boolean;
  furthest: boolean;
  now: number;
}

function PlaceRow({ question, side, label, handheld, furthest, now }: PlaceRowProps) {
  const t = useTranslations('sync.conflict');
  const format = useFormatter();
  const place = question.conflict[side];
  const chapter = question.book.chapters[chapterIndexAt(question.book.chapters, place.position)];
  const Icon = handheld ? RiSmartphoneLine : RiComputerLine;

  return (
    <li
      data-testid={`conflict-${side}`}
      className="border-border flex items-center gap-3 rounded-xl border p-3"
    >
      <span
        aria-hidden
        className="bg-secondary grid size-10 shrink-0 place-items-center rounded-full"
      >
        <Icon className="size-5" />
      </span>
      <span className="flex min-w-0 grow flex-col">
        <span className="flex flex-wrap items-center gap-2 font-medium">
          {label} · {format.relativeTime(Math.min(place.updatedAt, now), now)}
          {furthest ? <Badge variant="secondary">{t('furthest')}</Badge> : null}
        </span>
        <span className="text-muted-foreground truncate text-[13px] tabular-nums">
          {place.finished
            ? t('finished')
            : chapter
              ? `${chapter.title} · ${formatClock(place.position - chapter.start)}`
              : formatClock(place.position)}
        </span>
      </span>
    </li>
  );
}

function Content({ question }: { question: Question }) {
  const t = useTranslations('sync.conflict');
  // Read once: the ages shown do not need to tick while the question is open.
  const [now] = useState(() => Date.now());
  const { conflict, devices } = question;
  const device =
    devices.find((entry) => entry.id === conflict.other.deviceId)?.name || t('anotherDevice');
  const further = furthestSide(question);

  return (
    <>
      <ul className="flex flex-col gap-2">
        <PlaceRow
          question={question}
          side="local"
          label={t('thisDevice')}
          handheld={isHandheld(deviceName(navigator.userAgent))}
          furthest={further === 'local'}
          now={now}
        />
        <PlaceRow
          question={question}
          side="other"
          label={device}
          handheld={isHandheld(device)}
          furthest={further === 'other'}
          now={now}
        />
      </ul>
      <div className="flex flex-col gap-2 md:flex-row">
        {(['local', 'other'] as const).map((side) => (
          <Button
            key={side}
            variant="outline"
            className="h-auto min-h-11 px-2 py-2 text-[13px] whitespace-normal md:flex-1"
            onClick={() => void getConflictPrompt()?.choose(side)}
          >
            {side === 'local' ? t('keep') : t('jump', { device })}
          </Button>
        ))}
      </div>
    </>
  );
}

function furthestSide({ conflict }: Question): 'local' | 'other' | null {
  const reach = (place: { position: number; finished: boolean }) =>
    place.finished ? Number.POSITIVE_INFINITY : place.position;
  const local = reach(conflict.local);
  const other = reach(conflict.other);
  if (local === other) return null;
  return local > other ? 'local' : 'other';
}

/**
 * The sync conflict prompt (PRD: Conflict prompt; canvas: SyncConflict, MSync). Closing it in
 * any way keeps this device's place.
 */
export function ConflictDialog() {
  const t = useTranslations('sync.conflict');
  const question = useQuestion();
  const wide = useWide();
  // What was last asked stays readable while the closing animation runs.
  const [shown, setShown] = useState<Question | null>(null);
  if (question && question !== shown) setShown(question);

  const open = question !== null;
  const onOpenChange = (next: boolean) => {
    if (!next) void getConflictPrompt()?.dismiss();
  };

  const other =
    shown?.devices.find((entry) => entry.id === shown.conflict.other.deviceId)?.name ||
    t('anotherDevice');
  const title =
    shown && furthestSide(shown) === 'other' ? t('titleFurther', { device: other }) : t('title');
  const description = t('body', { book: shown?.book.title ?? '' });

  if (!wide) {
    return (
      <BottomSheet
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        description={description}
        className="gap-3"
      >
        {shown ? <Content question={shown} /> : null}
      </BottomSheet>
    );
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/45 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Popup className="bg-popover text-popover-foreground fixed top-1/2 left-1/2 z-50 flex max-h-[85dvh] w-[min(480px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-[20px] p-6 text-sm shadow-lg transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0">
          <span aria-hidden className="bg-secondary grid size-11 place-items-center rounded-full">
            <RiRefreshLine className="size-5" />
          </span>
          <Dialog.Title className="text-h4">{title}</Dialog.Title>
          <Dialog.Description className="text-muted-foreground">{description}</Dialog.Description>
          {shown ? <Content question={shown} /> : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
