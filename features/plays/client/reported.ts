/** Which books this browser has already reported today. */
export interface ReportedPlays {
  has(bookId: string, day: string): boolean;
  add(bookId: string, day: string): void;
}

export const REPORTED_KEY = 'audioshelf:plays';

/**
 * Kept in localStorage, so every tab and a reload share it. Only the current day is kept. When
 * storage is blocked the memory copy still serves this tab, and the server's limit does the rest.
 */
export function createReportedPlays(storage: () => Pick<Storage, 'getItem' | 'setItem'>) {
  let memory: { day: string; books: string[] } = { day: '', books: [] };

  const read = (day: string): string[] => {
    const books = new Set(memory.day === day ? memory.books : []);
    try {
      const saved: unknown = JSON.parse(storage().getItem(REPORTED_KEY) ?? 'null');
      if (saved && typeof saved === 'object' && 'day' in saved && 'books' in saved) {
        if (saved.day === day && Array.isArray(saved.books)) {
          for (const id of saved.books) if (typeof id === 'string') books.add(id);
        }
      }
    } catch {
      // Blocked or damaged storage: the memory copy is used.
    }
    return [...books];
  };

  return {
    has: (bookId, day) => read(day).includes(bookId),
    add: (bookId, day) => {
      memory = { day, books: [...new Set([...read(day), bookId])] };
      try {
        storage().setItem(REPORTED_KEY, JSON.stringify(memory));
      } catch {
        // See above.
      }
    },
  } satisfies ReportedPlays;
}
