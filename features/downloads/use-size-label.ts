import { useLocale } from 'next-intl';
import { useCallback } from 'react';

/** "412 MB", "1.6 GB" in the interface language. Decimal units, as phones show them. */
export function formatSize(bytes: number, locale: string): string {
  const [unit, value, digits] =
    bytes >= 1e9
      ? (['gigabyte', bytes / 1e9, 1] as const)
      : bytes >= 1e6
        ? (['megabyte', bytes / 1e6, 0] as const)
        : (['kilobyte', bytes / 1e3, 0] as const);
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit,
    maximumFractionDigits: digits,
  }).format(value);
}

export function useSizeLabel(): (bytes: number) => string {
  const locale = useLocale();
  return useCallback((bytes) => formatSize(bytes, locale), [locale]);
}
