import { encodeCursor, type CursorState, type Mode } from './cursor.js';
import type { Resolved } from './options.js';
import type { ContentBlock, PageInfo, ToolResult } from './types.js';

export const META_KEY = 'pagecap/page';

type TextBlock = ContentBlock & { text: string };

interface Rendered {
  content: ContentBlock[];
  structuredContent?: unknown;
}

/** One way of dividing a result into entries that can be shown a few at a time. */
interface Plan {
  mode: Mode;
  unit: 'items' | 'blocks' | 'lines';
  count: number;
  /** Entries `from` up to but not including `to`, in the result's own format. */
  render(from: number, to: number, first: boolean): Rendered;
  /** The text of one entry, for when it has to be split. */
  raw(index: number): string;
  /** A page that holds a piece of one entry as plain text. */
  renderRaw(chunk: string, first: boolean): Rendered;
}

export interface Paginated {
  /** The same object that was passed in when nothing had to change. */
  result: ToolResult;
  info?: PageInfo;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (block: ContentBlock): block is TextBlock =>
  block.type === 'text' && typeof block.text === 'string';

const text = (value: string): ContentBlock => ({ type: 'text', text: value });

/** The text a block puts in front of the model. Images and audio count as none. */
function blockText(block: ContentBlock): string {
  if (isText(block)) return block.text;
  if (block.type === 'resource' && isRecord(block.resource) && typeof block.resource.text === 'string') {
    return block.resource.text;
  }
  return '';
}

function measure(content: ContentBlock[], count: (text: string) => number): number {
  let total = 0;
  for (const block of content) {
    const value = blockText(block);
    if (value) total += count(value);
  }
  return total;
}

function getPath(root: unknown, path: string[]): unknown {
  let value = root;
  for (const key of path) {
    if (!isRecord(value)) return undefined;
    value = value[key];
  }
  return value;
}

/** Copies `root` with the value at `path` replaced. Only the path is cloned. */
function withPath(root: unknown, path: string[], value: unknown): unknown {
  if (path.length === 0) return value;
  const [head, ...rest] = path as [string, ...string[]];
  const parent = root as Record<string, unknown>;
  return { ...parent, [head]: withPath(parent[head], rest, value) };
}

/** Finds the array to paginate: the given path, else the largest one near the root. */
function locateArray(root: unknown, itemsPath: string | undefined): string[] | undefined {
  if (itemsPath !== undefined) {
    const path = itemsPath === '' ? [] : itemsPath.split('.');
    const found = getPath(root, path);
    return Array.isArray(found) && found.length > 0 ? path : undefined;
  }
  if (Array.isArray(root)) return root.length > 0 ? [] : undefined;
  if (!isRecord(root)) return undefined;

  const candidates: Array<{ path: string[]; value: unknown[] }> = [];
  for (const [key, value] of Object.entries(root)) {
    if (Array.isArray(value)) {
      candidates.push({ path: [key], value });
    } else if (isRecord(value)) {
      for (const [inner, nested] of Object.entries(value)) {
        if (Array.isArray(nested)) candidates.push({ path: [key, inner], value: nested });
      }
    }
  }
  let best: string[] | undefined;
  let bestSize = 0;
  for (const candidate of candidates) {
    if (candidate.value.length === 0) continue;
    const size = JSON.stringify(candidate.value).length;
    if (size > bestSize) {
      best = candidate.path;
      bestSize = size;
    }
  }
  return best;
}

function jsonPlan(
  root: unknown,
  path: string[],
  pretty: boolean,
  structured: boolean,
  others: ContentBlock[],
): Plan {
  const all = getPath(root, path) as unknown[];
  const indent = pretty ? 2 : undefined;
  const slice = (from: number, to: number) => withPath(root, path, all.slice(from, to));
  const lead = (first: boolean) => (first ? others : []);
  return {
    mode: 'j',
    unit: 'items',
    count: all.length,
    render(from, to, first) {
      const value = slice(from, to);
      const content = [...lead(first), text(JSON.stringify(value, null, indent))];
      return structured ? { content, structuredContent: value } : { content };
    },
    raw: (index) => JSON.stringify(all[index], null, indent) ?? 'null',
    renderRaw(chunk, first) {
      const content = [...lead(first), text(chunk)];
      return structured ? { content, structuredContent: slice(0, 0) } : { content };
    },
  };
}

function blocksPlan(content: ContentBlock[]): Plan {
  return {
    mode: 'b',
    unit: 'blocks',
    count: content.length,
    render: (from, to) => ({ content: content.slice(from, to) }),
    raw: (index) => blockText(content[index]!),
    renderRaw: (chunk) => ({ content: [text(chunk)] }),
  };
}

function linesPlan(value: string, others: ContentBlock[]): Plan {
  const lines = value.split('\n');
  const lead = (first: boolean) => (first ? others : []);
  return {
    mode: 'l',
    unit: 'lines',
    count: lines.length,
    render: (from, to, first) => ({
      content: [...lead(first), text(lines.slice(from, to).join('\n'))],
    }),
    raw: (index) => lines[index]!,
    renderRaw: (chunk, first) => ({ content: [...lead(first), text(chunk)] }),
  };
}

function tryParse(value: string): unknown {
  const start = value.trimStart()[0];
  if (start !== '[' && start !== '{') return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function buildPlan(result: ToolResult, content: ContentBlock[], o: Resolved): Plan | undefined {
  const texts = content.filter(isText);
  const others = content.filter((block) => !isText(block));
  const structured = result.structuredContent;
  const hasStructured = structured !== undefined && structured !== null;
  const pretty = texts.some((block) => block.text.includes('\n'));

  // Paginating an array only helps if what surrounds it leaves room for items.
  const worthIt = (plan: Plan) =>
    measure(plan.render(0, 0, true).content, o.countTokens) <= o.maxTokens * 0.75;

  if (hasStructured) {
    const path = locateArray(structured, o.itemsPath);
    if (path) {
      const plan = jsonPlan(structured, path, pretty, true, others);
      if (worthIt(plan)) return plan;
    }
  } else if (texts.length === 1) {
    const parsed = tryParse(texts[0]!.text);
    const path = parsed === undefined ? undefined : locateArray(parsed, o.itemsPath);
    if (path) {
      const plan = jsonPlan(parsed, path, pretty, false, others);
      if (worthIt(plan)) return plan;
    }
  }
  if (texts.length > 1) return blocksPlan(content);
  if (texts.length === 1) return linesPlan(texts[0]!.text, others);
  return undefined;
}

export function errorResult(message: string): ToolResult {
  return { content: [text(message)], isError: true };
}

export const STALE_CURSOR =
  'This cursor no longer matches the result. Call this tool again without a cursor to start from the first page.';

/**
 * Returns the page of `result` that the cursor points at, or the first page.
 * `extra` values are carried in the next cursor untouched.
 */
export function paginate(
  result: ToolResult,
  o: Resolved,
  cursor: CursorState | undefined,
  extra: { a?: string; s?: string } = {},
): Paginated {
  const content = Array.isArray(result.content) ? result.content : [];
  const count = o.countTokens;
  const paginating = o.paginate && result.isError !== true;
  const active = paginating ? cursor : undefined;

  if (!active) {
    const hasText = content.some((block) => blockText(block) !== '');
    const structured = result.structuredContent;
    const size = hasText
      ? measure(content, count)
      : structured !== undefined && structured !== null
        ? count(JSON.stringify(structured))
        : 0;
    if (size <= o.maxTokens) return { result };
  }

  const plan = buildPlan(result, content, o);
  if (!plan) return { result };
  if (active && active.m !== plan.mode) return { result: errorResult(STALE_CURSOR) };

  let start = active?.i ?? 0;
  let offset = active?.c ?? 0;
  let changed = active !== undefined && active.n !== plan.count;
  // The entry the cursor was splitting is now shorter than where it left off.
  if (offset > 0 && (start >= plan.count || offset >= plan.raw(start).length)) {
    start += 1;
    offset = 0;
    changed = true;
  }
  const first = start === 0 && offset === 0;

  const makeCursor = (i: number, c: number) =>
    encodeCursor({ v: 1, m: plan.mode, i, n: plan.count, ...(c > 0 ? { c } : {}), ...extra });

  const build = (page: Rendered, info: PageInfo): Required<Paginated> => ({
    info,
    result: {
      ...result,
      ...page,
      content: [...page.content, text(o.note(info))],
      _meta: { ...(isRecord(result._meta) ? result._meta : {}), [META_KEY]: info },
    },
  });
  const fits = (page: Paginated) => measure(page.result.content ?? [], count) <= o.maxTokens;
  const flags = () => (changed ? { resultChanged: true } : {});

  if (start >= plan.count) {
    return build(plan.render(0, 0, false), {
      unit: plan.unit,
      from: 0,
      to: 0,
      total: plan.count,
      resultChanged: true,
    });
  }

  if (offset === 0) {
    const itemsPage = (to: number) => {
      const more = to < plan.count;
      return build(plan.render(start, to, first), {
        unit: plan.unit,
        from: start + 1,
        to,
        total: plan.count,
        ...(more && paginating ? { nextCursor: makeCursor(to, 0) } : {}),
        ...(more && !paginating ? { omitted: true } : {}),
        ...flags(),
      });
    };

    // Find the largest page that fits: double the size until one is too big,
    // then narrow down. Every probe renders at most about twice a page.
    let best: Paginated | undefined;
    let lo = start;
    let hi = plan.count + 1;
    let step = 1;
    for (let to = start + 1; to <= plan.count; ) {
      const page = itemsPage(to);
      if (!fits(page)) {
        hi = to;
        break;
      }
      best = page;
      lo = to;
      if (to === plan.count) break;
      step *= 2;
      to = Math.min(plan.count, to + step);
    }
    while (hi - lo > 1 && lo > start) {
      const mid = lo + ((hi - lo) >> 1);
      const page = itemsPage(mid);
      if (fits(page)) {
        best = page;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    if (best) return best;
  }

  // The entry at `start` does not fit on a page by itself: send it in pieces.
  const whole = plan.raw(start);
  const rawPage = (end: number) => {
    const done = end >= whole.length;
    const next = !done ? ([start, end] as const) : start + 1 < plan.count ? ([start + 1, 0] as const) : undefined;
    return build(plan.renderRaw(whole.slice(offset, end), first), {
      unit: 'characters',
      from: offset + 1,
      to: end,
      total: whole.length,
      item: start + 1,
      itemCount: plan.count,
      itemUnit: plan.unit,
      ...(next && paginating ? { nextCursor: makeCursor(next[0], next[1]) } : {}),
      ...(next && !paginating ? { omitted: true } : {}),
      ...flags(),
    });
  };

  let lo = offset;
  let hi = whole.length + 1;
  for (let size = 256; ; size *= 2) {
    const end = Math.min(whole.length, offset + size);
    if (!fits(rawPage(end))) {
      hi = end;
      break;
    }
    lo = end;
    if (end === whole.length) break;
  }
  while (hi - lo > 1) {
    const mid = lo + ((hi - lo) >> 1);
    if (fits(rawPage(mid))) lo = mid;
    else hi = mid;
  }
  let end = Math.max(lo, offset + 1);
  if (end < whole.length) {
    // Prefer to stop at a line break near the end of the piece.
    const floor = offset + Math.floor((end - offset) * 0.75);
    const lineBreak = whole.lastIndexOf('\n', end - 1);
    if (lineBreak >= floor) end = lineBreak + 1;
    // Never cut a surrogate pair in half.
    const last = whole.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff && end - 1 > offset) end -= 1;
  }
  return rawPage(end);
}
