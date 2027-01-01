'use client';

import { RiBookShelfLine, RiRefreshLine } from '@remixicon/react';
import { Button, buttonVariants } from '@/components/ui/button';

/** Full page loads on purpose: this page stands in for another address. */
export function OfflineActions({
  retryLabel,
  libraryLabel,
}: {
  retryLabel: string;
  libraryLabel: string;
}) {
  return (
    <div className="flex flex-wrap justify-center gap-2 pt-1">
      <Button size="lg" className="px-4" onClick={() => window.location.reload()}>
        <RiRefreshLine aria-hidden />
        {retryLabel}
      </Button>
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a
        href="/library"
        className={buttonVariants({ variant: 'outline', size: 'lg', className: 'px-4' })}
      >
        <RiBookShelfLine size={16} aria-hidden />
        {libraryLabel}
      </a>
    </div>
  );
}
