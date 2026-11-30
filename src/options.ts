import { estimateTokens } from './tokens.js';
import type { CapOptions, PageInfo } from './types.js';

export interface Resolved {
  maxTokens: number;
  countTokens: (text: string) => number;
  paginate: boolean;
  itemsPath: string | undefined;
  note: (page: PageInfo) => string;
}

const SINGULAR = { items: 'Item', blocks: 'Block', lines: 'Line' } as const;

/** The note pagecap appends to a capped result unless you pass your own. */
export function defaultNote(page: PageInfo, cursorParam = 'cursor'): string {
  let range: string;
  if (page.unit === 'characters') {
    const entry = SINGULAR[page.itemUnit ?? 'items'];
    range = `${entry} ${page.item} of ${page.itemCount} is too large for one page; showing characters ${page.from}-${page.to} of ${page.total}.`;
  } else if (page.to === 0) {
    range = `No ${page.unit} left to show.`;
  } else {
    range = `Showing ${page.unit} ${page.from}-${page.to} of ${page.total}.`;
  }

  let next: string;
  if (page.nextCursor) {
    next = ` More is available: call this tool again with the same arguments and ${cursorParam}="${page.nextCursor}".`;
  } else if (page.omitted) {
    next = ' The rest was omitted to fit the token budget; narrow the request to see it.';
  } else {
    next = ' This is the end of the result.';
  }

  const changed = page.resultChanged
    ? ' The result changed between pages, so some entries may be repeated or skipped.'
    : '';
  return `[${range}${next}${changed}]`;
}

export function resolve(options: CapOptions): Resolved {
  const maxTokens = options.maxTokens ?? 10_000;
  if (!Number.isFinite(maxTokens) || maxTokens < 200) {
    throw new RangeError(`pagecap: maxTokens must be a number of at least 200, got ${maxTokens}`);
  }
  const cursorParam = options.cursorParam ?? 'cursor';
  return {
    maxTokens,
    countTokens: options.countTokens ?? estimateTokens,
    paginate: options.paginate ?? true,
    itemsPath: options.itemsPath,
    note: options.note ?? ((page) => defaultNote(page, cursorParam)),
  };
}
