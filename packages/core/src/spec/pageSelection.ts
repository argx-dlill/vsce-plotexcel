/**
 * Read a list of pages as a person types it: `1,4-6,9`.
 *
 * This is the notation every print dialog uses, so it needs no explaining
 * beyond an example. Pages come back in page order with repeats removed,
 * because the answer is a set of pages to look at, not a sequence to play —
 * `9,1` and `1,9` mean the same thing.
 *
 * Nothing here throws. The answer is either the pages or a sentence saying
 * what to change, ready to show under an input box while it is being typed.
 */

export type PageSelection = { readonly pages: readonly number[] } | { readonly error: string };

export interface PageSelectionOptions {
  /** How many pages the document has. */
  readonly pageCount: number;
  /** The most pages that may be chosen at once. */
  readonly maxPages?: number;
}

const ITEM = /^(\d+)(?:-(\d+))?$/;

export function parsePageSelection(text: string, options: PageSelectionOptions): PageSelection {
  const { pageCount, maxPages = Number.POSITIVE_INFINITY } = options;
  // Spaces around a dash belong to the range; anywhere else they separate
  // pages, so `1 4-6` works as well as `1,4 - 6`.
  const items = text
    .replace(/\s*[-–]\s*/g, '-')
    .split(/[,;\s]+/)
    .filter((item) => item.length > 0);

  if (items.length === 0) return { error: 'Type the pages to show, for example 1,4-6,9.' };

  const chosen = new Set<number>();

  for (const item of items) {
    const match = ITEM.exec(item);
    if (match === null) {
      return { error: `"${item}" is not a page or a range. Write pages as 1,4-6,9.` };
    }

    const first = Number(match[1]);
    const second = match[2] === undefined ? first : Number(match[2]);
    // `6-4` is read as `4-6`: the intent is unambiguous, and refusing it would
    // only make the person retype the same two numbers.
    const from = Math.min(first, second);
    const to = Math.max(first, second);

    if (from < 1) return { error: 'Pages are numbered from 1.' };
    if (to > pageCount) {
      return { error: `There ${pageCount === 1 ? 'is 1 page' : `are ${pageCount} pages`}, so ${to} is past the end.` };
    }

    for (let page = from; page <= to; page += 1) {
      chosen.add(page);
      if (chosen.size > maxPages) {
        return { error: `That is more than ${maxPages} pages. Choose fewer, or generate a layout to see them all.` };
      }
    }
  }

  return { pages: [...chosen].sort((a, b) => a - b) };
}
