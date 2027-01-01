import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TOAST_ACTION_DURATION_MS, toastStore } from '@/components/ui/toast/store';
import { toastWhenFree } from './downloads-runner';

const title = () => toastStore.getSnapshot()?.title;

describe('toastWhenFree', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    toastStore.dismiss();
    vi.useRealTimers();
  });

  it('lets an Undo toast live its 8 seconds first, and keeps the order', async () => {
    toastStore.show({ title: 'Removed', action: { label: 'Undo', onClick() {} } });
    toastWhenFree({ title: 'Failed', action: { label: 'Open', onClick() {} } });
    toastWhenFree({ title: 'Ready' });
    await vi.advanceTimersByTimeAsync(TOAST_ACTION_DURATION_MS - 1);
    expect(title()).toBe('Removed');
    await vi.advanceTimersByTimeAsync(1);
    expect(title()).toBe('Failed');
    await vi.advanceTimersByTimeAsync(TOAST_ACTION_DURATION_MS);
    expect(title()).toBe('Ready');
  });

  it('replaces a toast without a button at once', () => {
    toastStore.show({ title: 'Link copied' });
    toastWhenFree({ title: 'Ready' });
    expect(title()).toBe('Ready');
  });
});
